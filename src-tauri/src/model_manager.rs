use crate::models::{AppResult, ModelProgress};
use crate::sensevoice;
use crate::settings::{self, ModelDef, TranscriptionEngineKind};
use crate::state::AppState;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

fn emit(app: &AppHandle, progress: ModelProgress) {
    let _ = app.emit("model:progress", &progress);
}

pub fn start_download(app: AppHandle, state: Arc<AppState>, model_id: String) -> AppResult<()> {
    let def = settings::model_by_id(&model_id).ok_or_else(|| format!("未知的模型：{model_id}"))?;
    let models_dir = state.store.models_dir();
    let final_path = models_dir.join(def.file_name);
    if crate::transcribe::model_installed(def, &final_path) {
        emit(
            &app,
            ModelProgress {
                model_id,
                status: "done".into(),
                downloaded: 0,
                total: 0,
                percent: 100.0,
                message: Some("模型已存在".into()),
            },
        );
        return Ok(());
    }
    {
        let mut downloading = state.downloading.lock().unwrap_or_else(|e| e.into_inner());
        if downloading.contains(&model_id) {
            return Err("该模型正在下载中。".into());
        }
        downloading.insert(model_id.clone());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    state
        .download_flags
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(model_id.clone(), cancel.clone());

    tauri::async_runtime::spawn(run_download(app, state, def, cancel));
    Ok(())
}

async fn run_download(
    app: AppHandle,
    state: Arc<AppState>,
    def: &'static ModelDef,
    cancel: Arc<AtomicBool>,
) {
    let model_id = def.id.to_string();
    let models_dir = state.store.models_dir();
    let _ = tokio::fs::create_dir_all(&models_dir).await;
    let part_path = models_dir.join(format!("{}.part", def.file_name));
    let final_path = models_dir.join(def.file_name);
    let is_sensevoice = def.id == sensevoice::MODEL_ID;
    let (urls, expected_bytes) = if is_sensevoice {
        (
            vec![format!(
                "{}/{}.tar.bz2",
                sensevoice::RELEASE_URL,
                sensevoice::ARCHIVE_NAME
            )],
            sensevoice::ARCHIVE_BYTES,
        )
    } else {
        (
            settings::model_download_urls(def.file_name).to_vec(),
            def.size_mb as u64 * 1024 * 1024,
        )
    };
    let mut errors: Vec<String> = Vec::new();

    emit(
        &app,
        ModelProgress {
            model_id: model_id.clone(),
            status: "downloading".into(),
            downloaded: 0,
            total: expected_bytes,
            percent: 0.0,
            message: Some("正在连接模型仓库…".into()),
        },
    );

    let mut succeeded = false;
    for (index, url) in urls.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let _ = tokio::fs::remove_file(&part_path).await;
        // Race the download against cancellation so cancel reacts immediately even while the
        // HTTP connection is still being established or waiting for the next chunk.
        let outcome = tokio::select! {
            result = download_one(&app, &state, &model_id, url, &part_path, expected_bytes, &cancel) => result,
            _ = wait_for_cancel(&cancel) => Err("已取消".to_string()),
        };
        match outcome {
            Ok(downloaded) => {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                let installed = if is_sensevoice {
                    emit(
                        &app,
                        ModelProgress {
                            model_id: model_id.clone(),
                            status: "downloading".into(),
                            downloaded,
                            total: expected_bytes,
                            percent: 99.5,
                            message: Some("正在校验并安装模型…".into()),
                        },
                    );
                    install_sensevoice(&state, &part_path, &final_path, &cancel).await
                } else {
                    tokio::fs::rename(&part_path, &final_path)
                        .await
                        .map_err(|err| format!("保存模型失败：{err}"))
                };
                match installed {
                    Ok(_) => {
                        emit(
                            &app,
                            ModelProgress {
                                model_id: model_id.clone(),
                                status: "done".into(),
                                downloaded,
                                total: downloaded,
                                percent: 100.0,
                                message: Some("模型下载完成".into()),
                            },
                        );
                        succeeded = true;
                        break;
                    }
                    Err(err) => {
                        errors.push(err);
                    }
                }
            }
            Err(err) => {
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
                errors.push(format!("源 {}：{}", index + 1, err));
            }
        }
    }

    let _ = tokio::fs::remove_file(&part_path).await;
    if !succeeded {
        if cancel.load(Ordering::Relaxed) {
            emit(
                &app,
                ModelProgress {
                    model_id: model_id.clone(),
                    status: "cancelled".into(),
                    downloaded: 0,
                    total: expected_bytes,
                    percent: 0.0,
                    message: Some("已取消下载".into()),
                },
            );
        } else {
            emit(
                &app,
                ModelProgress {
                    model_id: model_id.clone(),
                    status: "error".into(),
                    downloaded: 0,
                    total: expected_bytes,
                    percent: 0.0,
                    message: Some(format!(
                        "模型下载失败：{}。请检查网络后重试。",
                        crate::minutes::truncate_chars(&errors.join("；"), 300)
                    )),
                },
            );
        }
    }
    state
        .downloading
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&model_id);
    state
        .download_flags
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&model_id);
}

async fn install_sensevoice(
    state: &AppState,
    part: &Path,
    destination: &Path,
    cancel: &Arc<AtomicBool>,
) -> AppResult<()> {
    let download_vad = async {
        let response = state
            .http
            .get(format!("{}/{}", sensevoice::RELEASE_URL, sensevoice::VAD))
            .send()
            .await
            .map_err(|err| format!("下载语音检测组件失败：{err}"))?
            .error_for_status()
            .map_err(|err| format!("下载语音检测组件失败：{err}"))?;
        if response
            .content_length()
            .is_some_and(|bytes| bytes != sensevoice::VAD_BYTES)
        {
            return Err("语音检测组件下载不完整。".to_string());
        }
        response
            .bytes()
            .await
            .map_err(|err| format!("读取语音检测组件失败：{err}"))
    };
    let vad = tokio::select! {
        result = download_vad => result?,
        _ = wait_for_cancel(cancel) => return Err("已取消下载".into()),
    };
    let part = part.to_path_buf();
    let destination = destination.to_path_buf();
    let cancel = cancel.clone();
    tauri::async_runtime::spawn_blocking(move || {
        sensevoice::install(&part, &vad, &destination, &cancel)
    })
    .await
    .map_err(|err| format!("安装模型失败：{err}"))?
}

async fn wait_for_cancel(cancel: &Arc<AtomicBool>) {
    while !cancel.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

async fn download_one(
    app: &AppHandle,
    state: &AppState,
    model_id: &str,
    url: &str,
    part_path: &Path,
    expected_bytes: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<u64, String> {
    let response = state.http.get(url).send().await.map_err(|e| {
        if e.is_timeout() {
            "连接超时".to_string()
        } else if e.is_connect() {
            "无法建立连接".to_string()
        } else {
            "网络请求失败".to_string()
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {}", status.as_u16()));
    }
    let total = response
        .content_length()
        .filter(|n| *n > 0)
        .unwrap_or(expected_bytes)
        .max(expected_bytes / 2);
    let mut file = tokio::fs::File::create(part_path)
        .await
        .map_err(|e| format!("无法创建模型文件：{e}"))?;
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);
    let mut response = response;
    while let Some(chunk) = response.chunk().await.map_err(|_| "下载中断".to_string())? {
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("写入模型文件失败：{e}"))?;
        downloaded += chunk.len() as u64;
        if last_emit.elapsed() >= Duration::from_millis(140) {
            let percent = if total > 0 {
                (downloaded as f64 / total as f64 * 100.0).min(99.5)
            } else {
                0.0
            };
            emit(
                app,
                ModelProgress {
                    model_id: model_id.to_string(),
                    status: "downloading".into(),
                    downloaded,
                    total,
                    percent,
                    message: None,
                },
            );
            last_emit = Instant::now();
        }
    }
    file.flush()
        .await
        .map_err(|e| format!("写入模型文件失败：{e}"))?;
    drop(file);
    if downloaded < 1024 * 1024 {
        return Err("下载的文件不完整".into());
    }
    Ok(downloaded)
}

pub fn cancel_download(state: &AppState, model_id: &str) -> AppResult<()> {
    let flags = state
        .download_flags
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match flags.get(model_id) {
        Some(flag) => {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }
        None => Err("该模型当前没有在下载。".into()),
    }
}

pub fn delete_model(state: &AppState, model_id: &str) -> AppResult<()> {
    let def = settings::model_by_id(model_id).ok_or_else(|| format!("未知的模型：{model_id}"))?;
    let settings = state.settings_snapshot();
    if settings.transcription.engine == TranscriptionEngineKind::Local
        && settings.transcription.local_model_id == model_id
        && settings.transcription.custom_model_path.trim().is_empty()
    {
        return Err("当前正在使用这个模型。请先切换到其他模型，再删除它。".into());
    }
    if state
        .downloading
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(model_id)
    {
        return Err("模型正在下载中，请先取消下载后再删除。".into());
    }
    let path = state.store.models_dir().join(def.file_name);
    if model_id == sensevoice::MODEL_ID && path.is_dir() {
        std::fs::remove_dir_all(&path).map_err(|e| format!("删除模型失败：{e}"))?;
        sensevoice::clear_cache();
    } else if path.is_file() {
        std::fs::remove_file(&path).map_err(|e| format!("删除模型失败：{e}"))?;
    }
    let part = state
        .store
        .models_dir()
        .join(format!("{}.part", def.file_name));
    let _ = std::fs::remove_file(part);
    Ok(())
}
