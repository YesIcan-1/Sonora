use crate::menu;
use crate::models::AppResult;
use crate::settings::{self, Shortcuts};
use crate::state::AppState;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

fn unregister_all(app: &AppHandle, state: &AppState) {
    let old = {
        let mut guard = state
            .registered_globals
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *guard)
    };
    for accelerator in old {
        let _ = app.global_shortcut().unregister(accelerator.as_str());
    }
}

/// Registers both global shortcuts. On failure, restores the previously registered set and
/// returns an error without modifying persisted settings.
pub fn apply_global_shortcuts(
    app: &AppHandle,
    state: &AppState,
    shortcuts: &Shortcuts,
) -> AppResult<()> {
    let old = state
        .registered_globals
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    for accelerator in &old {
        let _ = app.global_shortcut().unregister(accelerator.as_str());
    }
    let desired = [
        shortcuts.global.toggle_window.as_str(),
        shortcuts.global.toggle_recording.as_str(),
    ];
    let mut registered: Vec<String> = Vec::new();
    for accelerator in desired {
        match app.global_shortcut().register(accelerator) {
            Ok(_) => registered.push(accelerator.to_string()),
            Err(_) => {
                for item in &registered {
                    let _ = app.global_shortcut().unregister(item.as_str());
                }
                for item in &old {
                    let _ = app.global_shortcut().register(item.as_str());
                }
                return Err(format!(
                    "无法注册全局快捷键 {accelerator}。它可能已被系统或其他应用占用，请换一个组合。"
                ));
            }
        }
    }
    *state
        .registered_globals
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = registered;
    Ok(())
}

/// Validates, rebinds global shortcuts and rebuilds the app menu with the new accelerators.
pub fn apply_shortcuts(
    app: &AppHandle,
    state: &AppState,
    shortcuts: &Shortcuts,
) -> AppResult<Shortcuts> {
    let normalized = settings::normalize_shortcuts(shortcuts)?;
    let old_settings = state.settings_snapshot();
    let old_shortcuts = old_settings.shortcuts.clone();
    let global_changed = normalized.global != old_shortcuts.global;
    if global_changed {
        apply_global_shortcuts(app, state, &normalized)?;
    }
    if let Err(err) = menu::apply_menu(app, &state.app_version, &normalized, false) {
        if global_changed {
            let _ = apply_global_shortcuts(app, state, &old_shortcuts);
        }
        return Err(format!("无法更新应用菜单快捷键：{err}"));
    }
    Ok(normalized)
}

/// Temporarily unregisters global shortcuts and removes custom menu accelerators while the
/// shortcut recorder is capturing keys, so pressing an existing shortcut doesn't trigger it.
pub fn set_shortcut_capture(app: &AppHandle, state: &AppState, active: bool) -> AppResult<()> {
    if active {
        unregister_all(app, state);
        let settings = state.settings_snapshot();
        menu::apply_menu(app, &state.app_version, &settings.shortcuts, true)
            .map_err(|e| format!("无法暂停快捷键：{e}"))?;
    } else {
        let settings = state.settings_snapshot();
        apply_global_shortcuts(app, state, &settings.shortcuts)?;
        menu::apply_menu(app, &state.app_version, &settings.shortcuts, false)
            .map_err(|e| format!("无法恢复快捷键：{e}"))?;
    }
    Ok(())
}

/// Called by the global shortcut plugin handler when a key is pressed.
pub fn handle_global_shortcut(app: &AppHandle, shortcut: &str) {
    let state = app.state::<Arc<AppState>>();
    let settings = state.settings_snapshot();
    let pressed =
        settings::normalize_accelerator(shortcut).unwrap_or_else(|_| shortcut.to_string());
    if pressed == settings.shortcuts.global.toggle_window {
        menu::toggle_main_window(app);
    } else if pressed == settings.shortcuts.global.toggle_recording {
        menu::show_main_window(app);
        let _ = app.emit("shortcut:action", "toggle_recording");
    }
}

/// Event handler wired into the global shortcut plugin.
pub fn on_shortcut_event(
    app: &AppHandle,
    shortcut: &tauri_plugin_global_shortcut::Shortcut,
    state: ShortcutState,
) {
    if state == ShortcutState::Pressed {
        handle_global_shortcut(app, &shortcut.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonicalizing_aliases_matches_for_dispatch() {
        let a = settings::normalize_accelerator("CommandOrControl+Shift+R").unwrap();
        let b = settings::normalize_accelerator("CmdOrCtrl+Shift+R").unwrap();
        assert_eq!(a, b);
    }
}
