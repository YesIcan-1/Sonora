use crate::models::{AppResult, SourceKind};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentKind {
    #[serde(rename = "openai_compatible")]
    OpenAiCompatible,
    Anthropic,
    Gemini,
    Cli,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentConfig {
    pub provider_id: String,
    pub kind: AgentKind,
    pub display_name: String,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub cli_command: String,
    #[serde(default)]
    pub requires_key: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentPreset {
    pub id: String,
    pub name: String,
    pub group: String,
    pub kind: AgentKind,
    pub base_url: String,
    pub model: String,
    pub cli_command: String,
    pub requires_key: bool,
    pub description: String,
    pub model_placeholder: String,
    pub env_var: String,
}

impl AgentPreset {
    pub fn to_config(&self) -> AgentConfig {
        AgentConfig {
            provider_id: self.id.clone(),
            kind: self.kind.clone(),
            display_name: self.name.clone(),
            base_url: self.base_url.clone(),
            model: self.model.clone(),
            cli_command: self.cli_command.clone(),
            requires_key: self.requires_key,
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn preset(
    id: &str,
    name: &str,
    group: &str,
    kind: AgentKind,
    base_url: &str,
    model: &str,
    requires_key: bool,
    env_var: &str,
    description: &str,
    model_placeholder: &str,
) -> AgentPreset {
    AgentPreset {
        id: id.into(),
        name: name.into(),
        group: group.into(),
        kind,
        base_url: base_url.into(),
        model: model.into(),
        cli_command: String::new(),
        requires_key,
        description: description.into(),
        model_placeholder: model_placeholder.into(),
        env_var: env_var.into(),
    }
}

static AGENT_PRESETS: OnceLock<Vec<AgentPreset>> = OnceLock::new();

pub fn agent_presets() -> &'static [AgentPreset] {
    AGENT_PRESETS.get_or_init(|| {
        use AgentKind::*;
        vec![
            preset(
                "deepseek", "DeepSeek", "国内平台", OpenAiCompatible,
                "https://api.deepseek.com/v1", "deepseek-chat", true, "DEEPSEEK_API_KEY",
                "中文会议纪要稳定、价格低，OpenAI 兼容接口。", "deepseek-chat",
            ),
            preset(
                "qwen", "通义千问", "国内平台", OpenAiCompatible,
                "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus", true, "DASHSCOPE_API_KEY",
                "阿里云百炼兼容模式，长文理解与中文表达均衡。", "qwen-plus",
            ),
            preset(
                "kimi", "Kimi", "国内平台", OpenAiCompatible,
                "https://api.moonshot.cn/v1", "kimi-latest", true, "MOONSHOT_API_KEY",
                "Moonshot 开放平台，适合长会议与资料整理。", "kimi-latest",
            ),
            preset(
                "zhipu", "智谱 GLM", "国内平台", OpenAiCompatible,
                "https://open.bigmodel.cn/api/paas/v4", "glm-4-plus", true, "ZHIPU_API_KEY",
                "智谱开放平台，中文结构化输出稳定。", "glm-4-plus",
            ),
            preset(
                "doubao", "豆包 · 火山方舟", "国内平台", OpenAiCompatible,
                "https://ark.cn-beijing.volces.com/api/v3", "", true, "ARK_API_KEY",
                "使用火山方舟推理接入点 ID 作为模型名（如 ep-2026…）。", "填写推理接入点 ID（ep-…）",
            ),
            preset(
                "siliconflow", "硅基流动", "国内平台", OpenAiCompatible,
                "https://api.siliconflow.cn/v1", "deepseek-ai/DeepSeek-V3", true, "SILICONFLOW_API_KEY",
                "一个 Key 调用 DeepSeek、Qwen 等开源模型。", "deepseek-ai/DeepSeek-V3",
            ),
            preset(
                "openai", "OpenAI", "国际平台", OpenAiCompatible,
                "https://api.openai.com/v1", "gpt-4o-mini", true, "OPENAI_API_KEY",
                "OpenAI Chat Completions 接口。", "gpt-4o-mini",
            ),
            preset(
                "openrouter", "OpenRouter", "国际平台", OpenAiCompatible,
                "https://openrouter.ai/api/v1", "openai/gpt-4o-mini", true, "OPENROUTER_API_KEY",
                "一个密钥访问多家模型；可先获取模型列表再选择。", "openai/gpt-4o-mini",
            ),
            preset(
                "anthropic", "Anthropic Claude", "国际平台", Anthropic,
                "https://api.anthropic.com", "claude-sonnet-4-5", true, "ANTHROPIC_API_KEY",
                "直接调用 Anthropic Messages API。", "claude-sonnet-4-5",
            ),
            preset(
                "gemini", "Google Gemini", "国际平台", Gemini,
                "https://generativelanguage.googleapis.com/v1beta", "gemini-2.5-flash", true, "GEMINI_API_KEY",
                "Google Gemini generateContent 接口。", "gemini-2.5-flash",
            ),
            preset(
                "ollama", "Ollama（本地）", "本地与自定义", OpenAiCompatible,
                "http://localhost:11434/v1", "qwen2.5:7b", false, "",
                "在本机运行 Ollama，转写文本不离开这台 Mac。需先拉取对应模型。", "qwen2.5:7b",
            ),
            preset(
                "lmstudio", "LM Studio（本地）", "本地与自定义", OpenAiCompatible,
                "http://localhost:1234/v1", "local-model", false, "",
                "连接 LM Studio 本地服务器的 OpenAI 兼容接口。", "local-model",
            ),
            AgentPreset {
                id: "cli".into(),
                name: "命令行 Agent".into(),
                group: "本地与自定义".into(),
                kind: Cli,
                base_url: String::new(),
                model: String::new(),
                cli_command: "claude -p --output-format text".into(),
                requires_key: false,
                description: "把完整提示词交给本机命令行 Agent（Claude Code、Codex、OpenCode 等）。命令未包含 {prompt} 时通过标准输入传入。".into(),
                model_placeholder: String::new(),
                env_var: String::new(),
            },
            preset(
                "custom", "自定义 OpenAI 兼容", "本地与自定义", OpenAiCompatible,
                "http://localhost:8000/v1", "", false, "",
                "任意 OpenAI 兼容的 Chat Completions 服务；本地服务可留空 API Key。", "填写模型名称",
            ),
        ]
    })
}

pub fn preset_by_id(id: &str) -> Option<&'static AgentPreset> {
    agent_presets().iter().find(|p| p.id == id)
}

pub fn default_agent_config() -> AgentConfig {
    preset_by_id("deepseek")
        .map(|p| p.to_config())
        .unwrap_or_else(|| agent_presets()[0].to_config())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptionEngineKind {
    #[default]
    Local,
    Cloud,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct TranscriptionConfig {
    pub engine: TranscriptionEngineKind,
    pub language: String,
    pub local_model_id: String,
    pub custom_model_path: String,
    pub cloud_provider_id: String,
    pub cloud_base_url: String,
    pub cloud_model: String,
}

impl Default for TranscriptionConfig {
    fn default() -> Self {
        Self {
            engine: TranscriptionEngineKind::Local,
            language: "zh".into(),
            local_model_id: crate::sensevoice::MODEL_ID.into(),
            custom_model_path: String::new(),
            cloud_provider_id: "openai_whisper".into(),
            cloud_base_url: "https://api.openai.com/v1".into(),
            cloud_model: "whisper-1".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SttPreset {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub requires_key: bool,
    pub description: String,
    pub env_var: String,
}

static STT_PRESETS: OnceLock<Vec<SttPreset>> = OnceLock::new();

pub fn stt_presets() -> &'static [SttPreset] {
    STT_PRESETS.get_or_init(|| {
        vec![
            SttPreset {
                id: "openai_whisper".into(),
                name: "OpenAI Whisper".into(),
                base_url: "https://api.openai.com/v1".into(),
                model: "whisper-1".into(),
                requires_key: true,
                description: "OpenAI 官方音频转写接口，单文件上限 25 MB。".into(),
                env_var: "OPENAI_API_KEY".into(),
            },
            SttPreset {
                id: "groq_whisper".into(),
                name: "Groq Whisper".into(),
                base_url: "https://api.groq.com/openai/v1".into(),
                model: "whisper-large-v3-turbo".into(),
                requires_key: true,
                description: "速度很快的 Whisper 云端推理，适合较短的音频。".into(),
                env_var: "GROQ_API_KEY".into(),
            },
            SttPreset {
                id: "siliconflow_stt".into(),
                name: "硅基流动 SenseVoice".into(),
                base_url: "https://api.siliconflow.cn/v1".into(),
                model: "FunAudioLLM/SenseVoiceSmall".into(),
                requires_key: true,
                description: "中文识别效果好的云端转写接口。".into(),
                env_var: "SILICONFLOW_API_KEY".into(),
            },
            SttPreset {
                id: "custom_whisper".into(),
                name: "自定义 Whisper 兼容".into(),
                base_url: String::new(),
                model: "whisper-1".into(),
                requires_key: false,
                description: "任意兼容 /audio/transcriptions 的服务地址与模型。".into(),
                env_var: String::new(),
            },
        ]
    })
}

pub fn stt_preset_by_id(id: &str) -> Option<&'static SttPreset> {
    stt_presets().iter().find(|p| p.id == id)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct GlobalShortcuts {
    pub toggle_window: String,
    pub toggle_recording: String,
}

impl Default for GlobalShortcuts {
    fn default() -> Self {
        Self {
            toggle_window: "CmdOrCtrl+Shift+M".into(),
            toggle_recording: "CmdOrCtrl+Shift+R".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct AppShortcuts {
    pub new_recording: String,
    pub import_audio: String,
    pub search: String,
    pub generate_minutes: String,
    pub copy_summary: String,
    pub export_html: String,
    pub show_summary: String,
    pub show_transcript: String,
}

impl Default for AppShortcuts {
    fn default() -> Self {
        Self {
            new_recording: "CmdOrCtrl+N".into(),
            import_audio: "CmdOrCtrl+O".into(),
            search: "CmdOrCtrl+F".into(),
            generate_minutes: "CmdOrCtrl+G".into(),
            copy_summary: "CmdOrCtrl+Shift+C".into(),
            export_html: "CmdOrCtrl+Shift+E".into(),
            show_summary: "CmdOrCtrl+1".into(),
            show_transcript: "CmdOrCtrl+2".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct Shortcuts {
    pub global: GlobalShortcuts,
    pub app: AppShortcuts,
}

impl Shortcuts {
    /// Flattened (action, accelerator) pairs. Names match frontend shortcut metadata.
    pub fn pairs(&self) -> Vec<(&'static str, &str)> {
        vec![
            ("global.toggle_window", self.global.toggle_window.as_str()),
            (
                "global.toggle_recording",
                self.global.toggle_recording.as_str(),
            ),
            ("app.new_recording", self.app.new_recording.as_str()),
            ("app.import_audio", self.app.import_audio.as_str()),
            ("app.search", self.app.search.as_str()),
            ("app.generate_minutes", self.app.generate_minutes.as_str()),
            ("app.copy_summary", self.app.copy_summary.as_str()),
            ("app.export_html", self.app.export_html.as_str()),
            ("app.show_summary", self.app.show_summary.as_str()),
            ("app.show_transcript", self.app.show_transcript.as_str()),
        ]
    }
}

fn default_true_setting() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
#[serde(default)]
pub struct AppSettings {
    pub agent: AgentConfig,
    pub transcription: TranscriptionConfig,
    pub shortcuts: Shortcuts,
    pub auto_summarize: bool,
    pub default_template: String,
    pub live_preview: bool,
    pub last_source: SourceKind,
    #[serde(default = "default_true_setting")]
    pub show_menu_bar_icon: bool,
    #[serde(default = "default_true_setting")]
    pub show_dock_icon: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            agent: default_agent_config(),
            transcription: TranscriptionConfig::default(),
            shortcuts: Shortcuts::default(),
            auto_summarize: true,
            default_template: "meeting".into(),
            live_preview: true,
            last_source: SourceKind::Microphone,
            show_menu_bar_icon: true,
            show_dock_icon: true,
        }
    }
}

impl AppSettings {
    /// Repairs unknown IDs and invalid shortcuts after loading older or hand-edited settings.
    pub fn normalize(&mut self) {
        if preset_by_id(&self.agent.provider_id).is_none() {
            self.agent = default_agent_config();
        }
        if stt_preset_by_id(&self.transcription.cloud_provider_id).is_none() {
            self.transcription.cloud_provider_id = "openai_whisper".into();
        }
        if !matches!(
            self.transcription.language.as_str(),
            "auto" | "zh" | "en" | "ja" | "ko"
        ) {
            self.transcription.language = "auto".into();
        }
        if crate::settings::models()
            .iter()
            .all(|m| m.id != self.transcription.local_model_id)
        {
            self.transcription.local_model_id = "base".into();
        }
        if crate::minutes::template_by_id(&self.default_template).is_none() {
            self.default_template = "meeting".into();
        }
        if validate_shortcuts(&self.shortcuts).is_err() {
            self.shortcuts = Shortcuts::default();
        }
        // The app-specific Tencent Meeting source was folded into internal audio capture.
        if self.last_source == SourceKind::TencentMeeting {
            self.last_source = SourceKind::System;
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct ModelDef {
    pub id: &'static str,
    pub name: &'static str,
    pub file_name: &'static str,
    pub size_mb: u32,
    pub description: &'static str,
    pub badge: &'static str,
}

pub fn models() -> &'static [ModelDef] {
    &[
        ModelDef {
            id: crate::sensevoice::MODEL_ID,
            name: "SenseVoice Small",
            file_name: crate::sensevoice::MODEL_DIR,
            size_mb: 156,
            description: "中文优先。按语音停顿分段，录音时更新预览，支持简体中文与标点。",
            badge: "中文推荐",
        },
        ModelDef {
            id: "tiny",
            name: "Whisper Tiny",
            file_name: "ggml-tiny.bin",
            size_mb: 75,
            description: "最快，适合短语音、口述备忘与低配设备。",
            badge: "轻量",
        },
        ModelDef {
            id: "base",
            name: "Whisper Base",
            file_name: "ggml-base.bin",
            size_mb: 142,
            description: "均衡的多语言模型，适合日常录音。",
            badge: "均衡",
        },
        ModelDef {
            id: "small",
            name: "Whisper Small",
            file_name: "ggml-small.bin",
            size_mb: 466,
            description: "更准确，适合访谈、课程与较长的录音。",
            badge: "进阶",
        },
        ModelDef {
            id: "large-v3-turbo-q5",
            name: "Whisper Large v3 Turbo",
            file_name: "ggml-large-v3-turbo-q5_0.bin",
            size_mb: 574,
            description: "较大的多语言模型，适合长录音。",
            badge: "多语言",
        },
    ]
}

pub fn model_by_id(id: &str) -> Option<&'static ModelDef> {
    models().iter().find(|m| m.id == id)
}

pub fn model_download_urls(file_name: &str) -> [String; 2] {
    [
        format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{file_name}"),
        format!("https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/{file_name}"),
    ]
}

pub fn agent_env_var(provider_id: &str) -> Option<&'static str> {
    preset_by_id(provider_id)
        .map(|p| p.env_var.as_str())
        .filter(|s| !s.is_empty())
}

pub fn stt_env_var(provider_id: &str) -> Option<&'static str> {
    stt_preset_by_id(provider_id)
        .map(|p| p.env_var.as_str())
        .filter(|s| !s.is_empty())
}

pub fn validate_base_url(kind: &AgentKind, url: &str) -> AppResult<()> {
    if kind == &AgentKind::Cli {
        return Ok(());
    }
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("请填写接口地址（Base URL）。".into());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "接口地址格式不正确，请填写完整的 http(s) 地址。".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("接口地址必须以 http:// 或 https:// 开头，并包含主机名。".into());
    }
    Ok(())
}

pub fn validate_agent_config(config: &AgentConfig) -> AppResult<()> {
    if config.kind == AgentKind::Cli {
        if config.cli_command.trim().is_empty() {
            return Err("请填写命令行 Agent 命令，例如：claude -p --output-format text".into());
        }
        return Ok(());
    }
    validate_base_url(&config.kind, &config.base_url)?;
    if config.model.trim().is_empty() {
        return Err("请填写模型名称（豆包请填写推理接入点 ID）。".into());
    }
    Ok(())
}

pub fn validate_transcription_config(config: &TranscriptionConfig) -> AppResult<()> {
    if config.engine == TranscriptionEngineKind::Cloud {
        let custom = config.cloud_provider_id == "custom_whisper";
        if config.cloud_base_url.trim().is_empty() || config.cloud_model.trim().is_empty() {
            return Err("云端转写需要填写接口地址与模型名称。".into());
        }
        if custom || !config.cloud_base_url.trim().is_empty() {
            let url = reqwest::Url::parse(config.cloud_base_url.trim())
                .map_err(|_| "云端转写接口地址格式不正确。".to_string())?;
            if !matches!(url.scheme(), "http" | "https") {
                return Err("云端转写接口地址必须以 http:// 或 https:// 开头。".into());
            }
        }
    }
    if !config.custom_model_path.trim().is_empty() {
        let path = std::path::Path::new(config.custom_model_path.trim());
        if !path.is_file() {
            return Err("自定义模型文件不存在，请重新选择 .bin 或 .gguf 模型文件。".into());
        }
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub struct ParsedAccelerator {
    pub primary: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: String,
}

pub fn parse_accelerator(input: &str) -> AppResult<ParsedAccelerator> {
    let raw = input.trim();
    if raw.is_empty() {
        return Err("快捷键不能为空。".into());
    }
    let parts: Vec<&str> = raw
        .split('+')
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.is_empty() {
        return Err(format!("无法识别快捷键「{input}」。"));
    }
    let mut primary = false;
    let mut alt = false;
    let mut shift = false;
    let mut key: Option<String> = None;
    for (idx, part) in parts.iter().enumerate() {
        let lower = part.to_ascii_lowercase();
        let is_last = idx == parts.len() - 1;
        match lower.as_str() {
            "cmdorctrl" | "commandorcontrol" | "cmd" | "command" | "ctrl" | "control" => {
                if is_last {
                    return Err("快捷键需要包含一个非修饰键。".into());
                }
                primary = true;
            }
            "alt" | "option" | "opt" => {
                if is_last {
                    return Err("快捷键需要包含一个非修饰键。".into());
                }
                alt = true;
            }
            "shift" => {
                if is_last {
                    return Err("快捷键需要包含一个非修饰键。".into());
                }
                shift = true;
            }
            _ => {
                if !is_last || key.is_some() {
                    return Err(format!("无法识别快捷键「{input}」。"));
                }
                key = Some(normalize_key(part)?);
            }
        }
    }
    let key = key.ok_or_else(|| "快捷键需要包含一个非修饰键。".to_string())?;
    let is_function_key = key.starts_with('F')
        && key[1..]
            .parse::<u8>()
            .map(|n| (1..=12).contains(&n))
            .unwrap_or(false);
    if !primary && !alt && !shift && !is_function_key {
        return Err("快捷键至少需要一个修饰键（⌘、⌥、⌃ 或 ⇧）。".into());
    }
    if key == "ESCAPE" {
        return Err("Esc 保留给取消操作，不能设为快捷键。".into());
    }
    if key == "SPACE" && !primary && !alt {
        return Err("Space 快捷键需要搭配 ⌘ 或 ⌥。".into());
    }
    let reserved_plain = primary
        && !alt
        && !shift
        && matches!(
            key.as_str(),
            "H" | "M" | "W" | "TAB" | "SPACE" | "BACKQUOTE" | "COMMA"
        );
    let reserved_logout = primary && !alt && key == "Q";
    if reserved_plain || reserved_logout {
        return Err(format!("⌘{key} 是系统或应用的标准快捷键，已被保留。"));
    }
    Ok(ParsedAccelerator {
        primary,
        alt,
        shift,
        key,
    })
}

fn normalize_key(part: &str) -> AppResult<String> {
    let upper = part.trim().to_ascii_uppercase();
    let alias = match upper.as_str() {
        "RETURN" => "ENTER",
        "ESC" => "ESCAPE",
        " " => "SPACE",
        other => other,
    };
    if alias.len() == 1 {
        let ch = alias.chars().next().unwrap();
        if ch.is_ascii_alphanumeric() {
            return Ok(alias.to_string());
        }
        return match ch {
            ',' => Ok("COMMA".into()),
            '.' => Ok("PERIOD".into()),
            '/' => Ok("SLASH".into()),
            ';' => Ok("SEMICOLON".into()),
            '\'' => Ok("QUOTE".into()),
            '[' => Ok("BRACKETLEFT".into()),
            ']' => Ok("BRACKETRIGHT".into()),
            '-' => Ok("MINUS".into()),
            '=' => Ok("EQUAL".into()),
            '`' => Ok("BACKQUOTE".into()),
            _ => Err(format!("不支持的按键「{part}」。")),
        };
    }
    let allowed = [
        "SPACE",
        "ENTER",
        "PERIOD",
        "COMMA",
        "SLASH",
        "SEMICOLON",
        "QUOTE",
        "BRACKETLEFT",
        "BRACKETRIGHT",
        "MINUS",
        "EQUAL",
        "BACKQUOTE",
        "UP",
        "DOWN",
        "LEFT",
        "RIGHT",
        "HOME",
        "END",
        "PAGEUP",
        "PAGEDOWN",
        "DELETE",
        "BACKSPACE",
        "F1",
        "F2",
        "F3",
        "F4",
        "F5",
        "F6",
        "F7",
        "F8",
        "F9",
        "F10",
        "F11",
        "F12",
    ];
    if allowed.contains(&alias) {
        Ok(alias.to_string())
    } else {
        Err(format!("不支持的按键「{part}」。"))
    }
}

pub fn canonical_accelerator(parsed: &ParsedAccelerator) -> String {
    let mut parts = Vec::new();
    if parsed.primary {
        parts.push("CmdOrCtrl".to_string());
    }
    if parsed.alt {
        parts.push("Alt".to_string());
    }
    if parsed.shift {
        parts.push("Shift".to_string());
    }
    parts.push(parsed.key.clone());
    parts.join("+")
}

pub fn normalize_accelerator(input: &str) -> AppResult<String> {
    parse_accelerator(input).map(|p| canonical_accelerator(&p))
}

pub fn validate_shortcuts(shortcuts: &Shortcuts) -> AppResult<()> {
    let mut seen = HashSet::new();
    let mut frames: Vec<(String, String)> = Vec::new();
    for (name, value) in shortcuts.pairs() {
        let parsed =
            parse_accelerator(value).map_err(|e| format!("{}：{e}", action_label(name)))?;
        let canonical = canonical_accelerator(&parsed);
        if !seen.insert(canonical.clone()) {
            return Err(format!(
                "快捷键冲突：「{}」与其他动作重复使用了 {canonical}。",
                action_label(name)
            ));
        }
        frames.push((name.to_string(), value.to_string()));
    }
    Ok(())
}

pub fn action_label(name: &str) -> &'static str {
    match name {
        "global.toggle_window" => "显示 / 隐藏声笺",
        "global.toggle_recording" => "开始 / 完成录音",
        "app.new_recording" => "新建录音",
        "app.import_audio" => "导入音频",
        "app.search" => "搜索纪要",
        "app.generate_minutes" => "生成纪要",
        "app.copy_summary" => "复制纪要",
        "app.export_html" => "导出网页",
        "app.show_summary" => "显示纪要",
        "app.show_transcript" => "显示转写",
        _ => "快捷键",
    }
}

/// Normalizes every shortcut to its canonical spelling for stable persistence and comparison.
pub fn normalize_shortcuts(shortcuts: &Shortcuts) -> AppResult<Shortcuts> {
    let mut out = shortcuts.clone();
    out.global.toggle_window = normalize_accelerator(&shortcuts.global.toggle_window)?;
    out.global.toggle_recording = normalize_accelerator(&shortcuts.global.toggle_recording)?;
    out.app.new_recording = normalize_accelerator(&shortcuts.app.new_recording)?;
    out.app.import_audio = normalize_accelerator(&shortcuts.app.import_audio)?;
    out.app.search = normalize_accelerator(&shortcuts.app.search)?;
    out.app.generate_minutes = normalize_accelerator(&shortcuts.app.generate_minutes)?;
    out.app.copy_summary = normalize_accelerator(&shortcuts.app.copy_summary)?;
    out.app.export_html = normalize_accelerator(&shortcuts.app.export_html)?;
    out.app.show_summary = normalize_accelerator(&shortcuts.app.show_summary)?;
    out.app.show_transcript = normalize_accelerator(&shortcuts.app.show_transcript)?;
    validate_shortcuts(&out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcuts_are_valid() {
        assert!(validate_shortcuts(&Shortcuts::default()).is_ok());
    }

    #[test]
    fn canonicalizes_modifier_order() {
        assert_eq!(
            normalize_accelerator("Shift+CmdOrCtrl+R").unwrap(),
            "CmdOrCtrl+Shift+R"
        );
        assert_eq!(
            normalize_accelerator("Option+Command+Space").unwrap(),
            "CmdOrCtrl+Alt+SPACE"
        );
    }

    #[test]
    fn rejects_reserved_and_duplicate_shortcuts() {
        let mut s = Shortcuts::default();
        s.app.new_recording = "CmdOrCtrl+Q".into();
        assert!(validate_shortcuts(&s).is_err());

        let mut s = Shortcuts::default();
        s.app.search = s.app.new_recording.clone();
        let err = validate_shortcuts(&s).unwrap_err();
        assert!(err.contains("冲突"), "{err}");
    }

    #[test]
    fn requires_modifier_except_function_keys() {
        assert!(parse_accelerator("R").is_err());
        assert!(parse_accelerator("F5").is_ok());
        assert!(parse_accelerator("CmdOrCtrl+Shift+R").is_ok());
    }

    #[test]
    fn unknown_ids_are_repaired() {
        let mut settings = AppSettings::default();
        settings.agent.provider_id = "gone".into();
        settings.default_template = "nope".into();
        settings.transcription.local_model_id = "huge".into();
        settings.transcription.language = "xx".into();
        settings.normalize();
        assert_eq!(settings.agent.provider_id, "deepseek");
        assert_eq!(settings.default_template, "meeting");
        assert_eq!(settings.transcription.local_model_id, "base");
        assert_eq!(settings.transcription.language, "auto");
    }
}
