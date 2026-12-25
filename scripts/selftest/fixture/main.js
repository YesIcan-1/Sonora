// End-to-end self-test that runs inside the real Tauri WebView and talks to the Rust
// backend only through Tauri IPC (invoke + events). Served from a temporary frontendDist
// when the debug build is compiled with `--config selftest.conf.json`.
const COLLECTOR = "http://127.0.0.1:1430";
const logEl = document.getElementById("log");
const failures = [];

function show(line) {
  if (logEl) logEl.textContent += `\n${line}`;
}

async function log(message) {
  const line = String(message);
  show(line);
  try {
    await fetch(`${COLLECTOR}/log`, { method: "POST", body: line });
  } catch {
    // ignore collector errors
  }
}

function check(condition, label, detail = "") {
  if (condition) {
    void log(`PASS ${label}${detail ? ` :: ${detail}` : ""}`);
  } else {
    failures.push(label);
    void log(`FAIL ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

const internals = window.__TAURI_INTERNALS__;
const invoke = (cmd, args = {}) => internals.invoke(cmd, args);

async function listen(event, callback) {
  const handler = internals.transformCallback((e) => callback(e.payload));
  return invoke("plugin:event|listen", { event, target: { kind: "Any" }, handler });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function expectError(promise, label) {
  try {
    await promise;
    check(false, label, "expected rejection but succeeded");
    return null;
  } catch (err) {
    const message = typeof err === "string" ? err : err?.message ?? JSON.stringify(err);
    check(true, label, message.slice(0, 140));
    return message;
  }
}

async function waitFor(fn, timeoutMs = 30000, intervalMs = 250) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

async function main() {
  const transcriptPath = new URLSearchParams(location.search).get("wav") || "__WAV_PATH__";
  const exportDir = "__EXPORT_DIR__";
  const counters = { updated: 0, job: 0, deleted: 0, model: [] };
  let jobEvents = [];
  let modelEvents = [];

  if (!internals) {
    await log("FAIL no __TAURI_INTERNALS__");
    await fetch(`${COLLECTOR}/done`, { method: "POST" });
    return;
  }

  await listen("recording:updated", () => { counters.updated += 1; });
  await listen("recording:deleted", () => { counters.deleted += 1; });
  await listen("job:progress", (payload) => {
    counters.job += 1;
    jobEvents.push(payload);
  });
  await listen("model:progress", (payload) => {
    modelEvents.push(payload);
  });

  // 1. Bootstrap
  const boot = await invoke("bootstrap");
  await log(`BOOT version=${boot.appVersion} platform=${boot.platform} presets=${boot.agentPresets.length} templates=${boot.templates.length} recordings=${boot.recordings.length}`);
  check(boot.appVersion === "__APP_VERSION__", "bootstrap version");
  check(boot.agentPresets.length >= 14, "agent presets available");
  check(boot.templates.length === 4, "minutes templates available");
  check(boot.settings.agent.providerId === "deepseek", "default agent preset");
  check(!boot.agentConfigured, "starts without an agent key");
  check(boot.settings.transcription.localModelId === "sensevoice-small" && boot.settings.transcription.language === "zh", "default transcription uses SenseVoice for Mandarin");
  check(!boot.transcriptionReady, "starts without local model in fresh data dir");
  check(boot.settings.showMenuBarIcon === true && boot.settings.showDockIcon === true, "menu bar and Dock visibility default on");
  const meeting = await invoke("detect_meeting");
  await log(`MEETING running=${meeting.running} app=${meeting.appName}`);
  check(typeof meeting.running === "boolean", "detect_meeting reachable");

  const miniIdle = await invoke("mini_snapshot");
  check(miniIdle.active === false && miniIdle.info === null && miniIdle.paused === false, "mini_snapshot reports idle recorder");
  await expectError(invoke("stop_recording"), "stop_recording without active session rejects");
  await expectError(invoke("get_recording", { id: "does-not-exist" }), "get_recording maps id arg and rejects missing");
  await expectError(invoke("import_audio", { paths: ["/tmp/definitely-missing-sonora.wav"] }), "import_audio rejects missing file");

  // 2. Transcription settings → tiny local model
  const tr = {
    ...boot.settings.transcription,
    engine: "local",
    language: "zh",
    localModelId: "tiny",
    customModelPath: "",
  };
  const afterTr = await invoke("save_transcription_settings", { payload: { transcription: tr, cloudApiKey: null, clearCloudApiKey: false } });
  await log(`TRANSCRIPTION ready=${afterTr.transcriptionReady} summary=${afterTr.transcriptionSummary} secret=${afterTr.secrets.cloudStt}`);
  check(afterTr.transcriptionReady === true, "local tiny model becomes ready");
  check(afterTr.transcriptionSummary.includes("Tiny"), "transcription summary reflects Tiny");
  check(afterTr.models.find((m) => m.id === "tiny")?.active === true, "tiny marked active");
  check(afterTr.settings.transcription.language === "zh", "language persisted");

  // 3. Agent settings → local mock OpenAI-compatible server
  const agent = {
    providerId: "custom",
    kind: "openai_compatible",
    displayName: "Mock Agent",
    baseUrl: "http://127.0.0.1:1430/v1",
    model: "mock-model",
    cliCommand: "",
    requiresKey: true,
  };
  const afterAgent = await invoke("save_agent_settings", {
    payload: { agent, autoSummarize: true, defaultTemplate: "meeting", apiKey: "sk-selftest-key", clearApiKey: false },
  });
  await log(`AGENT configured=${afterAgent.agentConfigured} summary=${afterAgent.agentSummary} secret=${afterAgent.secrets.agent}`);
  check(afterAgent.agentConfigured === true, "agent configured after saving key");
  check(afterAgent.secrets.agent === true, "secret status reports stored key");
  check(afterAgent.agentSummary === "Mock Agent · mock-model", "agent summary label");

  const testResult = await invoke("test_agent", { config: agent, apiKey: null });
  await log(`TEST_AGENT ok=${testResult.ok} latency=${testResult.latencyMs} message=${testResult.message}`);
  check(testResult.ok === true, "test_agent succeeds against local mock");
  const models = await invoke("list_agent_models", { config: agent, apiKey: null });
  await log(`MODELS ${JSON.stringify(models)}`);
  check(Array.isArray(models) && models.includes("mock-model") && models.includes("mock-mini"), "list_agent_models returns mock models");

  // 4. Import audio → normalize → local whisper → mock agent minutes
  const importedIds = await invoke("import_audio", { paths: ["__WAV_PATH__"] });
  check(Array.isArray(importedIds) && importedIds.length === 1, "import_audio returns one id");
  const id = importedIds[0];
  const seenStatuses = [];
  let detail = null;
  const ready = await waitFor(async () => {
    const d = await invoke("get_recording", { id });
    const marker = `${d.summary.status}/${d.transcript ? "T" : "-"}/${d.minutes ? "M" : "-"}`;
    if (seenStatuses[seenStatuses.length - 1] !== marker) seenStatuses.push(marker);
    if (d.summary.status === "ready" || d.summary.status === "failed") {
      detail = d;
      return true;
    }
    return false;
  }, 45000, 200);
  await log(`IMPORT statuses=${seenStatuses.join(" → ")}`);
  check(Boolean(ready), "import pipeline reaches a terminal state");
  check(detail?.summary.status === "ready", "imported audio is transcribed and summarized", detail?.summary.error ?? "");
  if (detail?.summary.status === "ready") {
    await log(`TRANSCRIPT(${detail.transcript?.segments.length} segs, ${detail.summary.wordCount} words): ${detail.transcript?.text?.slice(0, 140)}`);
    await log(`MINUTES title=${detail.minutes?.title} highlights=${detail.minutes?.highlights?.length} actions=${detail.minutes?.actionItems?.length} topics=${detail.minutes?.topics?.length}`);
    check(detail.transcript?.segments?.length > 0, "transcript has timestamped segments");
    check(detail.transcript?.text?.includes("周会") || detail.transcript?.text?.includes("发布") || detail.transcript?.text?.includes("数据"), "transcript contains expected Chinese speech");
    check(detail.transcript?.engine?.includes("Whisper"), "transcript engine label recorded");
    check(detail.minutes?.title === "集成测试周会纪要", "mock minutes title parsed from JSON");
    check(detail.minutes?.actionItems?.length === 2, "minutes action items parsed");
    check(detail.minutes?.highlights?.length === 3, "minutes highlights parsed");
    check(detail.summary.actionCount === 2 && detail.summary.actionDoneCount === 0, "summary action counters");
    check(detail.summary.title === "集成测试周会纪要", "AI title applied to summary");
    check(detail.summary.durationMs > 10000, "imported duration computed", String(detail.summary.durationMs));
    check(Array.isArray(detail.waveform) && detail.waveform.length === 96, "waveform peaks generated");
    const compressed = await waitFor(async () => {
      const current = await invoke("get_recording", { id });
      return current.audioPath.endsWith("audio.m4a") ? current : null;
    }, 8000, 100);
    check(Boolean(compressed), "audio automatically saved as M4A");
    if (compressed) detail = compressed;
    if (typeof detail.audioPath === "string" && detail.audioPath) {
      const assetUrl = internals.convertFileSrc(detail.audioPath, "asset");
      const audio = new Audio(assetUrl);
      const audioLoaded = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 5000);
        audio.addEventListener("loadedmetadata", () => { clearTimeout(timer); resolve(audio.duration > 1); }, { once: true });
        audio.addEventListener("error", () => { clearTimeout(timer); resolve(false); }, { once: true });
        audio.load();
      });
      check(audioLoaded, "asset protocol streams saved audio into an audio element", assetUrl.slice(0, 96));
    }
  }

  // 5. Action toggle + rename + exports
  if (detail?.minutes?.actionItems?.length) {
    const actionId = detail.minutes.actionItems[0].id;
    const doc = await invoke("set_action_done", { id, actionId, done: true });
    check(doc.actionItems[0].done === true, "set_action_done persists checked state");
    const list = await invoke("bootstrap");
    const summary = list.recordings.find((r) => r.id === id);
    check(summary?.actionDoneCount === 1, "action_done_count updated in index");
    const doc2 = await invoke("set_action_done", { id, actionId, done: false });
    check(doc2.actionItems[0].done === false, "set_action_done can uncheck");
  }

  const md = await invoke("render_minutes", { id, format: "markdown" });
  check(md.includes("# 集成测试周会纪要") && md.includes("## 要点") && md.includes("- [ ] 确认灰度名单"), "render_minutes markdown");
  const html = await invoke("render_minutes", { id, format: "html" });
  check(html.includes("<!doctype html>") && html.includes("集成测试周会纪要") && html.includes("<style>") && !html.includes("{{TITLE}}"), "render_minutes html template");
  check(!/https?:\/\/(?!www\.w3\.org)/.test(html.replace(/<svg[\s\S]*?<\/svg>/g, "")), "exported html has no external asset URLs");
  const htmlPath = await invoke("export_minutes", { id, format: "html", path: `${exportDir}/minutes.html` });
  const mdPath = await invoke("export_minutes", { id, format: "markdown", path: `${exportDir}/minutes.md` });
  const wordPath = await invoke("export_minutes", { id, format: "docx", path: `${exportDir}/minutes.docx` });
  check(wordPath.endsWith("minutes.docx"), "Word export returns the document path");
  check(htmlPath.endsWith("minutes.html") && mdPath.endsWith("minutes.md"), "export_minutes writes files", `${htmlPath} | ${mdPath}`);

  const renamed = await invoke("rename_recording", { id, title: "集成测试纪要" });
  check(renamed.title === "集成测试纪要" && renamed.titleLocked === true, "rename_recording locks title");

  // 6. Regenerate with another template and wait for completion
  const jobCountBefore = jobEvents.length;
  await invoke("regenerate_minutes", { id, templateId: "memo" });
  const regenerated = await waitFor(async () => {
    const d = await invoke("get_recording", { id });
    return d.summary.status === "ready" && d.minutes?.templateId === "memo" && !d.summary.notice ? d : null;
  }, 20000, 250);
  check(Boolean(regenerated), "regenerate_minutes with memo template completes");
  check(regenerated?.summary.title === "集成测试纪要", "locked title preserved across regeneration");
  check(jobEvents.length > jobCountBefore, "job:progress events emitted during regeneration", `${jobEvents.length - jobCountBefore} events`);
  await log(`JOB_EVENTS total=${jobEvents.length} last=${JSON.stringify(jobEvents[jobEvents.length - 1] ?? null).slice(0, 160)}`);

  // 7. Transcript editing
  if (regenerated?.transcript?.segments?.length) {
    const segs = regenerated.transcript.segments.map((s, i) => (i === 0 ? { ...s, text: `【已校对】${s.text}` } : { ...s }));
    const afterSave = await invoke("save_transcript", { id, segments: segs });
    check(afterSave.transcript?.edited === true, "save_transcript marks transcript edited");
    check(afterSave.transcript?.text?.startsWith("【已校对】"), "save_transcript persists edited text");
    check(typeof afterSave.summary.notice === "string" && afterSave.summary.notice.includes("转写已保存"), "save_transcript sets notice");
    await expectError(invoke("save_transcript", { id, segments: [] }), "save_transcript rejects empty transcript");
  }

  const beforeDeletion = await invoke("storage_usage");
  const afterDeletion = await invoke("delete_recording_audio", { id });
  check(!afterDeletion.summary.hasAudio && !afterDeletion.audioPath && Boolean(afterDeletion.transcript && afterDeletion.minutes), "deleting audio retains the transcript and minutes");
  const afterUsage = await invoke("storage_usage");
  check(afterUsage.audioBytes < beforeDeletion.audioBytes, "storage usage reflects audio deletion");

  // 8. Preferences + shortcuts
  const prefs = await invoke("save_preferences", { payload: { livePreview: false, showMenuBarIcon: false, showDockIcon: false } });
  check(prefs.settings.livePreview === false, "save_preferences livePreview=false");
  check(prefs.settings.showMenuBarIcon === false, "save_preferences showMenuBarIcon=false");
  check(prefs.settings.showDockIcon === false, "save_preferences showDockIcon=false");
  const prefs2 = await invoke("save_preferences", { payload: { livePreview: true, showMenuBarIcon: true, showDockIcon: true } });
  check(prefs2.settings.livePreview === true, "save_preferences livePreview=true");
  check(prefs2.settings.showMenuBarIcon === true && prefs2.settings.showDockIcon === true, "save_preferences restores menu bar and Dock visibility");

  const defaults = prefs2.defaultShortcuts;
  const conflicting = { global: { ...defaults.global }, app: { ...defaults.app, search: defaults.app.newRecording } };
  const conflictMsg = await expectError(invoke("save_shortcuts", { payload: { shortcuts: conflicting } }), "save_shortcuts rejects duplicate");
  check(Boolean(conflictMsg && conflictMsg.includes("冲突")), "duplicate shortcut error mentions conflict");
  const custom = {
    global: { toggleWindow: "CmdOrCtrl+Alt+Shift+M", toggleRecording: defaults.global.toggleRecording },
    app: { ...defaults.app, exportHtml: "CmdOrCtrl+Alt+Shift+E" },
  };
  const savedSc = await invoke("save_shortcuts", { payload: { shortcuts: custom } });
  check(savedSc.settings.shortcuts.global.toggleWindow === "CmdOrCtrl+Alt+Shift+M", "save_shortcuts persists custom binding");
  check(savedSc.settings.shortcuts.app.exportHtml === "CmdOrCtrl+Alt+Shift+E", "save_shortcuts reports app binding");
  await invoke("set_shortcut_capture", { active: true });
  await invoke("set_shortcut_capture", { active: false });
  await log("SHORTCUTS capture toggled + restored");
  const restoredSc = await invoke("save_shortcuts", { payload: { shortcuts: defaults } });
  check(restoredSc.settings.shortcuts.global.toggleWindow === defaults.global.toggleWindow, "default shortcuts restored");

  // 9. Model download cancel + delete guard
  await invoke("download_model", { modelId: "small" });
  await sleep(120);
  await invoke("cancel_model_download", { modelId: "small" });
  await sleep(900);
  const cancelled = modelEvents.some((e) => e.modelId === "small" && (e.status === "cancelled" || e.status === "error"));
  await log(`MODEL_EVENTS ${modelEvents.map((e) => `${e.modelId}:${e.status}:${Math.round(e.percent ?? 0)}`).slice(-6).join(", ")}`);
  check(cancelled, "model download emits cancelled/error after cancel");
  const afterCancel = await invoke("bootstrap");
  check(afterCancel.models.find((m) => m.id === "small")?.installed === false, "cancelled model is not installed");
  await expectError(invoke("delete_model", { modelId: "tiny" }), "delete_model refuses active model");

  // 10. Delete recording + events
  await invoke("delete_recording", { id });
  await sleep(250);
  const afterDelete = await invoke("bootstrap");
  check(afterDelete.recordings.length === 0, "recording removed after delete");
  await expectError(invoke("get_recording", { id }), "deleted recording cannot be fetched");
  check(counters.updated > 0, "recording:updated events received", String(counters.updated));
  check(counters.deleted > 0, "recording:deleted events received", String(counters.deleted));
  check(counters.job > 0, "job:progress events received", String(counters.job));

  await log(`COUNTERS updated=${counters.updated} job=${counters.job} deleted=${counters.deleted} model=${modelEvents.length}`);
  if (failures.length) {
    await log(`SELFTEST_FAIL count=${failures.length} items=${failures.join(" | ")}`);
  } else {
    await log("SELFTEST_PASS");
  }
  await fetch(`${COLLECTOR}/done`, { method: "POST", body: "done" });
}

main().catch(async (err) => {
  await log(`SELFTEST_CRASH ${err?.stack || err?.message || String(err)}`);
  try {
    await fetch(`${COLLECTOR}/done`, { method: "POST", body: "crash" });
  } catch {
    // ignore
  }
});
