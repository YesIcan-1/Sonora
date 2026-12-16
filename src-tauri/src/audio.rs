use crate::models::AppResult;
use hound::{SampleFormat, WavReader};
#[cfg(test)]
use hound::{WavSpec, WavWriter as HoundWriter};
use std::fs::{self, File};
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;
use std::process::Command;

pub const SAMPLE_RATE: u32 = 16_000;
pub const CHANNELS: u16 = 1;
pub const BITS_PER_SAMPLE: u16 = 16;
pub const BYTES_PER_FRAME: usize = 2;

pub struct WavStreamWriter {
    file: File,
    data_bytes: u64,
}

impl WavStreamWriter {
    pub fn create(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建录音目录：{e}"))?;
        }
        let mut file = File::create(path).map_err(|e| format!("无法创建录音文件：{e}"))?;
        let header = pcm16_header(0);
        file.write_all(&header)
            .map_err(|e| format!("写入音频头失败：{e}"))?;
        Ok(Self {
            file,
            data_bytes: 0,
        })
    }

    /// Accepts little-endian PCM16 mono bytes. Returns the number of complete bytes written.
    pub fn write_pcm_bytes(&mut self, bytes: &[u8]) -> AppResult<usize> {
        let even_len = bytes.len() - (bytes.len() % BYTES_PER_FRAME);
        if even_len == 0 {
            return Ok(0);
        }
        let slice = &bytes[..even_len];
        self.file
            .write_all(slice)
            .map_err(|e| format!("写入录音数据失败：{e}"))?;
        self.data_bytes += even_len as u64;
        Ok(even_len)
    }

    pub fn frames(&self) -> u64 {
        self.data_bytes / BYTES_PER_FRAME as u64
    }

    pub fn elapsed_ms(&self) -> u64 {
        self.frames() * 1000 / SAMPLE_RATE as u64
    }

    pub fn finalize(mut self) -> AppResult<u64> {
        let data_len = self.data_bytes.min(u32::MAX as u64) as u32;
        let riff_len = 36u32.saturating_add(data_len);
        self.file
            .seek(SeekFrom::Start(4))
            .and_then(|_| self.file.write_all(&riff_len.to_le_bytes()))
            .and_then(|_| self.file.seek(SeekFrom::Start(40)))
            .and_then(|_| self.file.write_all(&data_len.to_le_bytes()))
            .and_then(|_| self.file.flush())
            .map_err(|e| format!("完成录音文件失败：{e}"))?;
        Ok(self.frames())
    }
}

fn pcm16_header(data_bytes: u32) -> Vec<u8> {
    let mut header = Vec::with_capacity(44);
    let riff_len = 36u32.saturating_add(data_bytes);
    let byte_rate = SAMPLE_RATE * BYTES_PER_FRAME as u32 * CHANNELS as u32;
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&riff_len.to_le_bytes());
    header.extend_from_slice(b"WAVE");
    header.extend_from_slice(b"fmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    header.extend_from_slice(&1u16.to_le_bytes()); // PCM
    header.extend_from_slice(&CHANNELS.to_le_bytes());
    header.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    header.extend_from_slice(&byte_rate.to_le_bytes());
    header.extend_from_slice(&(CHANNELS * BITS_PER_SAMPLE / 8).to_le_bytes());
    header.extend_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    header.extend_from_slice(b"data");
    header.extend_from_slice(&data_bytes.to_le_bytes());
    header
}

#[cfg(test)]
pub fn write_wav_i16(path: &Path, samples: &[i16]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建目录：{e}"))?;
    }
    let spec = WavSpec {
        channels: CHANNELS,
        sample_rate: SAMPLE_RATE,
        bits_per_sample: BITS_PER_SAMPLE,
        sample_format: SampleFormat::Int,
    };
    let mut writer = HoundWriter::create(path, spec).map_err(|e| format!("创建 WAV 失败：{e}"))?;
    for sample in samples {
        writer
            .write_sample(*sample)
            .map_err(|e| format!("写入 WAV 失败：{e}"))?;
    }
    writer
        .finalize()
        .map_err(|e| format!("完成 WAV 失败：{e}"))?;
    Ok(())
}

#[cfg(test)]
pub fn wav_spec(path: &Path) -> AppResult<(u32, u16, u16)> {
    let reader = WavReader::open(path).map_err(|e| format!("无法读取 WAV 文件：{e}"))?;
    let spec = reader.spec();
    Ok((spec.sample_rate, spec.channels, spec.bits_per_sample))
}

pub fn wav_duration_ms(path: &Path) -> AppResult<u64> {
    let reader = WavReader::open(path).map_err(|e| format!("无法读取 WAV 文件：{e}"))?;
    let spec = reader.spec();
    let frames = reader.len() as u64 / spec.channels.max(1) as u64;
    Ok(frames * 1000 / spec.sample_rate.max(1) as u64)
}

/// Reads a 16 kHz mono 16-bit PCM WAV into normalized f32 samples.
pub fn read_wav_mono_16k(path: &Path) -> AppResult<Vec<f32>> {
    let mut reader = WavReader::open(path).map_err(|e| format!("无法读取音频文件：{e}"))?;
    let spec = reader.spec();
    if spec.sample_rate != SAMPLE_RATE
        || spec.channels != CHANNELS
        || spec.bits_per_sample != BITS_PER_SAMPLE
    {
        return Err(format!(
            "音频格式不受支持（需要 16 kHz 单声道 16-bit，实际为 {} Hz / {} 声道 / {} bit）。",
            spec.sample_rate, spec.channels, spec.bits_per_sample
        ));
    }
    if spec.sample_format != SampleFormat::Int {
        return Err("音频格式不受支持（需要 PCM 整数采样）。".into());
    }
    let mut samples = Vec::with_capacity(reader.len() as usize);
    for sample in reader.samples::<i16>() {
        let value = sample.map_err(|e| format!("读取音频采样失败：{e}"))?;
        samples.push(value as f32 / 32768.0);
    }
    Ok(samples)
}

fn rms_of_f32(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

fn rms_of_i16(samples: &[i16]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples
        .iter()
        .map(|&s| {
            let v = s as f32 / 32768.0;
            v * v
        })
        .sum();
    (sum / samples.len() as f32).sqrt()
}

/// RMS level (0..1) converted to a visual level that is lively for quiet speech too.
pub fn visual_level_from_i16(samples: &[i16]) -> f32 {
    let rms = rms_of_i16(samples);
    (rms * 5.5).clamp(0.0, 1.0)
}

/// Returns true when the audio is essentially digital silence.
pub fn is_silent(samples: &[f32]) -> bool {
    rms_of_f32(samples) < 0.0006
}

/// Computes `count` normalized peaks (0..1) for waveform drawing.
pub fn compute_waveform_peaks(path: &Path, count: usize) -> AppResult<Vec<f32>> {
    let count = count.max(8);
    let mut reader = WavReader::open(path).map_err(|e| format!("无法读取 WAV 文件：{e}"))?;
    let spec = reader.spec();
    let channels = spec.channels.max(1) as usize;
    let total_frames = (reader.len() as usize / channels).max(1);
    let mut peaks = vec![0f32; count];
    let mut frame_index = 0usize;
    for (i, sample) in reader.samples::<i16>().enumerate() {
        let value = match sample {
            Ok(v) => v,
            Err(_) => break,
        };
        if i % channels != 0 {
            continue;
        }
        let bucket = ((frame_index * count) / total_frames).min(count - 1);
        let amplitude = (value as f32 / 32768.0).abs();
        if amplitude > peaks[bucket] {
            peaks[bucket] = amplitude;
        }
        frame_index += 1;
    }
    let max_peak = peaks.iter().cloned().fold(0f32, f32::max);
    if max_peak <= f32::EPSILON {
        return Ok(vec![0.05; count]);
    }
    Ok(peaks
        .into_iter()
        .map(|p| {
            let normalized = p / max_peak;
            // Square root makes quiet speech visible without flattening loud syllables.
            normalized.sqrt().clamp(0.06, 1.0)
        })
        .collect())
}

fn is_target_wav(path: &Path) -> bool {
    match WavReader::open(path) {
        Ok(reader) => {
            let spec = reader.spec();
            spec.sample_rate == SAMPLE_RATE
                && spec.channels == CHANNELS
                && spec.bits_per_sample == BITS_PER_SAMPLE
                && spec.sample_format == SampleFormat::Int
                && reader.len() > 0
        }
        Err(_) => false,
    }
}

/// Converts any supported audio/video file into 16 kHz mono PCM16 WAV.
/// Prefers ffmpeg when installed; falls back to macOS's built-in afconvert.
pub fn normalize_audio_file(input: &Path, output: &Path) -> AppResult<u64> {
    if !input.is_file() {
        return Err(format!("找不到文件：{}", input.display()));
    }
    if let Some(parent) = output.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建录音目录：{e}"))?;
    }
    if is_target_wav(input) {
        fs::copy(input, output).map_err(|e| format!("复制音频文件失败：{e}"))?;
        return wav_duration_ms(output);
    }

    let mut errors: Vec<String> = Vec::new();

    // 1) ffmpeg (widely available via Homebrew, handles video containers too).
    let _ = fs::remove_file(output);
    match Command::new("ffmpeg")
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"])
        .arg("-i")
        .arg(input)
        .args(["-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le"])
        .arg(output)
        .output()
    {
        Ok(result) if result.status.success() && is_target_wav(output) => {
            return wav_duration_ms(output);
        }
        Ok(result) => {
            let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
            if !stderr.is_empty() {
                errors.push(format!(
                    "ffmpeg: {}",
                    stderr.lines().last().unwrap_or(&stderr)
                ));
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => errors.push(format!("ffmpeg: {err}")),
    }

    // 2) macOS built-in afconvert (handles wav, m4a, mp3, aiff, caf, mp4/mov audio).
    let _ = fs::remove_file(output);
    #[cfg(target_os = "macos")]
    {
        match Command::new("/usr/bin/afconvert")
            .args(["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"])
            .arg(input)
            .arg(output)
            .output()
        {
            Ok(result) if result.status.success() && is_target_wav(output) => {
                return wav_duration_ms(output);
            }
            Ok(result) => {
                let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
                if !stderr.is_empty() {
                    errors.push(format!(
                        "afconvert: {}",
                        stderr.lines().last().unwrap_or(&stderr)
                    ));
                }
            }
            Err(err) => errors.push(format!("afconvert: {err}")),
        }
    }

    let _ = fs::remove_file(output);
    let detail = if errors.is_empty() {
        String::new()
    } else {
        format!("（{}）", errors.join("；"))
    };
    Err(format!(
        "无法解码这个文件。请确认它是常见的音频或视频格式；安装 ffmpeg 可支持更多格式{}。",
        detail
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("sonora-audio-{name}-{}.wav", uuid::Uuid::new_v4()))
    }

    #[test]
    fn streams_wav_and_reports_elapsed_time() {
        let path = temp_path("stream");
        let mut writer = WavStreamWriter::create(&path).unwrap();
        let samples: Vec<i16> = (0..16000)
            .map(|i| ((i as f32 / 16000.0 * 440.0 * std::f32::consts::TAU).sin() * 8000.0) as i16)
            .collect();
        let mut bytes = Vec::with_capacity(samples.len() * 2);
        for s in &samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        let written = writer.write_pcm_bytes(&bytes).unwrap();
        assert_eq!(written, 32000);
        assert_eq!(writer.elapsed_ms(), 1000);
        let frames = writer.finalize().unwrap();
        assert_eq!(frames, 16000);

        let (rate, channels, bits) = wav_spec(&path).unwrap();
        assert_eq!((rate, channels, bits), (16000, 1, 16));
        assert_eq!(wav_duration_ms(&path).unwrap(), 1000);
        let decoded = read_wav_mono_16k(&path).unwrap();
        assert_eq!(decoded.len(), 16000);
        assert!(rms_of_f32(&decoded) > 0.05);
        let peaks = compute_waveform_peaks(&path, 64).unwrap();
        assert_eq!(peaks.len(), 64);
        assert!(peaks.iter().all(|p| (0.06..=1.0).contains(p)));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn silence_is_detected() {
        let silent = vec![0f32; 16000];
        assert!(is_silent(&silent));
        let tone: Vec<f32> = (0..16000)
            .map(|i| (i as f32 / 16000.0 * 440.0 * std::f32::consts::TAU).sin() * 0.2)
            .collect();
        assert!(!is_silent(&tone));
        assert!(visual_level_from_i16(&[0; 100]) < 0.01);
    }

    #[test]
    fn copies_compatible_wav_on_import() {
        let src = temp_path("src");
        let dst = temp_path("dst");
        let samples: Vec<i16> = (0..8000)
            .map(|i| if i % 2 == 0 { 1000 } else { -1000 })
            .collect();
        write_wav_i16(&src, &samples).unwrap();
        let duration = normalize_audio_file(&src, &dst).unwrap();
        assert_eq!(duration, 500);
        assert_eq!(read_wav_mono_16k(&dst).unwrap().len(), 8000);
        let _ = fs::remove_file(src);
        let _ = fs::remove_file(dst);
    }
}
