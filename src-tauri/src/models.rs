use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub type AppResult<T> = Result<T, String>;

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    #[default]
    Microphone,
    TencentMeeting,
    System,
    Import,
}

impl SourceKind {
    pub fn label(&self) -> &'static str {
        match self {
            SourceKind::Microphone => "外部音频",
            SourceKind::TencentMeeting => "腾讯会议",
            SourceKind::System => "内部音频",
            SourceKind::Import => "导入文件",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecordingStatus {
    Recorded,
    Transcribing,
    Transcribed,
    Generating,
    Ready,
    Failed,
}

impl RecordingStatus {
    pub fn is_busy(&self) -> bool {
        matches!(
            self,
            RecordingStatus::Transcribing | RecordingStatus::Generating
        )
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSummary {
    pub id: String,
    pub title: String,
    pub source: SourceKind,
    pub created_at: String,
    pub duration_ms: u64,
    pub status: RecordingStatus,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub word_count: usize,
    #[serde(default)]
    pub topic_count: usize,
    #[serde(default)]
    pub action_count: usize,
    #[serde(default)]
    pub action_done_count: usize,
    #[serde(default)]
    pub agent_label: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub notice: Option<String>,
    #[serde(default)]
    pub title_locked: bool,
    #[serde(default = "default_true")]
    pub has_audio: bool,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transcript {
    pub text: String,
    pub language: String,
    pub engine: String,
    pub segments: Vec<TranscriptSegment>,
    pub created_at: String,
    #[serde(default)]
    pub edited: bool,
}

impl Transcript {
    pub fn word_count(&self) -> usize {
        count_words(&self.text)
    }
}

/// Counts CJK characters individually and contiguous Latin/digit runs as one word.
pub fn count_words(text: &str) -> usize {
    let mut count = 0usize;
    let mut in_word = false;
    for ch in text.chars() {
        if is_cjk(ch) {
            count += 1;
            in_word = false;
        } else if ch.is_alphanumeric() {
            if !in_word {
                count += 1;
                in_word = true;
            }
        } else {
            in_word = false;
        }
    }
    count
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActionItem {
    #[serde(default)]
    pub id: String,
    pub task: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub done: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Topic {
    pub title: String,
    #[serde(default)]
    pub timestamp: Option<String>,
    #[serde(default)]
    pub points: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub discussion: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    pub text: String,
    #[serde(default)]
    pub timestamp: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MinutesDocument {
    pub title: String,
    pub summary: String,
    #[serde(default)]
    pub highlights: Vec<String>,
    #[serde(default)]
    pub decisions: Vec<String>,
    #[serde(default)]
    pub action_items: Vec<ActionItem>,
    #[serde(default)]
    pub topics: Vec<Topic>,
    #[serde(default)]
    pub quotes: Vec<Quote>,
    #[serde(default)]
    pub closing_note: Option<String>,
    pub template_id: String,
    pub generated_by: String,
    pub generated_at: String,
    /// True when the model did not return valid JSON and the raw text was kept.
    #[serde(default)]
    pub raw_fallback: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MinutesTemplateInfo {
    pub id: String,
    pub name: String,
    pub description: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobProgress {
    pub recording_id: String,
    pub stage: String,
    pub progress: f64,
    pub message: String,
    pub active: bool,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecorderTick {
    pub elapsed_ms: u64,
    pub level: f32,
    pub paused: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTranscriptPreview {
    pub start_ms: u64,
    pub end_ms: u64,
    pub text: String,
    pub partial: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStartInfo {
    pub recording_id: String,
    pub session_id: String,
    pub source: SourceKind,
    pub display_name: String,
    pub includes_system_audio: bool,
    pub includes_microphone: bool,
    pub live_preview: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_channels: Option<u16>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniRecorderSnapshot {
    pub active: bool,
    pub info: Option<RecordingStartInfo>,
    pub paused: bool,
    pub preview: Option<LiveTranscriptPreview>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingDetail {
    pub summary: RecordingSummary,
    pub transcript: Option<Transcript>,
    pub minutes: Option<MinutesDocument>,
    pub audio_path: String,
    #[serde(default)]
    pub waveform: Vec<f32>,
    pub recommended_template: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub agent: bool,
    pub cloud_stt: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub file_name: String,
    pub size_mb: u32,
    pub description: String,
    pub badge: String,
    pub installed: bool,
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStatus {
    pub running: bool,
    pub app_name: String,
    pub bundle_id: String,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProgress {
    pub model_id: String,
    /// downloading | done | error | cancelled
    pub status: String,
    pub downloaded: u64,
    pub total: u64,
    pub percent: f64,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    pub app_version: String,
    pub data_dir: String,
    pub recordings: Vec<RecordingSummary>,
    pub settings: crate::settings::AppSettings,
    pub default_shortcuts: crate::settings::Shortcuts,
    pub secrets: SecretStatus,
    pub agent_presets: Vec<crate::settings::AgentPreset>,
    pub stt_presets: Vec<crate::settings::SttPreset>,
    pub templates: Vec<MinutesTemplateInfo>,
    pub models: Vec<ModelInfo>,
    pub agent_configured: bool,
    pub agent_summary: String,
    pub transcription_ready: bool,
    pub transcription_summary: String,
    pub cloud_stt_configured: bool,
    pub custom_model_active: bool,
    pub meeting: MeetingStatus,
    pub platform: String,
    /// Runtime progress keyed by recording id, so a refreshed UI can resume showing jobs.
    pub progress: HashMap<String, JobProgress>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}
