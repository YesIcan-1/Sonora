// Collector + mock OpenAI-compatible agent used by the Tauri IPC self-test.
import http from "node:http";
import fs from "node:fs";

const port = Number(process.env.SELFTEST_PORT || 1430);
const logFile = process.env.SELFTEST_LOG || "/tmp/sonora-selftest.log";
const doneFile = process.env.SELFTEST_DONE || "/tmp/sonora-selftest.done";
let agentRequests = 0;
let modelListRequests = 0;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};

function sendJson(res, status, value) {
  res.writeHead(status, { ...cors, "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

const minutesJson = JSON.stringify({
  title: "集成测试周会纪要",
  summary: "团队回顾了上周数据，并确定九月先灰度 10% 再全量发布。",
  highlights: ["搜索改版次日留存提升两个百分点。", "先灰度 10%，观察一周后全量发布。", "九月发布节奏已确认。"],
  decisions: ["九月按灰度再全量的节奏发布。"],
  action_items: [
    { task: "确认灰度名单", owner: "小林", due: "周五" },
    { task: "补齐发布监控看板", owner: "", due: "下周一" },
  ],
  topics: [
    { title: "上周数据回顾", timestamp: "00:00", points: ["回顾了搜索改版与留存数据。"] },
    { title: "发布节奏", timestamp: "00:12", points: ["确定先灰度 10%，一周后全量。"] },
  ],
  quotes: [{ text: "先灰度百分之十，观察一周之后再全量发布。", timestamp: "00:15" }],
  closing_note: "灰度名单仍待负责人确认。",
});

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    res.end();
    return;
  }
  if (url.pathname === "/log" || url.pathname === "/done") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (url.pathname === "/log") fs.appendFileSync(logFile, `${body}\n`);
      if (url.pathname === "/done") fs.writeFileSync(doneFile, body || "done");
      res.writeHead(200, { ...cors, "content-type": "text/plain" });
      res.end("ok");
    });
    return;
  }
  if (url.pathname === "/v1/models" && req.method === "GET") {
    modelListRequests += 1;
    sendJson(res, 200, { object: "list", data: [{ id: "mock-model" }, { id: "mock-mini" }] });
    return;
  }
  if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      agentRequests += 1;
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch { /* ignore */ }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const system = String(messages[0]?.content ?? "");
      const all = messages.map((m) => String(m.content ?? "")).join("\n");
      let content = "连接成功";
      if (system.includes("连接测试助手")) {
        content = "连接成功";
      } else if (parsed.response_format || system.includes("JSON 修复") || all.includes("只输出一个 JSON")) {
        content = minutesJson;
      } else if (system.includes("要点笔记")) {
        content = "片段要点：回顾数据，确定九月先灰度再全量。";
      }
      fs.appendFileSync(logFile, `MOCK chat#${agentRequests} json=${Boolean(parsed.response_format)} messages=${messages.length} models=${modelListRequests}\n`);
      sendJson(res, 200, {
        id: `chatcmpl-selftest-${agentRequests}`,
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      });
    });
    return;
  }
  sendJson(res, 404, { error: { message: `not found: ${req.method} ${url.pathname}` } });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[selftest mock] listening on http://127.0.0.1:${port}`);
});
