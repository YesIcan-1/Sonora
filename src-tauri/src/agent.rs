use crate::models::{AppResult, TestResult};
use crate::secrets::{agent_secret_key, stt_secret_key, SecretStore};
use crate::settings::{self, AgentConfig, AgentKind};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

#[derive(Clone, Debug)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

impl ChatMessage {
    pub fn system(content: impl Into<String>) -> Self {
        Self {
            role: "system".into(),
            content: content.into(),
        }
    }

    pub fn user(content: impl Into<String>) -> Self {
        Self {
            role: "user".into(),
            content: content.into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct CompletionOptions {
    pub json_mode: bool,
    pub max_tokens: u32,
    pub timeout_secs: u64,
}

impl Default for CompletionOptions {
    fn default() -> Self {
        Self {
            json_mode: false,
            max_tokens: 2048,
            timeout_secs: 180,
        }
    }
}

pub fn resolve_agent_key(secrets: &SecretStore, config: &AgentConfig) -> Option<String> {
    if let Some(stored) = secrets.get(&agent_secret_key(&config.provider_id)) {
        if !stored.trim().is_empty() {
            return Some(stored);
        }
    }
    settings::agent_env_var(&config.provider_id).and_then(|name| {
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    })
}

pub fn resolve_stt_key(secrets: &SecretStore, provider_id: &str) -> Option<String> {
    if let Some(stored) = secrets.get(&stt_secret_key(provider_id)) {
        if !stored.trim().is_empty() {
            return Some(stored);
        }
    }
    settings::stt_env_var(provider_id).and_then(|name| {
        std::env::var(name)
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    })
}

pub fn agent_label(config: &AgentConfig) -> String {
    match config.kind {
        AgentKind::Cli => {
            let raw_program = config
                .cli_command
                .split_whitespace()
                .next()
                .unwrap_or("命令行 Agent");
            let program = std::path::Path::new(raw_program)
                .file_name()
                .and_then(|name| name.to_str())
                .filter(|name| !name.is_empty())
                .unwrap_or(raw_program);
            format!("{}（命令行）", program)
        }
        _ => format!("{} · {}", config.display_name, config.model),
    }
}

fn resolve_request_key(
    config: &AgentConfig,
    secrets: &SecretStore,
    api_key_override: Option<&str>,
) -> AppResult<Option<String>> {
    let override_key = api_key_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let key = override_key.or_else(|| resolve_agent_key(secrets, config));
    if config.kind != AgentKind::Cli && !config.requires_key {
        return Ok(key);
    }
    if config.kind != AgentKind::Cli && config.requires_key && key.is_none() {
        return Err(format!(
            "尚未配置 {} 的 API Key。请在设置中填写，或设置环境变量 {}。",
            config.display_name,
            settings::agent_env_var(&config.provider_id).unwrap_or("对应的 API Key")
        ));
    }
    Ok(key)
}

/// Calls the configured agent platform. `api_key_override` is used for "test before save".
pub async fn complete(
    http: &reqwest::Client,
    config: &AgentConfig,
    secrets: &SecretStore,
    api_key_override: Option<&str>,
    messages: &[ChatMessage],
    options: &CompletionOptions,
) -> AppResult<String> {
    settings::validate_agent_config(config)?;
    let key = resolve_request_key(config, secrets, api_key_override)?;
    let timeout = Duration::from_secs(options.timeout_secs.max(5));
    let future = async {
        match config.kind {
            AgentKind::OpenAiCompatible => {
                openai_complete(http, config, key.as_deref(), messages, options).await
            }
            AgentKind::Anthropic => {
                anthropic_complete(
                    http,
                    config,
                    key.as_deref().unwrap_or_default(),
                    messages,
                    options,
                )
                .await
            }
            AgentKind::Gemini => {
                gemini_complete(
                    http,
                    config,
                    key.as_deref().unwrap_or_default(),
                    messages,
                    options,
                )
                .await
            }
            AgentKind::Cli => cli_complete(config, messages).await,
        }
    };
    match tokio::time::timeout(timeout, future).await {
        Ok(result) => result,
        Err(_) => Err(format!(
            "等待 {} 响应超时（{} 秒）。请检查网络或接口地址后重试。",
            config.display_name, options.timeout_secs
        )),
    }
}

pub fn join_openai_url(base: &str, endpoint: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.ends_with(&format!("/{endpoint}")) {
        base.to_string()
    } else {
        format!("{base}/{endpoint}")
    }
}

pub fn anthropic_url(base: &str, endpoint: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.ends_with(&format!("/{endpoint}")) {
        return base.to_string();
    }
    if base.ends_with("/v1") {
        format!("{base}/{endpoint}")
    } else {
        format!("{base}/v1/{endpoint}")
    }
}

pub fn gemini_url(base: &str, model: &str, endpoint: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    let model = model.trim().trim_start_matches("models/");
    if base.ends_with(":generateContent") {
        return base.to_string();
    }
    format!("{base}/models/{model}:{endpoint}")
}

fn bearer(key: Option<&str>) -> AppResult<Option<reqwest::header::HeaderValue>> {
    match key.map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(key) => reqwest::header::HeaderValue::from_str(&format!("Bearer {key}"))
            .map(Some)
            .map_err(|_| "API Key 含有无效字符，请重新复制粘贴。".to_string()),
    }
}

fn header_value(value: &str, label: &str) -> AppResult<reqwest::header::HeaderValue> {
    reqwest::header::HeaderValue::from_str(value)
        .map_err(|_| format!("{label} 含有无效字符，请重新复制粘贴。"))
}

fn extract_error_detail(body: &str) -> String {
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    let detail = parsed.as_ref().and_then(|v| {
        v.get("error")
            .and_then(|e| {
                e.get("message")
                    .and_then(Value::as_str)
                    .or_else(|| e.as_str())
                    .or_else(|| e.get("msg").and_then(Value::as_str))
            })
            .or_else(|| v.get("message").and_then(Value::as_str))
            .or_else(|| v.get("detail").and_then(Value::as_str))
    });
    let raw = detail
        .map(str::to_string)
        .unwrap_or_else(|| body.trim().to_string());
    crate::minutes::truncate_chars(raw.trim(), 260)
}

pub fn friendly_http_error(status: u16, body: &str) -> String {
    let prefix = match status {
        400 | 422 => "请求参数不被平台接受",
        401 | 403 => "API Key 无效或没有访问权限",
        404 => "接口地址或模型不存在，请检查 Base URL 与模型名称",
        408 | 504 => "平台响应超时",
        413 => "文件太大，超出平台限制",
        429 => "请求过于频繁或额度不足，请稍后再试",
        500..=599 => "平台暂时不可用，请稍后重试",
        _ => "平台返回错误",
    };
    let detail = extract_error_detail(body);
    if detail.is_empty() {
        format!("{prefix}（HTTP {status}）")
    } else {
        format!("{prefix}（HTTP {status}）：{detail}")
    }
}

fn content_value_to_text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Array(parts) => {
            let mut out = String::new();
            for part in parts {
                if let Some(text) = part.get("text").and_then(Value::as_str) {
                    out.push_str(text);
                } else if let Some(text) = part.as_str() {
                    out.push_str(text);
                }
            }
            (!out.is_empty()).then_some(out)
        }
        _ => None,
    }
}

async fn openai_complete(
    http: &reqwest::Client,
    config: &AgentConfig,
    key: Option<&str>,
    messages: &[ChatMessage],
    options: &CompletionOptions,
) -> AppResult<String> {
    let url = join_openai_url(&config.base_url, "chat/completions");
    let mapped: Vec<Value> = messages
        .iter()
        .map(|m| json!({"role": m.role, "content": m.content}))
        .collect();

    let mut body = json!({
        "model": config.model.trim(),
        "messages": mapped,
        "temperature": 0.2,
        "max_tokens": options.max_tokens,
        "stream": false,
    });
    if options.json_mode {
        body["response_format"] = json!({"type": "json_object"});
    }

    let (mut status, mut text) = openai_send(http, &url, &config.display_name, key, &body).await?;
    if !(200..300).contains(&status) && matches!(status, 400 | 422) {
        // Reasoning models or stricter gateways may reject temperature / max_tokens /
        // response_format. Retry once with the minimal payload before giving up.
        let minimal = json!({
            "model": config.model.trim(),
            "messages": messages.iter().map(|m| json!({"role": m.role, "content": m.content})).collect::<Vec<_>>(),
            "stream": false,
        });
        match openai_send(http, &url, &config.display_name, key, &minimal).await {
            Ok((retry_status, retry_text)) => {
                if (200..300).contains(&retry_status) {
                    status = retry_status;
                    text = retry_text;
                } else {
                    // Keep the most specific error from the retry.
                    return Err(friendly_http_error(retry_status, &retry_text));
                }
            }
            Err(_) => {
                // Fall through and report the original error status/body.
            }
        }
    }
    if !(200..300).contains(&status) {
        return Err(friendly_http_error(status, &text));
    }
    let json: Value = serde_json::from_str(&text).map_err(|_| {
        format!(
            "{} 返回了无法解析的响应，请检查 Base URL 是否为 OpenAI 兼容接口。",
            config.display_name
        )
    })?;
    let content = json
        .pointer("/choices/0/message/content")
        .and_then(content_value_to_text)
        .or_else(|| {
            json.pointer("/choices/0/text")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    content.ok_or_else(|| {
        format!(
            "{} 没有返回有效内容，请检查模型名称或稍后重试。",
            config.display_name
        )
    })
}

async fn openai_send(
    http: &reqwest::Client,
    url: &str,
    display_name: &str,
    key: Option<&str>,
    body: &Value,
) -> AppResult<(u16, String)> {
    let mut request = http
        .post(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(body);
    if let Some(value) = bearer(key)? {
        request = request.header(reqwest::header::AUTHORIZATION, value);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("无法连接到 {display_name}：{}", friendly_reqwest_error(&e)))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    Ok((status.as_u16(), text))
}

async fn anthropic_complete(
    http: &reqwest::Client,
    config: &AgentConfig,
    key: &str,
    messages: &[ChatMessage],
    options: &CompletionOptions,
) -> AppResult<String> {
    let url = anthropic_url(&config.base_url, "messages");
    let system: Vec<&str> = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect();
    let mut chat: Vec<Value> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| {
            let role = if m.role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            json!({"role": role, "content": m.content})
        })
        .collect();
    if chat.is_empty() {
        chat.push(json!({"role": "user", "content": "请开始。"}));
    }
    if options.json_mode {
        if let Some(last) = chat.last() {
            if last.get("role").and_then(Value::as_str) == Some("user") {
                chat.push(json!({"role": "assistant", "content": "{"}));
            }
        }
    }
    let mut body = json!({
        "model": config.model.trim(),
        "max_tokens": options.max_tokens.clamp(16, 8192),
        "temperature": 0.2,
        "messages": chat,
    });
    if !system.is_empty() {
        body["system"] = json!(system.join("\n\n"));
    }

    let mut request = http
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-api-key", header_value(key, "API Key")?)
        .header("anthropic-version", "2023-06-01")
        .json(&body);
    if options.json_mode {
        // Keep request building identical; prefill lives in `messages` above.
        request = request.header("content-type", "application/json");
    }
    let response = request.send().await.map_err(|e| {
        format!(
            "无法连接到 {}：{}",
            config.display_name,
            friendly_reqwest_error(&e)
        )
    })?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(friendly_http_error(status, &text));
    }
    let json: Value = serde_json::from_str(&text).map_err(|_| {
        format!(
            "{} 返回了无法解析的响应，请检查 Base URL。",
            config.display_name
        )
    })?;
    let mut out = String::new();
    if let Some(items) = json.get("content").and_then(Value::as_array) {
        for item in items {
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                out.push_str(t);
            }
        }
    }
    let mut out = out.trim().to_string();
    if out.is_empty() {
        return Err(format!(
            "{} 没有返回有效内容，请检查模型名称。",
            config.display_name
        ));
    }
    if options.json_mode && !out.starts_with('{') {
        out.insert(0, '{');
    }
    Ok(out)
}

async fn gemini_complete(
    http: &reqwest::Client,
    config: &AgentConfig,
    key: &str,
    messages: &[ChatMessage],
    options: &CompletionOptions,
) -> AppResult<String> {
    let url = gemini_url(&config.base_url, &config.model, "generateContent");
    let system: Vec<&str> = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect();
    let mut contents: Vec<Value> = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| {
            let role = if m.role == "assistant" {
                "model"
            } else {
                "user"
            };
            json!({"role": role, "parts": [{"text": m.content}]})
        })
        .collect();
    if contents.is_empty() {
        contents.push(json!({"role": "user", "parts": [{"text": "请开始。"}]}));
    }
    let max_out = if options.max_tokens <= 64 {
        512
    } else {
        options.max_tokens.min(8192)
    };
    let mut generation = json!({"temperature": 0.2, "maxOutputTokens": max_out});
    if options.json_mode {
        generation["responseMimeType"] = json!("application/json");
    }
    let mut body = json!({"contents": contents, "generationConfig": generation});
    if !system.is_empty() {
        body["system_instruction"] = json!({"parts": [{"text": system.join("\n\n")}]});
    }
    let response = http
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .header("x-goog-api-key", header_value(key, "API Key")?)
        .json(&body)
        .send()
        .await
        .map_err(|e| {
            format!(
                "无法连接到 {}：{}",
                config.display_name,
                friendly_reqwest_error(&e)
            )
        })?;
    let status = response.status().as_u16();
    let text = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(friendly_http_error(status, &text));
    }
    let json: Value = serde_json::from_str(&text).map_err(|_| {
        format!(
            "{} 返回了无法解析的响应，请检查 Base URL。",
            config.display_name
        )
    })?;
    if let Some(reason) = json
        .pointer("/promptFeedback/blockReason")
        .and_then(Value::as_str)
    {
        return Err(format!(
            "{} 拒绝了这次请求（{reason}）。请调整内容后重试。",
            config.display_name
        ));
    }
    let mut out = String::new();
    if let Some(parts) = json
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
    {
        for part in parts {
            if let Some(t) = part.get("text").and_then(Value::as_str) {
                if part.get("thought").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                out.push_str(t);
            }
        }
    }
    let out = out.trim().to_string();
    if out.is_empty() {
        let finish = json
            .pointer("/candidates/0/finishReason")
            .and_then(Value::as_str)
            .unwrap_or("未知原因");
        return Err(format!(
            "{} 没有返回有效内容（{finish}）。",
            config.display_name
        ));
    }
    Ok(out)
}

pub fn flatten_prompt(messages: &[ChatMessage]) -> String {
    let mut parts = Vec::new();
    for message in messages {
        match message.role.as_str() {
            "system" => parts.push(message.content.clone()),
            "assistant" => parts.push(format!("此前的回复：\n{}", message.content)),
            _ => parts.push(message.content.clone()),
        }
    }
    parts.join("\n\n")
}

async fn cli_complete(config: &AgentConfig, messages: &[ChatMessage]) -> AppResult<String> {
    let argv = shell_words::split(config.cli_command.trim())
        .map_err(|e| format!("命令行 Agent 命令解析失败：{e}"))?;
    let Some((program, args)) = argv.split_first() else {
        return Err("请填写命令行 Agent 命令，例如：claude -p --output-format text".into());
    };
    let prompt = flatten_prompt(messages);
    let has_placeholder = args.iter().any(|a| a.contains("{prompt}"));
    let mut command = Command::new(program);
    for arg in args {
        command.arg(arg.replace("{prompt}", &prompt));
    }
    command
        .env("NO_COLOR", "1")
        .env("CLICOLOR", "0")
        .stdin(if has_placeholder {
            std::process::Stdio::null()
        } else {
            std::process::Stdio::piped()
        })
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| {
        format!("无法启动命令行 Agent「{program}」：{e}。请确认命令已安装并在 PATH 中。")
    })?;
    if !has_placeholder {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(prompt.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
    }
    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待命令行 Agent 失败：{e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let detail = if !stderr.trim().is_empty() {
            stderr
        } else {
            stdout
        };
        return Err(format!(
            "命令行 Agent 执行失败（{}）：{}",
            output.status,
            crate::minutes::truncate_chars(detail.trim(), 400)
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "命令行 Agent 没有返回内容：{}",
            crate::minutes::truncate_chars(stderr.trim(), 300)
        ));
    }
    Ok(stdout)
}

fn friendly_reqwest_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        "请求超时".into()
    } else if err.is_connect() {
        "无法建立连接，请检查网络、接口地址，或确认本地服务已启动".into()
    } else if err.is_body() || err.is_decode() {
        "响应读取失败".into()
    } else {
        "网络请求失败，请检查网络与接口地址".into()
    }
}

pub async fn list_models(
    http: &reqwest::Client,
    config: &AgentConfig,
    secrets: &SecretStore,
    api_key_override: Option<&str>,
) -> AppResult<Vec<String>> {
    settings::validate_agent_config(config)?;
    let key = resolve_request_key(config, secrets, api_key_override)?;
    let timeout = Duration::from_secs(25);
    let future = async {
        match config.kind {
            AgentKind::OpenAiCompatible => {
                let url = join_openai_url(&config.base_url, "models");
                let mut request = http.get(&url);
                if let Some(value) = bearer(key.as_deref())? {
                    request = request.header(reqwest::header::AUTHORIZATION, value);
                }
                let response = request.send().await.map_err(|e| {
                    format!(
                        "无法连接到 {}：{}",
                        config.display_name,
                        friendly_reqwest_error(&e)
                    )
                })?;
                let status = response.status().as_u16();
                let text = response.text().await.unwrap_or_default();
                if !(200..300).contains(&status) {
                    return Err(friendly_http_error(status, &text));
                }
                let json: Value = serde_json::from_str(&text)
                    .map_err(|_| format!("{} 返回的模型列表无法解析。", config.display_name))?;
                let ids: Vec<String> = json
                    .get("data")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.get("id")
                                    .and_then(Value::as_str)
                                    .or_else(|| item.get("name").and_then(Value::as_str))
                                    .map(str::to_string)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                finish_models(ids)
            }
            AgentKind::Anthropic => {
                let url = anthropic_url(&config.base_url, "models");
                let request = http
                    .get(&url)
                    .query(&[("limit", "100")])
                    .header(
                        "x-api-key",
                        header_value(key.as_deref().unwrap_or_default(), "API Key")?,
                    )
                    .header("anthropic-version", "2023-06-01");
                let response = request.send().await.map_err(|e| {
                    format!(
                        "无法连接到 {}：{}",
                        config.display_name,
                        friendly_reqwest_error(&e)
                    )
                })?;
                let status = response.status().as_u16();
                let text = response.text().await.unwrap_or_default();
                if !(200..300).contains(&status) {
                    return Err(friendly_http_error(status, &text));
                }
                let json: Value = serde_json::from_str(&text)
                    .map_err(|_| format!("{} 返回的模型列表无法解析。", config.display_name))?;
                let ids: Vec<String> = json
                    .get("data")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.get("id").and_then(Value::as_str).map(str::to_string)
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                finish_models(ids)
            }
            AgentKind::Gemini => {
                let base = config.base_url.trim().trim_end_matches('/');
                let url = if base.ends_with("/models") {
                    base.to_string()
                } else {
                    format!("{base}/models")
                };
                let response = http
                    .get(&url)
                    .query(&[("pageSize", "1000")])
                    .header(
                        "x-goog-api-key",
                        header_value(key.as_deref().unwrap_or_default(), "API Key")?,
                    )
                    .send()
                    .await
                    .map_err(|e| {
                        format!(
                            "无法连接到 {}：{}",
                            config.display_name,
                            friendly_reqwest_error(&e)
                        )
                    })?;
                let status = response.status().as_u16();
                let text = response.text().await.unwrap_or_default();
                if !(200..300).contains(&status) {
                    return Err(friendly_http_error(status, &text));
                }
                let json: Value = serde_json::from_str(&text)
                    .map_err(|_| format!("{} 返回的模型列表无法解析。", config.display_name))?;
                let ids: Vec<String> = json
                    .get("models")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|item| {
                                item.get("name")
                                    .and_then(Value::as_str)
                                    .map(|n| n.trim_start_matches("models/").to_string())
                            })
                            .filter(|id| !id.contains("embedding") && !id.contains("aqa"))
                            .collect()
                    })
                    .unwrap_or_default();
                finish_models(ids)
            }
            AgentKind::Cli => Err("命令行 Agent 不需要选择模型；请在命令中指定模型参数。".into()),
        }
    };
    match tokio::time::timeout(timeout, future).await {
        Ok(result) => result,
        Err(_) => Err("获取模型列表超时，请检查网络或接口地址。".into()),
    }
}

fn finish_models(mut ids: Vec<String>) -> AppResult<Vec<String>> {
    ids.retain(|id| !id.trim().is_empty());
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Err("平台没有返回模型列表，请手动填写模型名称。".into());
    }
    Ok(ids)
}

pub async fn test_agent(
    http: &reqwest::Client,
    config: &AgentConfig,
    secrets: &SecretStore,
    api_key_override: Option<&str>,
) -> TestResult {
    let started = Instant::now();
    let messages = vec![
        ChatMessage::system("你是一个连接测试助手。"),
        ChatMessage::user("请只回复：连接成功"),
    ];
    let options = CompletionOptions {
        json_mode: false,
        max_tokens: 32,
        timeout_secs: 45,
    };
    match complete(http, config, secrets, api_key_override, &messages, &options).await {
        Ok(_) => TestResult {
            ok: true,
            latency_ms: started.elapsed().as_millis() as u64,
            message: format!("连接成功，{} 响应正常。", config.display_name),
        },
        Err(err) => TestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            message: err,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_urls_without_duplicating_paths() {
        assert_eq!(
            join_openai_url("https://api.deepseek.com/v1/", "chat/completions"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            join_openai_url("https://x.test/v1/chat/completions", "chat/completions"),
            "https://x.test/v1/chat/completions"
        );
        assert_eq!(
            join_openai_url("http://localhost:11434/v1", "models"),
            "http://localhost:11434/v1/models"
        );
        assert_eq!(
            anthropic_url("https://api.anthropic.com", "messages"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            anthropic_url("https://proxy.test/v1/", "messages"),
            "https://proxy.test/v1/messages"
        );
        assert_eq!(gemini_url("https://generativelanguage.googleapis.com/v1beta/", "models/gemini-2.5-flash", "generateContent"), "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
    }

    #[test]
    fn error_messages_are_actionable_and_truncated() {
        let msg = friendly_http_error(401, r#"{"error":{"message":"Incorrect API key provided"}}"#);
        assert!(msg.contains("API Key 无效"));
        assert!(msg.contains("Incorrect API key"));
        assert!(friendly_http_error(429, "").contains("请求过于频繁"));
        let long = format!("{{\"message\":\"{}\"}}", "x".repeat(1000));
        assert!(friendly_http_error(500, &long).chars().count() < 330);
    }

    #[test]
    fn flatten_prompt_keeps_system_and_user() {
        let messages = vec![ChatMessage::system("规则"), ChatMessage::user("内容")];
        let flat = flatten_prompt(&messages);
        assert!(flat.starts_with("规则"));
        assert!(flat.ends_with("内容"));
    }

    fn mock_http_once(
        status: u16,
        body: &'static str,
    ) -> (String, std::sync::mpsc::Receiver<(String, String)>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let mut header_end = None;
            loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                    }
                }
                if let Some(end) = header_end {
                    let head = String::from_utf8_lossy(&raw[..end]).to_string();
                    let content_length = head
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if raw.len() >= end + content_length {
                        let body_bytes = &raw[end..end + content_length];
                        tx.send((head, String::from_utf8_lossy(body_bytes).to_string()))
                            .unwrap();
                        let reason = if status == 200 { "OK" } else { "Error" };
                        let resp = format!(
                            "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(), body
                        );
                        let _ = stream.write_all(resp.as_bytes());
                        break;
                    }
                }
            }
        });
        (format!("http://{addr}"), rx)
    }

    fn test_secrets() -> (SecretStore, tempfile_dir::TempDir) {
        let dir = tempfile_dir::TempDir::new();
        let store = SecretStore::new(dir.path());
        (store, dir)
    }

    mod tempfile_dir {
        use std::path::PathBuf;
        pub struct TempDir(PathBuf);
        impl TempDir {
            pub fn new() -> Self {
                let path = std::env::temp_dir()
                    .join(format!("sonora-agent-test-{}", uuid::Uuid::new_v4()));
                std::fs::create_dir_all(&path).unwrap();
                Self(path)
            }
            pub fn path(&self) -> &std::path::Path {
                &self.0
            }
        }
        impl Drop for TempDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
    }

    #[tokio::test]
    async fn anthropic_complete_sends_headers_and_prefills_json() {
        let (base, rx) = mock_http_once(
            200,
            r#"{"content":[{"type":"text","text":"\"title\":\"测试\",\"summary\":\"摘要\"}"}]}"#,
        );
        let (secrets, _dir) = test_secrets();
        let config = AgentConfig {
            provider_id: "custom-anthropic".into(),
            kind: AgentKind::Anthropic,
            display_name: "Mock Claude".into(),
            base_url: base,
            model: "claude-test".into(),
            cli_command: String::new(),
            requires_key: true,
        };
        let http = reqwest::Client::new();
        let messages = vec![
            ChatMessage::system("系统规则"),
            ChatMessage::user("请输出 JSON"),
        ];
        let options = CompletionOptions {
            json_mode: true,
            max_tokens: 1024,
            timeout_secs: 20,
        };
        let output = complete(
            &http,
            &config,
            &secrets,
            Some("sk-ant-test"),
            &messages,
            &options,
        )
        .await
        .unwrap();
        let (head, body) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(head.starts_with("POST /v1/messages HTTP/1.1"), "{head}");
        assert!(head.to_ascii_lowercase().contains("x-api-key: sk-ant-test"));
        assert!(head
            .to_ascii_lowercase()
            .contains("anthropic-version: 2023-06-01"));
        let parsed: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(parsed["model"], "claude-test");
        assert_eq!(parsed["system"], "系统规则");
        let msgs = parsed["messages"].as_array().unwrap();
        assert_eq!(msgs.last().unwrap()["role"], "assistant");
        assert_eq!(msgs.last().unwrap()["content"], "{");
        assert!(output.starts_with("{\"title\":\"测试\""), "{output}");
    }

    #[tokio::test]
    async fn gemini_complete_uses_header_and_parses_parts() {
        let (base, rx) = mock_http_once(
            200,
            r#"{"candidates":[{"content":{"parts":[{"text":"{\"title\":\"Gem\"}"}]}}]}"#,
        );
        let (secrets, _dir) = test_secrets();
        let config = AgentConfig {
            provider_id: "custom-gemini".into(),
            kind: AgentKind::Gemini,
            display_name: "Mock Gemini".into(),
            base_url: format!("{base}/v1beta"),
            model: "gemini-test".into(),
            cli_command: String::new(),
            requires_key: true,
        };
        let http = reqwest::Client::new();
        let messages = vec![
            ChatMessage::system("系统规则"),
            ChatMessage::user("请输出 JSON"),
        ];
        let options = CompletionOptions {
            json_mode: true,
            max_tokens: 1024,
            timeout_secs: 20,
        };
        let output = complete(
            &http,
            &config,
            &secrets,
            Some("gem-key"),
            &messages,
            &options,
        )
        .await
        .unwrap();
        let (head, body) = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(
            head.starts_with("POST /v1beta/models/gemini-test:generateContent HTTP/1.1"),
            "{head}"
        );
        assert!(head
            .to_ascii_lowercase()
            .contains("x-goog-api-key: gem-key"));
        let parsed: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(
            parsed["generationConfig"]["responseMimeType"],
            "application/json"
        );
        assert_eq!(parsed["system_instruction"]["parts"][0]["text"], "系统规则");
        assert!(output.contains("Gem"), "{output}");
    }

    #[tokio::test]
    async fn cli_agent_reads_prompt_from_stdin_or_placeholder() {
        let (secrets, _dir) = test_secrets();
        let http = reqwest::Client::new();
        let mut config = AgentConfig {
            provider_id: "cli".into(),
            kind: AgentKind::Cli,
            display_name: "cat".into(),
            base_url: String::new(),
            model: String::new(),
            cli_command: "/bin/cat".into(),
            requires_key: false,
        };
        let messages = vec![ChatMessage::system("规则A"), ChatMessage::user("内容B")];
        let options = CompletionOptions {
            json_mode: false,
            max_tokens: 100,
            timeout_secs: 10,
        };
        let out = complete(&http, &config, &secrets, None, &messages, &options)
            .await
            .unwrap();
        assert!(
            out.contains("规则A") && out.contains("内容B"),
            "stdin prompt should round-trip through cat: {out}"
        );

        config.cli_command = "/bin/echo {prompt}".into();
        let out2 = complete(&http, &config, &secrets, None, &messages, &options)
            .await
            .unwrap();
        assert!(
            out2.contains("规则A") && out2.contains("内容B"),
            "placeholder prompt should be passed as argv: {out2}"
        );
        assert_eq!(agent_label(&config), "echo（命令行）");
    }

    #[test]
    fn agent_label_handles_cli() {
        let mut cfg = settings::default_agent_config();
        cfg.kind = AgentKind::Cli;
        cfg.cli_command = "claude -p --output-format text".into();
        assert_eq!(agent_label(&cfg), "claude（命令行）");
        let cfg = settings::default_agent_config();
        assert_eq!(agent_label(&cfg), "DeepSeek · deepseek-chat");
    }
}
