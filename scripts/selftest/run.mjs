// Real-app self-test: builds the debug Tauri app with a temporary test frontend, launches it
// against a local mock agent, drives the Rust backend through Tauri IPC from inside the WebView,
// collects assertions, then restores the user's app data directory.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const dataDir = path.join(os.homedir(), "Library/Application Support/com.sonora.desktop");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sonora-selftest-"));
const logFile = path.join(tmpRoot, "selftest.log");
const doneFile = path.join(tmpRoot, "selftest.done");
const exportsDir = path.join(tmpRoot, "exports");
const appLog = path.join(tmpRoot, "app.log");
const distDir = path.join(tmpRoot, "dist");
const port = 1430;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const removeIfExists = (target) => fs.rmSync(target, { recursive: true, force: true });
const tail = (text, lines = 25) => String(text || "").split("\n").slice(-lines).join("\n");

function run(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: "utf8", ...options });
}

async function main() {
  fs.mkdirSync(exportsDir, { recursive: true });

  // 1) Tiny local model (required for the local transcription assertion). Never rely on or
  // pollute the user's downloaded models: the models directory is swapped out for the test.
  const existingTiny = path.join(dataDir, "models", "ggml-tiny.bin");
  let tinySource = process.env.SONORA_TEST_MODEL && fs.existsSync(process.env.SONORA_TEST_MODEL) ? process.env.SONORA_TEST_MODEL : "";
  if (!tinySource && fs.existsSync(existingTiny)) {
    tinySource = path.join(tmpRoot, "ggml-tiny-source.bin");
    fs.copyFileSync(existingTiny, tinySource);
  }
  if (!tinySource) {
    throw new Error("未找到 ggml-tiny.bin。请先下载 https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin 到应用数据目录 models/，或设置 SONORA_TEST_MODEL。");
  }
  if (tinySource.startsWith(dataDir + path.sep)) {
    const isolated = path.join(tmpRoot, "ggml-tiny-source.bin");
    fs.copyFileSync(tinySource, isolated);
    tinySource = isolated;
  }

  // 2) Chinese speech sample (or SONORA_TEST_WAV).
  let wavPath = process.env.SONORA_TEST_WAV && fs.existsSync(process.env.SONORA_TEST_WAV) ? process.env.SONORA_TEST_WAV : "";
  if (!wavPath) {
    const aiff = path.join(tmpRoot, "sample.aiff");
    wavPath = path.join(tmpRoot, "sample.wav");
    const say = run("say", ["-v", "Tingting", "-o", aiff, "大家好，欢迎参加今天的周会。我们首先回顾上周的数据，搜索改版的次日留存提升了两个百分点。接下来确定九月的发布节奏，先灰度百分之十，观察一周之后再全量发布。"]);
    if (say.status !== 0) throw new Error(`生成中文语音样本失败（say）：${say.stderr}`);
    const ff = run("ffmpeg", ["-y", "-v", "error", "-i", aiff, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavPath]);
    if (ff.status !== 0) throw new Error(`转换 wav 失败：${ff.stderr}`);
  }
  console.log(`[selftest] sample wav: ${wavPath}`);

  // 3) Generate test frontend with runtime paths baked in.
  fs.cpSync(path.join(here, "fixture"), distDir, { recursive: true });
  const version = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8")).version;
  const mainJsPath = path.join(distDir, "main.js");
  const mainJs = fs
    .readFileSync(mainJsPath, "utf8")
    .replaceAll("__WAV_PATH__", wavPath)
    .replaceAll("__EXPORT_DIR__", exportsDir)
    .replaceAll("__APP_VERSION__", version);
  fs.writeFileSync(mainJsPath, mainJs);

  const configPath = path.join(tmpRoot, "selftest.conf.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        build: {
          frontendDist: distDir,
          beforeBuildCommand: "",
          beforeDevCommand: "",
        },
        app: {
          security: {
            csp: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' asset: data: blob:; media-src 'self' asset: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:1430",
            assetProtocol: { enable: true, scope: ["$APPDATA/**"] },
          },
        },
      },
      null,
      2,
    ),
  );

  // 4) Build the debug app with the test frontend embedded.
  console.log("[selftest] building debug app with test frontend…");
  const build = run("pnpm", ["tauri", "build", "--debug", "--bundles", "app", "--config", configPath], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (build.status !== 0) {
    console.error(tail(build.stdout, 60));
    console.error(tail(build.stderr, 60));
    throw new Error("tauri debug selftest build failed");
  }
  const appBinary = path.join(root, "src-tauri/target/debug/bundle/macos/Sonora.app/Contents/MacOS/sonora");
  if (!fs.existsSync(appBinary)) throw new Error(`built binary not found: ${appBinary}`);
  console.log("[selftest] build finished");

  // 5) Backup user data (library + settings + fallback secrets + models), then start clean.
  const backupDir = path.join(tmpRoot, "backup");
  const libDir = path.join(dataDir, "library");
  const settingsPath = path.join(dataDir, "settings.json");
  const secretsPath = path.join(dataDir, "secrets.json");
  const modelsDir = path.join(dataDir, "models");
  const modelsBackup = path.join(dataDir, ".models.selftest-backup");
  let modelsBackedUp = false;
  let backupsPrepared = false;
  let mock = null;
  let app = null;
  let exitCode = 1;
  try {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(libDir)) fs.cpSync(libDir, path.join(backupDir, "library"), { recursive: true });
    if (fs.existsSync(settingsPath)) fs.copyFileSync(settingsPath, path.join(backupDir, "settings.json"));
    if (fs.existsSync(secretsPath)) fs.copyFileSync(secretsPath, path.join(backupDir, "secrets.json"));
    backupsPrepared = true;
    removeIfExists(libDir);
    removeIfExists(settingsPath);
    removeIfExists(secretsPath);
    if (fs.existsSync(modelsDir)) {
      removeIfExists(modelsBackup);
      fs.renameSync(modelsDir, modelsBackup);
      modelsBackedUp = true;
    }
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.copyFileSync(tinySource, path.join(modelsDir, "ggml-tiny.bin"));
    removeIfExists(logFile);
    removeIfExists(doneFile);

    mock = spawn(process.execPath, [path.join(here, "mock-server.mjs")], {
      env: { ...process.env, SELFTEST_PORT: String(port), SELFTEST_LOG: logFile, SELFTEST_DONE: doneFile },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let mockErr = "";
    mock.stderr.on("data", (d) => { mockErr += d.toString(); });
    await sleep(500);
    if (mock.exitCode !== null) throw new Error(`mock server exited early: ${mockErr}`);

    const appOut = fs.openSync(appLog, "w");
    app = spawn(appBinary, [], {
      cwd: path.dirname(appBinary),
      env: { ...process.env, RUST_BACKTRACE: "1", SONORA_KEYCHAIN_SERVICE: "com.sonora.selftest" },
      stdio: ["ignore", appOut, appOut],
    });

    const started = Date.now();
    while (!fs.existsSync(doneFile) && Date.now() - started < 120000) {
      if (app.exitCode !== null) {
        console.log(`[selftest] app exited early with code ${app.exitCode}`);
        break;
      }
      await sleep(300);
    }
    const finished = fs.existsSync(doneFile);
    await sleep(500);
    const logText = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
    console.log("\n===== SELFTEST LOG =====\n" + logText + "\n========================\n");

    const htmlExport = path.join(exportsDir, "minutes.html");
    const mdExport = path.join(exportsDir, "minutes.md");
    const hostFailures = [];
    if (!fs.existsSync(htmlExport) || !fs.readFileSync(htmlExport, "utf8").includes("集成测试周会纪要")) {
      hostFailures.push("HTML export missing or lacks title");
    }
    if (!fs.existsSync(mdExport) || !fs.readFileSync(mdExport, "utf8").includes("# 集成测试周会纪要")) {
      hostFailures.push("Markdown export missing or lacks title");
    }
    if (!fs.existsSync(path.join(exportsDir, "minutes.docx"))) hostFailures.push("Word export missing");
    if (fs.existsSync(path.join(dataDir, "models", "ggml-small.bin.part"))) {
      hostFailures.push("cancelled download left a .part file behind");
    }
    console.log(hostFailures.length ? `HOST_FAIL ${hostFailures.join(" | ")}` : "HOST_PASS exported files written and no partial model download left");
    if (!finished) console.log("SELFTEST did not finish in time");
    if (fs.existsSync(appLog)) console.log("---- app log (tail) ----\n" + tail(fs.readFileSync(appLog, "utf8"), 20));
    exitCode = finished && logText.includes("SELFTEST_PASS") && hostFailures.length === 0 ? 0 : 1;
  } finally {
    try { app?.kill("SIGTERM"); } catch { /* ignore */ }
    try { mock?.kill("SIGTERM"); } catch { /* ignore */ }
    await sleep(400);
    try { app?.kill("SIGKILL"); } catch { /* ignore */ }
    try { mock?.kill("SIGKILL"); } catch { /* ignore */ }

    if (backupsPrepared) {
      // Restore user data.
      removeIfExists(libDir);
      removeIfExists(settingsPath);
      removeIfExists(secretsPath);
      if (fs.existsSync(path.join(backupDir, "library"))) {
        fs.cpSync(path.join(backupDir, "library"), libDir, { recursive: true });
      }
      if (fs.existsSync(path.join(backupDir, "settings.json"))) {
        fs.copyFileSync(path.join(backupDir, "settings.json"), settingsPath);
      }
      if (fs.existsSync(path.join(backupDir, "secrets.json"))) {
        fs.copyFileSync(path.join(backupDir, "secrets.json"), secretsPath);
      }
      // Restore the user's models directory (or remove the test-created one).
      removeIfExists(modelsDir);
      if (modelsBackedUp) fs.renameSync(modelsBackup, modelsDir);
      // Clean the test-only keychain entry if the keyring backend accepted it.
      for (const service of ["com.sonora.selftest"]) {
        spawnSync("/usr/bin/security", ["delete-generic-password", "-s", service, "-a", "agent:custom"], { encoding: "utf8" });
      }
    }
    if (exitCode === 0) removeIfExists(tmpRoot);
    else console.log(`[selftest] artifacts kept at ${tmpRoot}`);
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error("[selftest]", err?.stack || err);
  process.exit(1);
});
