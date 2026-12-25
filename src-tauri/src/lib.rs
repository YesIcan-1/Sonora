mod agent;
mod audio;
mod capture;
mod commands;
mod export;
mod jobs;
mod menu;
mod mic;
mod mini;
mod minutes;
mod model_manager;
mod models;
mod secrets;
mod sensevoice;
mod settings;
mod shortcuts;
mod state;
mod store;
mod transcribe;
mod word;

use state::AppState;
use tauri::{Manager, RunEvent, WindowEvent};

fn setup_error(message: impl Into<String>) -> Box<dyn std::error::Error> {
    Box::new(std::io::Error::other(message.into()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    shortcuts::on_shortcut_event(app, shortcut, event.state);
                })
                .build(),
        )
        .setup(|app| {
            let version = app.package_info().version.to_string();
            let data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| setup_error(format!("无法确定应用数据目录：{e}")))?;
            let state = AppState::new(data_dir, version.clone()).map_err(setup_error)?;
            let settings = state.settings_snapshot();

            app.manage(state.clone());

            menu::apply_menu(app.handle(), &version, &settings.shortcuts, false)
                .map_err(|e| setup_error(format!("无法创建应用菜单：{e}")))?;
            menu::create_tray(app.handle()).map_err(setup_error)?;
            menu::apply_visibility(
                app.handle(),
                settings.show_menu_bar_icon,
                settings.show_dock_icon,
            );
            shortcuts::apply_global_shortcuts(app.handle(), &state, &settings.shortcuts)
                .map_err(setup_error)?;
            mini::spawn_monitor(app.handle().clone(), state.clone());
            jobs::compact_saved_audio(app.handle().clone(), state);

            Ok(())
        })
        .on_menu_event(|app, event| {
            menu::handle_menu_event(app, event.id().as_ref());
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    // Keep Sonora alive in the menu bar; Cmd+Q quits.
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap,
            commands::detect_meeting,
            commands::open_tencent_meeting,
            commands::start_recording,
            commands::pause_recording,
            commands::resume_recording,
            commands::stop_recording,
            commands::stop_recording_from_mini,
            commands::mini_snapshot,
            commands::focus_main_window,
            commands::discard_recording,
            commands::import_audio,
            commands::get_recording,
            commands::delete_recording,
            commands::delete_recording_audio,
            commands::storage_usage,
            commands::has_saved_key,
            commands::rename_recording,
            commands::set_action_done,
            commands::save_transcript,
            commands::retry_recording,
            commands::regenerate_minutes,
            commands::transcribe_recording,
            commands::render_minutes,
            commands::export_minutes,
            commands::open_path,
            commands::reveal_path,
            commands::save_agent_settings,
            commands::save_transcription_settings,
            commands::save_shortcuts,
            commands::set_shortcut_capture,
            commands::save_preferences,
            commands::test_agent,
            commands::list_agent_models,
            commands::download_model,
            commands::cancel_model_download,
            commands::delete_model,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Sonora")
        .run(|app, event| {
            // Release the cached Whisper/Metal context before the process exits; otherwise
            // ggml's Metal teardown can assert while draining its resource set.
            if let RunEvent::Exit = event {
                mini::stop_monitor();
                transcribe::clear_model_cache();
            }
            #[cfg(target_os = "macos")]
            if let RunEvent::Reopen {
                has_visible_windows,
                ..
            } = event
            {
                if !has_visible_windows {
                    menu::show_main_window(app);
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = app;
            }
        });
}
