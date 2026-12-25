// Browser QA for the demo adapter: exercises the real React UI in Chrome, asserts behavior,
// and captures screenshots for visual review (light/dark, empty/onboarding, narrow window).
// Usage: start `pnpm dev` first, then `node scripts/qa.mjs`.
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const out = path.join(root, "qa-output");
const base = process.env.QA_BASE_URL || "http://127.0.0.1:1420";
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];
const consoleErrors = [];

function record(ok, message) {
  results.push({ ok, message });
  console.log(`${ok ? "  ✓" : "  ✗"} ${message}`);
}

async function step(name, fn) {
  console.log(`\n▸ ${name}`);
  try {
    await fn();
  } catch (err) {
    record(false, `${name} threw: ${err?.message ?? err}`);
  }
}

function newContext(opts = {}) {
  return browser.newContext({
    viewport: opts.viewport ?? { width: 1240, height: 800 },
    deviceScaleFactor: 2,
    colorScheme: opts.scheme ?? "light",
    acceptDownloads: true,
  });
}

async function openApp(context, query = "", name = "app") {
  const page = await context.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`[${name}] ${msg.text()}`);
  });
  page.on("pageerror", (err) => consoleErrors.push(`[${name}] PAGEERROR ${err.message}`));
  await page.goto(`${base}/${query}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(350);
  return page;
}

async function noHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => {
    const main = document.querySelector(".main-area");
    if (!main) return { main: 0, doc: 0 };
    return {
      main: main.scrollWidth - main.clientWidth,
      doc: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
  record(overflow.main <= 1 && overflow.doc <= 1, `${label}: no horizontal overflow (main +${overflow.main}px, doc +${overflow.doc}px)`);
}

async function shot(page, name) {
  // Let modal/entrance animations settle so screenshots reflect the resting state.
  await page.waitForTimeout(320);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
}

try {
  // ───────────────────────────── Main light flow ─────────────────────────────
  const ctx = await newContext({ scheme: "light" });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
  const page = await openApp(ctx, "", "main");
  const main = page.locator(".main-area");
  const toast = page.locator(".toast-viewport");

  await step("Home: timeline, search and source filters", async () => {
    await page.waitForSelector(".recording-card");
    record((await page.locator(".recording-card").count()) === 3, "home shows 3 seeded recordings");
    record((await page.locator(".connect-banner").count()) === 0, "no connect banner when agent is configured");
    await noHorizontalOverflow(page, "home light");
    await shot(page, "home-light");

    const search = page.getByRole("searchbox", { name: "搜索纪要" });
    await search.fill("路线图");
    await page.waitForTimeout(120);
    record((await page.locator(".recording-card").count()) === 1, "search filters to one matching recording");
    await search.fill("zzzz-no-match");
    record((await page.locator(".empty-state.is-compact").count()) === 1, "empty search result state shown");
    await page.locator(".search-field .search-clear").click();
    record((await page.locator(".recording-card").count()) === 3, "clearing search restores the list");

    await page.getByRole("tab", { name: /内部音频/ }).click();
    await page.waitForTimeout(80);
    record((await page.locator(".recording-card").count()) === 1, "internal audio filter yields one recording");
    await page.getByRole("tab", { name: /全部/ }).click();
    record((await page.locator(".recording-card").count()) === 3, "All filter restores three recordings");
  });

  await step("Detail: minutes report, action toggles, player and timestamps", async () => {
    await page.locator(".recording-card .card-open").first().click();
    await page.waitForSelector(".report-cover");
    await page.waitForTimeout(250);
    record((await page.locator(".detail-heading h1").innerText()).includes("Q3 路线图评审"), "detail heading shows AI title");
    record((await page.locator(".report-eyebrow").innerText()).includes("AI 纪要 · 会议纪要"), "report cover eyebrow shows template");
    await noHorizontalOverflow(page, "detail light");
    await shot(page, "detail-minutes-light");

    const actionChecks = page.locator(".action-check");
    record((await actionChecks.count()) === 4, "four action items rendered");
    record((await actionChecks.nth(0).getAttribute("aria-checked")) === "true", "first action is seeded as done");
    await actionChecks.nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll(".action-check")[1]?.getAttribute("aria-checked") === "true");
    record((await page.locator(".report-action-count").innerText()).includes("2 / 4 已完成"), "checking an action updates progress copy");

    await page.locator(".ts-chip.is-button").first().click();
    await page.waitForTimeout(350);
    record((await page.locator(".ts-chip.is-button").first().innerText()).trim() === "00:40", "topic timestamp button present");
    record((await page.locator(".player-toggle").getAttribute("aria-label")) === "暂停播放", "clicking a timestamp starts playback");
    record(!(await page.locator(".player-time").first().innerText()).includes("00:00"), "playback head advanced after seeking");
    await page.locator(".player-toggle").click();
    record((await page.locator(".player-toggle").getAttribute("aria-label")) === "播放录音", "player pauses again");
    await main.evaluate((el) => el.scrollTo(0, 520));
    await page.waitForTimeout(250);
    await shot(page, "detail-minutes-light-scroll");
    await main.evaluate((el) => el.scrollTo(0, 0));
  });

  await step("Detail: transcript search and inline editing", async () => {
    await page.getByRole("tab", { name: /转写/ }).click();
    await page.waitForSelector(".transcript-panel");
    await page.waitForTimeout(200);
    await noHorizontalOverflow(page, "transcript light");
    const searchInput = page.locator(".transcript-search input");
    await searchInput.fill("灰度");
    await page.waitForTimeout(120);
    const matchText = await page.locator(".transcript-match-count").innerText();
    const matchRows = await page.locator(".segment-row").count();
    record(/找到 \d+ 段/.test(matchText) && matchText.includes("灰度"), "transcript search shows match count", matchText.trim());
    record(matchRows > 0 && matchRows < 14, "transcript list filters to matching segments", `${matchRows} rows`);
    await page.locator(".transcript-search .search-clear").click();
    record((await page.locator(".segment-row").count()) === 14, "clearing transcript search restores all segments");
    await shot(page, "detail-transcript-light");

    await page.getByRole("button", { name: "编辑", exact: true }).click();
    record((await page.locator(".segment-editor").count()) === 14, "edit mode turns each segment into a textarea");
    const firstEditor = page.locator(".segment-editor").first();
    await firstEditor.fill(`${await firstEditor.inputValue()}（已校对）`);
    await page.getByRole("button", { name: "保存修改" }).click();
    await page.waitForSelector(".edited-badge");
    record((await page.locator(".edited-badge").innerText()).includes("已人工校对"), "saving transcript shows edited badge");
    record((await page.locator(".segment-text").first().innerText()).includes("（已校对）"), "edited transcript text is persisted in view");
    record((await toast.innerText()).includes("转写已保存"), "save transcript toast shown");
    await page.getByRole("tab", { name: "纪要预览", exact: true }).click();
  });

  await step("Detail: article and Word export entry", async () => {
    const tabs = page.getByRole("tablist", { name: "纪要内容视图" });
    const names = await tabs.getByRole("tab").allTextContents();
    record(names[0].includes("纪要预览") && names[1].includes("纪要详细") && names[2].includes("转写"), "detail lists preview, article and transcript in order");
    await tabs.getByRole("tab", { name: "纪要详细", exact: true }).click();
    const article = page.locator(".minutes-article");
    record((await article.locator("h3").allTextContents()).some((heading) => heading.includes("讨论情况")), "historical minutes render as an article");
    record((await article.locator("p").count()) > 3, "article displays discussion paragraphs and decisions");
    record(await page.getByRole("button", { name: "复制到 Word" }).count() === 0, "article contains no Word copy button");
    await page.getByRole("button", { name: "导出", exact: true }).click();
    record(await page.getByRole("menuitem", { name: "导出Word" }).isVisible(), "Word export is in the export menu");
    await page.keyboard.press("Escape");
    await shot(page, "detail-minutes-article");
    await tabs.getByRole("tab", { name: "纪要预览", exact: true }).click();
  });

  await step("Detail: template switch, copy and HTML/Markdown export", async () => {
    await page.locator(".detail-template-btn").click();
    await page.getByRole("menuitem", { name: "课堂笔记" }).click();
    await page.waitForSelector(".pipeline-card");
    record(true, "template switch starts pipeline banner");
    await page.waitForFunction(() => document.querySelector(".report-eyebrow")?.textContent?.includes("课堂笔记"), null, { timeout: 7000 });
    record((await page.locator(".report-eyebrow").innerText()).includes("AI 纪要 · 课堂笔记"), "report switches to lecture template");
    await page.locator(".detail-template-btn").click();
    await page.getByRole("menuitem", { name: "会议纪要" }).click();
    await page.waitForFunction(() => document.querySelector(".report-eyebrow")?.textContent?.includes("会议纪要"), null, { timeout: 7000 });

    await page.getByRole("button", { name: "复制", exact: true }).click();
    await page.waitForTimeout(350);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    record(clip.startsWith("# ") && clip.includes("## 要点") && clip.includes("## 下一步"), "copy button writes Markdown to clipboard");
    record((await toast.innerText()).includes("已复制纪要 Markdown"), "copy toast shown");

    await page.getByRole("button", { name: "导出", exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "导出网页 HTML…" }).click(),
    ]);
    const htmlPath = await download.path();
    const html = fs.readFileSync(htmlPath, "utf8");
    record(download.suggestedFilename().endsWith(".html"), "HTML export downloads .html file", download.suggestedFilename());
    record(html.includes("<!doctype html>") && html.includes("<style>") && html.includes("行动项"), "HTML export contains standalone layout and report sections");
    record(!/https?:\/\/(?!www\.w3\.org)/.test(html.replace(/<svg[\s\S]*?<\/svg>/g, "")), "demo HTML export has no external asset URLs");
    fs.writeFileSync(path.join(out, "exported-minutes.html"), html);
    await page.getByRole("button", { name: "导出", exact: true }).click();
    const [mdDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "导出 Markdown…" }).click(),
    ]);
    const md = fs.readFileSync(await mdDownload.path(), "utf8");
    record(mdDownload.suggestedFilename().endsWith(".md") && md.startsWith("# ") && md.includes("## 要点") && md.includes("- ["), "Markdown export downloads valid file");
  });

  await step("Detail: rename via more menu", async () => {
    await page.locator(".detail-more").click();
    await page.getByRole("menuitem", { name: "重命名" }).click();
    const input = page.locator(".form-modal input");
    await input.fill("产品周会纪要（已校对）");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".detail-heading h1")?.textContent?.includes("产品周会纪要"));
    record((await page.locator(".detail-heading h1").innerText()) === "产品周会纪要（已校对）", "rename updates detail heading");
    await shot(page, "detail-renamed-light");
    await page.locator(".back-btn").click();
    await page.waitForSelector(".recording-card");
    record((await page.locator(".recording-card h3").first().innerText()) === "产品周会纪要（已校对）", "renamed title reflected on home card");
  });

  await step("Record: source setup, live preview, pause/resume, finish and generate", async () => {
    await page.locator(".new-recording-btn").click();
    await page.waitForSelector(".record-modal");
    record((await page.getByRole("radio").count()) === 2, "record setup shows 2 source cards (external / internal audio)");
    const sourceTitles = await page.locator(".source-card-title").allInnerTexts();
    record(sourceTitles.length === 2 && sourceTitles.includes("外部音频") && sourceTitles.includes("内部音频") && !sourceTitles.some((t) => t.includes("腾讯会议")), "no dedicated Tencent Meeting source card");
    await shot(page, "record-setup-light");
    await page.getByRole("radio", { name: /内部音频/ }).click();
    const micSwitch = page.getByRole("switch", { name: "同时录入我的麦克风" });
    record((await micSwitch.count()) === 1, "internal audio reveals microphone mix switch");
    record((await micSwitch.getAttribute("aria-checked")) === "true", "internal audio mixes microphone by default so the user's speech is captured");
    record((await page.locator(".source-card.is-selected .meeting-status").innerText()).includes("回环录制"), "internal audio card explains loopback capture");
    await micSwitch.click();
    await page.waitForTimeout(120);
    record((await page.locator(".record-mode-chip").innerText()).includes("仅内部音频"), "turning off mic mix switches chip to internal-only");
    await micSwitch.click();
    await page.waitForTimeout(120);
    record((await page.locator(".record-mode-chip").innerText()).includes("内部音频 + 我的麦克风"), "turning mic mix back on restores mixed mode");
    await shot(page, "record-setup-internal-light");
    await page.locator("[data-record-primary]").click();
    await page.waitForSelector(".record-live");
    await page.waitForFunction(() => document.querySelector(".record-timer")?.textContent !== "00:00:00", null, { timeout: 5000 });
    await page.waitForTimeout(5600);
    record((await page.locator(".record-live-badge").innerText()).includes("实时预览"), "live badge mentions realtime preview");
    const pillText = await page.locator(".record-mode-pill").innerText();
    record(pillText.includes("内部音频") && pillText.includes("含我的麦克风"), "recording pill names internal audio with microphone mix");
    record((await page.locator(".record-live-text p").count()) >= 1, "live preview text appears while recording");
    await shot(page, "record-live-light");
    await page.getByRole("button", { name: "暂停录音" }).click();
    await page.waitForTimeout(450);
    const pausedTimer = await page.locator(".record-timer").innerText();
    await page.waitForTimeout(650);
    record((await page.locator(".record-timer").innerText()) === pausedTimer, "timer freezes while paused");
    record((await page.locator(".record-live-badge").innerText()).includes("已暂停"), "badge shows paused state");
    await page.getByRole("button", { name: "继续录音" }).click();
    await page.waitForTimeout(350);
    await page.locator("[data-record-finish]").click();
    await page.waitForSelector(".detail-view");
    await page.waitForSelector(".pipeline-card", { timeout: 5000 });
    record(true, "finishing recording opens detail with processing pipeline");
    await shot(page, "record-processing-light");
    await page.waitForFunction(
      () => document.querySelector(".detail-meta .status-badge")?.textContent?.includes("已生成") && !document.querySelector(".pipeline-card"),
      null,
      { timeout: 9000 },
    );
    record((await page.locator(".report-cover").count()) === 1, "new recording reaches generated report in demo");
    record((await page.locator(".detail-meta .source-badge").innerText()).includes("内部音频"), "new recording keeps internal audio source");
    await page.waitForTimeout(250);
    await shot(page, "record-ready-light");
    record((await page.locator(".sidebar-item .sidebar-count").innerText()) === "4", "sidebar count increments to 4");
  });

  await step("Import: file chooser → transcribe → report", async () => {
    await page.locator(".sidebar-item").first().click();
    await page.waitForSelector(".home-view");
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator(".home-import-btn").click(),
    ]);
    await chooser.setFiles({ name: "客户访谈-上线复盘.m4a", mimeType: "audio/mp4", buffer: Buffer.from("demo-audio") });
    await page.waitForSelector(".detail-view");
    await page.waitForSelector(".report-cover", { timeout: 10000 });
    record((await page.locator(".detail-meta .source-badge").innerText()).includes("导入文件"), "imported recording is marked as imported file");
    record((await page.locator(".sidebar-count").innerText()) === "5", "sidebar count increments to 5 after import");
    await page.waitForTimeout(250);
    await shot(page, "import-ready-light");
  });

  await step("Settings: Agent test, fetch models, local model download/select/delete/cancel", async () => {
    await page.locator(".sidebar-item").nth(1).click();
    await page.waitForSelector(".settings-view");
    await page.getByRole("tab", { name: "Agent 与纪要" }).click();
    record(await page.locator("#agent-api-key").getAttribute("placeholder") === "********", "saved Agent key is shown as a mask");
    await page.getByRole("button", { name: "测试连接" }).click();
    await page.waitForSelector(".test-result.is-ok", { timeout: 4000 });
    record((await page.locator(".test-result.is-ok").innerText()).includes("连接成功"), "test connection shows inline success");
    await page.getByRole("button", { name: "获取模型" }).click();
    await page.locator(".field-hint", { hasText: /已获取 \d+ 个模型/ }).waitFor({ timeout: 4000 });
    record((await page.locator(".field-hint", { hasText: /已获取 \d+ 个模型/ }).innerText()).includes("已获取 2 个模型"), "fetch models fills hint with 2 mock models");
    await shot(page, "settings-agent-light");
    await page.getByRole("button", { name: "保存 Agent 设置" }).click();
    await page.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("Agent 设置已保存"));
    record(true, "save Agent settings shows toast");

    await page.getByRole("tab", { name: "本地转写" }).click();
    await page.waitForSelector(".model-grid");
    await main.evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(200);
    await shot(page, "settings-transcription-light");
    const cardFor = (name) => page.locator(".model-card").filter({ has: page.locator(".model-title-row strong", { hasText: name }) });

    const small = cardFor("Whisper Small");
    await small.getByRole("button", { name: "下载" }).click();
    await small.locator(".model-progress-wrap").waitFor({ timeout: 2500 });
    record(true, "download starts and shows progress bar");
    await small.locator(".model-title-row").filter({ hasText: "已下载" }).waitFor({ timeout: 7000 });
    record((await small.locator(".model-installed").count()) === 1, "Small model finishes downloading");
    await small.locator(".model-main").click();
    await page.getByRole("button", { name: "保存转写设置" }).click();
    await page.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("转写设置已保存"));
    record((await page.locator(".settings-card-head .status-badge").innerText()).includes("Small"), "saving transcription updates status badge to Small");

    const tiny = cardFor("Tiny");
    await tiny.getByRole("button", { name: "删除 Whisper Tiny 模型" }).click();
    await page.waitForSelector(".confirm-modal");
    await page.getByRole("button", { name: "删除模型" }).click();
    await tiny.locator(".model-status-missing").waitFor({ timeout: 3000 });
    record((await tiny.locator(".model-status-missing").innerText()).includes("未下载"), "deleting non-active Tiny model removes it");

    const large = cardFor("Large v3 Turbo");
    await large.getByRole("button", { name: "下载" }).click();
    await large.getByRole("button", { name: "取消下载" }).waitFor({ timeout: 2500 });
    await large.getByRole("button", { name: "取消下载" }).click();
    await large.getByRole("button", { name: "下载" }).waitFor({ timeout: 4000 });
    record(true, "cancelling Large download returns card to not-downloaded state");
    await main.evaluate((el) => el.scrollTo(0, 420));
    await page.waitForTimeout(200);
    await shot(page, "settings-transcription-models-light");
    await main.evaluate((el) => el.scrollTo(0, 0));

    await page.getByRole("tab", { name: "快捷键" }).click();
    await page.waitForSelector(".shortcut-row");
    record((await page.locator(".shortcut-row").count()) === 10, "shortcut settings lists 10 actions");
    const searchRow = page.locator(".shortcut-row").filter({ hasText: "搜索纪要" });
    await searchRow.locator(".shortcut-recorder").click();
    record((await searchRow.locator(".shortcut-recorder").getAttribute("class")).includes("is-recording"), "recorder enters capture mode");
    await page.keyboard.press("Meta+Shift+K");
    await page.waitForSelector(".toast-viewport .toast-success");
    await page.waitForTimeout(120);
    record((await searchRow.locator(".customized-dot").count()) === 1, "new shortcut marked customized");
    record((await searchRow.locator("kbd").allInnerTexts()).join("") === "⇧K" || (await searchRow.locator("kbd").allInnerTexts()).includes("K"), "custom keycaps rendered");
    const exportRow = page.locator(".shortcut-row").filter({ hasText: "导出网页" });
    await exportRow.locator(".shortcut-recorder").click();
    await page.keyboard.press("Meta+N");
    await page.locator(".toast-error", { hasText: "冲突" }).waitFor({ timeout: 2500 });
    record((await page.locator(".toast-error", { hasText: "冲突" }).last().innerText()).includes("快捷键冲突"), "duplicate shortcut surfaces conflict error");
    record(!(await exportRow.locator(".shortcut-recorder").getAttribute("class")).includes("is-recording"), "conflicting binding is rejected and capture ends");
    record((await exportRow.locator(".customized-dot").count()) === 0, "conflicting binding leaves original shortcut unchanged");
    await shot(page, "settings-shortcuts-light");
    await page.getByRole("button", { name: "恢复全部默认" }).click();
    await page.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("已恢复默认快捷键"));
    record((await page.locator(".customized-dot").count()) === 0, "reset all restores default shortcuts");

    await page.getByRole("tab", { name: "通用" }).click();
    await page.getByText(/存储占用 .*音频 .*模型/).waitFor();
    record(true, "general settings show local storage use");
    await page.waitForSelector(".settings-card .switch");
    const liveSwitch = page.locator(".settings-card .switch").first();
    await liveSwitch.click();
    await page.waitForTimeout(250);
    record((await liveSwitch.getAttribute("aria-checked")) === "false", "live preview switch turns off");
    await liveSwitch.click();
    await page.waitForTimeout(250);
    record((await liveSwitch.getAttribute("aria-checked")) === "true", "live preview switch turns back on");

    const barSwitch = page.getByRole("switch", { name: "在顶部状态栏显示声笺" });
    const dockSwitch = page.getByRole("switch", { name: "在 Dock 中显示声笺" });
    record((await barSwitch.count()) === 1 && (await dockSwitch.count()) === 1, "settings exposes menu bar and Dock visibility switches");
    record((await barSwitch.getAttribute("aria-checked")) === "true" && (await dockSwitch.getAttribute("aria-checked")) === "true", "menu bar and Dock visibility default on");
    await barSwitch.click();
    await page.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("已隐藏顶部状态栏图标"));
    record((await barSwitch.getAttribute("aria-checked")) === "false", "menu bar visibility switch can be turned off");
    await dockSwitch.click();
    await page.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("已从 Dock 中隐藏声笺"));
    record((await dockSwitch.getAttribute("aria-checked")) === "false", "Dock visibility switch can be turned off");
    await barSwitch.click();
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="在顶部状态栏显示声笺"]')?.getAttribute("aria-checked") === "true");
    await dockSwitch.click();
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="在 Dock 中显示声笺"]')?.getAttribute("aria-checked") === "true");
    record((await barSwitch.getAttribute("aria-checked")) === "true" && (await dockSwitch.getAttribute("aria-checked")) === "true", "menu bar and Dock visibility can be restored");
    await main.evaluate((el) => el.scrollTo(0, 0));
    await page.waitForTimeout(150);
    await shot(page, "settings-general-light");
    await main.evaluate((el) => el.scrollTo(0, 9999));
    await page.waitForTimeout(250);
    await shot(page, "settings-general-bottom-light");
    record((await page.locator(".about-brand").innerText()).includes("声笺 Sonora"), "about card visible at settings bottom");
    const aboutText = await page.locator(".about-card").innerText();
    record(!/FlashNote|微信输入法|轻量实验/.test(aboutText), "about card omits third-party design references");
  });
  await ctx.close();

  // ───────────────────────────── Onboarding + empty ─────────────────────────────
  await step("Onboarding: banner, inline model download and auto-start, transcript-only state", async () => {
    const octx = await newContext();
    const op = await openApp(octx, "?state=onboarding", "onboarding");
    await op.waitForSelector(".recording-card");
    record((await op.locator(".connect-banner").count()) === 1, "connect banner shown when Agent is not configured");
    record((await op.locator(".sidebar-agent").innerText()).includes("尚未连接 Agent"), "sidebar reflects missing Agent");
    await shot(op, "onboarding-home-light");

    await op.locator(".new-recording-btn").click();
    await op.waitForSelector(".record-modal");
    record((await op.locator(".readiness-row.is-missing").count()) === 1, "record setup marks missing local model");
    record((await op.locator("[data-record-primary]").innerText()).includes("下载模型并开始"), "primary button offers download-and-start");
    await shot(op, "onboarding-record-setup-light");

    await op.locator("[data-record-primary]").click();
    await op.locator(".readiness-progress .progress-track").waitFor({ timeout: 2500 });
    record(true, "inline model download progress shown in recorder");
    await op.waitForSelector(".phase-recording", { timeout: 10000 });
    record(true, "recording auto-starts after model download completes");
    await op.waitForTimeout(1000);
    await shot(op, "onboarding-record-live-light");
    await op.locator("[data-record-finish]").click();
    await op.waitForSelector(".detail-view");
    await op.waitForFunction(
      () => document.querySelector(".detail-meta .status-badge")?.textContent?.includes("待生成纪要") && !document.querySelector(".pipeline-card"),
      null,
      { timeout: 8000 },
    );
    record((await op.locator(".detail-notice").innerText()).includes("连接 Agent"), "transcript-only notice prompts to connect Agent");
    record((await op.locator(".state-card").innerText()).includes("转写已经完成"), "minutes tab shows next-step state card");
    await op.waitForTimeout(250);
    await shot(op, "onboarding-transcribed-light");
    await op.locator(".detail-notice").getByRole("button", { name: "连接 Agent" }).click();
    await op.waitForSelector(".settings-view");
    record((await op.locator(".settings-tabs-row .segmented-item.is-selected").innerText()).includes("Agent 与纪要"), "connect Agent action opens Agent settings tab");
    await octx.close();

    const ectx = await newContext();
    const ep = await openApp(ectx, "?state=empty", "empty");
    await ep.waitForSelector(".empty-state");
    record((await ep.locator(".empty-state h2").innerText()) === "还没有纪要", "empty state shown for zero recordings");
    await shot(ep, "empty-home-light");
    await ep.getByRole("button", { name: "开始录音" }).click();
    await ep.waitForSelector(".record-modal");
    record(true, "empty state primary action opens recorder");
    await ectx.close();
  });

  // ───────────────────────────── Dark mode ─────────────────────────────
  await step("Dark mode screenshots", async () => {
    const dctx = await newContext({ scheme: "dark" });
    const dp = await openApp(dctx, "", "dark");
    await dp.waitForSelector(".recording-card");
    await shot(dp, "home-dark");
    await dp.locator(".recording-card .card-open").first().click();
    await dp.waitForSelector(".report-cover");
    await dp.waitForTimeout(250);
    await shot(dp, "detail-minutes-dark");
    const dmain = dp.locator(".main-area");
    await dmain.evaluate((el) => el.scrollTo(0, 560));
    await dp.waitForTimeout(200);
    await shot(dp, "detail-minutes-dark-scroll");
    await dmain.evaluate((el) => el.scrollTo(0, 0));
    await dp.getByRole("tab", { name: /转写/ }).click();
    await dp.waitForSelector(".transcript-panel");
    await dp.waitForTimeout(200);
    await shot(dp, "detail-transcript-dark");
    await dp.locator(".new-recording-btn").click();
    await dp.waitForSelector(".record-modal");
    await dp.waitForTimeout(150);
    await shot(dp, "record-setup-dark");
    await dp.locator(".record-modal .icon-btn").first().click();
    await dp.locator(".sidebar-item").nth(1).click();
    await dp.waitForSelector(".settings-view");
    await dp.waitForTimeout(200);
    await shot(dp, "settings-agent-dark");
    const dmain2 = dp.locator(".main-area");
    await dp.getByRole("tab", { name: "本地转写" }).click();
    await dp.waitForTimeout(200);
    await shot(dp, "settings-transcription-dark");
    record(true, "dark mode screenshots captured");
    await dctx.close();
  });

  // ──────────────────────── Floating recording status pill ────────────────────────
  await step("Mini recorder floating pill (browser preview)", async () => {
    const mctx = await browser.newContext({
      viewport: { width: 368, height: 116 },
      deviceScaleFactor: 2,
      colorScheme: "dark",
    });
    const mp = await mctx.newPage();
    mp.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`[mini] ${msg.text()}`);
    });
    mp.on("pageerror", (err) => consoleErrors.push(`[mini] PAGEERROR ${err.message}`));
    await mp.goto(`${base}/mini.html`, { waitUntil: "networkidle" });
    await mp.evaluate(() => {
      document.documentElement.style.background =
        "linear-gradient(135deg, #6b7a90 0%, #a9aebb 46%, #3a4150 100%)";
    });
    await mp.waitForTimeout(250);
    const timer1 = await mp.locator(".mini-timer").innerText();
    record(/^00:4\d$/.test(timer1), "mini pill shows running timer", timer1);
    record((await mp.locator(".mini-sub").innerText()).includes("正在录音 · 腾讯会议"), "mini pill shows recording state and source");
    record((await mp.locator(".mini-preview").innerText()).includes("项目进度"), "mini shows the current speech preview");
    record((await mp.locator(".mini-bars i").count()) === 6, "mini pill renders live level bars");
    await mp.waitForTimeout(420);
    const timer2 = await mp.locator(".mini-timer").innerText();
    record(timer2 !== timer1, "mini pill timer advances while recording", `${timer1} → ${timer2}`);
    await mp.getByRole("button", { name: "暂停录音" }).click();
    await mp.waitForTimeout(160);
    const pausedTimer = await mp.locator(".mini-timer").innerText();
    await mp.waitForTimeout(420);
    record((await mp.locator(".mini-timer").innerText()) === pausedTimer, "mini pill timer freezes while paused");
    record((await mp.locator(".mini-sub").innerText()).includes("已暂停"), "mini pill shows paused status");
    record((await mp.locator(".mini-shell").getAttribute("class")).includes("is-paused"), "mini pill applies paused visual state");
    await mp.getByRole("button", { name: "继续录音" }).click();
    await mp.waitForTimeout(1250);
    record((await mp.locator(".mini-timer").innerText()) !== pausedTimer, "mini pill resumes after continuing");
    await mp.mouse.move(4, 4);
    await mp.waitForTimeout(240);
    await mp.screenshot({ path: path.join(out, "mini-recorder.png") });
    await mp.getByRole("button", { name: "完成录音" }).click();
    await mp.waitForTimeout(560);
    record((await mp.locator(".mini-sub").innerText()).includes("已保存"), "mini pill shows saved state after finishing in preview");
    await mctx.close();
  });

  await step("Delete only the source audio", async () => {
    const actx = await newContext();
    const ap = await openApp(actx, "", "audio-only");
    await ap.locator(".recording-card .card-open").first().click();
    await ap.waitForSelector(".report-cover");
    await ap.getByRole("button", { name: "更多操作", exact: true }).click();
    record(await ap.getByRole("menuitem", { name: /压缩音频|删除原语音文件|删除录音/ }).count() === 0, "detail only offers source-audio deletion");
    await ap.getByRole("menuitem", { name: "删除语音文件" }).click();
    await ap.getByRole("button", { name: "删除语音文件", exact: true }).click();
    await ap.waitForFunction(() => document.querySelector(".toast-viewport")?.textContent?.includes("已删除语音文件"));
    record(await ap.locator(".report-cover").isVisible() && await ap.locator(".detail-player").count() === 0, "deleting source audio keeps minutes and hides the player");
    await ap.getByRole("tab", { name: /转写/ }).click();
    record(await ap.locator(".segment-row").count() > 0, "deleting source audio keeps the transcript");
    await actx.close();
  });

  // ───────────────────────────── Narrow window ─────────────────────────────
  await step("Narrow window (1040×680) layout", async () => {
    const nctx = await newContext({ viewport: { width: 1040, height: 680 } });
    const np = await openApp(nctx, "", "narrow");
    await np.waitForSelector(".recording-card");
    await noHorizontalOverflow(np, "narrow home");
    await shot(np, "narrow-home");
    await np.locator(".recording-card .card-open").first().click();
    await np.waitForSelector(".report-cover");
    await np.waitForTimeout(250);
    await noHorizontalOverflow(np, "narrow detail");
    await shot(np, "narrow-detail");
    await np.locator(".new-recording-btn").click();
    await np.waitForSelector(".record-modal");
    const box = await np.locator(".record-modal").boundingBox();
    record(Boolean(box && box.x >= 0 && box.x + box.width <= 1040 && box.y >= 0 && box.y + box.height <= 680), "recorder modal fits 1040×680 viewport");
    await np.waitForTimeout(200);
    await shot(np, "narrow-record-setup");
    await nctx.close();
  });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
if (consoleErrors.length) {
  console.log("\nConsole errors:");
  consoleErrors.forEach((e) => console.log("  " + e));
}
console.log(`\nQA summary: ${results.length - failed.length}/${results.length} checks passed; console errors: ${consoleErrors.length}`);
if (failed.length) {
  console.log("Failures:");
  failed.forEach((f) => console.log("  - " + f.message));
}
process.exit(failed.length || consoleErrors.length ? 1 : 0);
