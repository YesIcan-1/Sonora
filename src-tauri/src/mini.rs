use crate::models::LiveTranscriptPreview;
use crate::state::AppState;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const MINI_LABEL: &str = "recorder-mini";
const MINI_WIDTH: f64 = 368.0;
const MINI_HEIGHT: f64 = 68.0;
const PREVIEW_HEIGHT: f64 = 116.0;
const EDGE_MARGIN_X: f64 = 14.0;
const EDGE_MARGIN_Y: f64 = 12.0;
const POLL_INTERVAL: Duration = Duration::from_millis(140);

static MONITOR_STOP: AtomicBool = AtomicBool::new(false);

/// The floating recorder pill belongs at the top-right of the usable screen area
/// (below the menu bar and left of any dock), matching the reference mini recorder.
fn top_right_position(
    area_x: i32,
    area_y: i32,
    area_w: u32,
    scale: f64,
    window_w: f64,
) -> (f64, f64) {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let left = area_x as f64 / scale;
    let top = area_y as f64 / scale;
    let width = area_w as f64 / scale;
    let x = (left + width - window_w - EDGE_MARGIN_X).max(left);
    (x, top + EDGE_MARGIN_Y)
}

fn should_show_mini(active: bool, minimized: bool, visible: bool, focused: bool) -> bool {
    active && (minimized || !visible || !focused)
}

pub fn clear_preview(state: &AppState) {
    *state.mini_preview.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

pub fn latest_preview(state: &AppState) -> Option<LiveTranscriptPreview> {
    state
        .mini_preview
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub fn emit_preview(app: &AppHandle, update: LiveTranscriptPreview) {
    if !update.text.is_empty() {
        if let Some(state) = app.try_state::<Arc<AppState>>() {
            *state.mini_preview.lock().unwrap_or_else(|e| e.into_inner()) = Some(update.clone());
        }
    }
    let _ = app.emit("recording:live", update);
}

fn create_mini_window(
    app: &AppHandle,
    main: &tauri::WebviewWindow,
    preview: bool,
) -> Result<(), String> {
    let monitor = main
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| main.primary_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let (x, y) = match monitor {
        Some(monitor) => {
            let area = monitor.work_area();
            top_right_position(
                area.position.x,
                area.position.y,
                area.size.width,
                monitor.scale_factor(),
                MINI_WIDTH,
            )
        }
        None => (EDGE_MARGIN_X, EDGE_MARGIN_Y),
    };
    let mini = WebviewWindowBuilder::new(app, MINI_LABEL, WebviewUrl::App("mini.html".into()))
        .title("声笺 · 录音状态")
        .inner_size(
            MINI_WIDTH,
            if preview { PREVIEW_HEIGHT } else { MINI_HEIGHT },
        )
        .position(x, y)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .focused(false)
        .visible(false)
        .build()
        .map_err(|e| format!("无法创建悬浮录音状态窗口：{e}"))?;
    mini.show()
        .map_err(|e| format!("无法显示悬浮录音状态窗口：{e}"))?;
    Ok(())
}

/// Watches the main window and recorder state, showing a small always-on-top recording
/// status window at the top-right of the screen whenever recording is active while the
/// main window loses focus, is minimized or is hidden. The window is destroyed as soon as it is not needed.
pub fn spawn_monitor(app: AppHandle, state: Arc<AppState>) {
    MONITOR_STOP.store(false, Ordering::Relaxed);
    let spawn_result = std::thread::Builder::new()
        .name("sonora-mini-monitor".into())
        .spawn(move || loop {
            if MONITOR_STOP.load(Ordering::Relaxed) {
                break;
            }
            let session = state
                .recorder
                .lock()
                .ok()
                .and_then(|guard| guard.as_ref().map(|recording| recording.info.live_preview));
            if let Some(main) = app.get_webview_window("main") {
                let minimized = main.is_minimized().unwrap_or(false);
                let visible = main.is_visible().unwrap_or(false);
                let focused = main.is_focused().unwrap_or(true);
                let show = should_show_mini(session.is_some(), minimized, visible, focused);
                if show {
                    if app.get_webview_window(MINI_LABEL).is_none() {
                        if let Err(err) = create_mini_window(&app, &main, session.unwrap_or(false))
                        {
                            eprintln!("[sonora] {err}");
                        }
                    }
                } else if let Some(mini) = app.get_webview_window(MINI_LABEL) {
                    let _ = mini.destroy();
                }
            }
            std::thread::sleep(POLL_INTERVAL);
        });
    if let Err(err) = spawn_result {
        eprintln!("[sonora] failed to start mini recorder monitor: {err}");
    }
}

pub fn stop_monitor() {
    MONITOR_STOP.store(true, Ordering::Relaxed);
}

pub fn hide(app: &AppHandle) {
    if let Some(mini) = app.get_webview_window(MINI_LABEL) {
        let _ = mini.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_mini_window_at_top_right_of_work_area() {
        // Retina display: work area below the menu bar, in physical pixels.
        let (x, y) = top_right_position(0, 50, 3024, 2.0, MINI_WIDTH);
        assert_eq!(x, 1512.0 - MINI_WIDTH - EDGE_MARGIN_X);
        assert_eq!(y, 25.0 + EDGE_MARGIN_Y);

        // Secondary display positioned to the right of the primary one.
        let (x, y) = top_right_position(3024, 0, 1920, 1.0, MINI_WIDTH);
        assert_eq!(x, 3024.0 + 1920.0 - MINI_WIDTH - EDGE_MARGIN_X);
        assert_eq!(y, EDGE_MARGIN_Y);
    }

    #[test]
    fn mini_window_tracks_focus_and_visibility_only_during_recording() {
        assert!(should_show_mini(true, true, true, true));
        assert!(should_show_mini(true, false, false, true));
        assert!(should_show_mini(true, true, false, false));
        assert!(!should_show_mini(false, true, true, false));
        assert!(!should_show_mini(false, false, false, false));
        assert!(should_show_mini(true, false, true, false));
        assert!(!should_show_mini(true, false, true, true));
    }
}
