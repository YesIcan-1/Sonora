use crate::models::AppResult;
use crate::settings::Shortcuts;
use tauri::image::Image;
use tauri::menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Runtime};

fn accelerator(value: &str, suppress: bool) -> Option<&str> {
    if suppress {
        None
    } else {
        Some(value)
    }
}

pub fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    version: &str,
    shortcuts: &Shortcuts,
    suppress_accelerators: bool,
) -> tauri::Result<Menu<R>> {
    let app_menu = {
        let about = PredefinedMenuItem::about(
            app,
            Some("关于声笺"),
            Some(AboutMetadata {
                name: Some("声笺 Sonora".into()),
                version: Some(version.to_string()),
                short_version: Some(version.to_string()),
                copyright: Some("© 2026 Sonora".into()),
                credits: Some("把声音写成纸面。\n本地 Whisper 转写 · 多平台 Agent 纪要".into()),
                ..Default::default()
            }),
        )?;
        let settings = MenuItem::with_id(
            app,
            "action:open_settings",
            "设置…",
            true,
            Some("CmdOrCtrl+,"),
        )?;
        let services = PredefinedMenuItem::services(app, Some("服务"))?;
        let hide = PredefinedMenuItem::hide(app, Some("隐藏声笺"))?;
        let hide_others = PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?;
        let show_all = PredefinedMenuItem::show_all(app, Some("显示全部"))?;
        let quit = PredefinedMenuItem::quit(app, Some("退出声笺"))?;
        let sep = || PredefinedMenuItem::separator(app);
        Submenu::with_items(
            app,
            "声笺",
            true,
            &[
                &about,
                &sep()?,
                &settings,
                &sep()?,
                &services,
                &sep()?,
                &hide,
                &hide_others,
                &show_all,
                &sep()?,
                &quit,
            ],
        )?
    };

    let file_menu = {
        let new_recording = MenuItem::with_id(
            app,
            "action:new_recording",
            "新建录音",
            true,
            accelerator(&shortcuts.app.new_recording, suppress_accelerators),
        )?;
        let import = MenuItem::with_id(
            app,
            "action:import_audio",
            "导入音频…",
            true,
            accelerator(&shortcuts.app.import_audio, suppress_accelerators),
        )?;
        let generate = MenuItem::with_id(
            app,
            "action:generate_minutes",
            "生成纪要",
            true,
            accelerator(&shortcuts.app.generate_minutes, suppress_accelerators),
        )?;
        let export = MenuItem::with_id(
            app,
            "action:export_html",
            "导出网页…",
            true,
            accelerator(&shortcuts.app.export_html, suppress_accelerators),
        )?;
        let close = PredefinedMenuItem::close_window(app, Some("关闭窗口"))?;
        Submenu::with_items(
            app,
            "文件",
            true,
            &[
                &new_recording,
                &import,
                &PredefinedMenuItem::separator(app)?,
                &generate,
                &export,
                &PredefinedMenuItem::separator(app)?,
                &close,
            ],
        )?
    };

    let edit_menu = {
        let copy_summary = MenuItem::with_id(
            app,
            "action:copy_summary",
            "复制纪要",
            true,
            accelerator(&shortcuts.app.copy_summary, suppress_accelerators),
        )?;
        let search = MenuItem::with_id(
            app,
            "action:search",
            "搜索纪要",
            true,
            accelerator(&shortcuts.app.search, suppress_accelerators),
        )?;
        Submenu::with_items(
            app,
            "编辑",
            true,
            &[
                &PredefinedMenuItem::undo(app, Some("撤销"))?,
                &PredefinedMenuItem::redo(app, Some("重做"))?,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::cut(app, Some("剪切"))?,
                &PredefinedMenuItem::copy(app, Some("拷贝"))?,
                &PredefinedMenuItem::paste(app, Some("粘贴"))?,
                &PredefinedMenuItem::select_all(app, Some("全选"))?,
                &PredefinedMenuItem::separator(app)?,
                &copy_summary,
                &search,
            ],
        )?
    };

    let view_menu = {
        let summary = MenuItem::with_id(
            app,
            "action:show_summary",
            "显示纪要",
            true,
            accelerator(&shortcuts.app.show_summary, suppress_accelerators),
        )?;
        let transcript = MenuItem::with_id(
            app,
            "action:show_transcript",
            "显示转写",
            true,
            accelerator(&shortcuts.app.show_transcript, suppress_accelerators),
        )?;
        let fullscreen = PredefinedMenuItem::fullscreen(app, Some("进入全屏幕"))?;
        Submenu::with_items(
            app,
            "显示",
            true,
            &[
                &summary,
                &transcript,
                &PredefinedMenuItem::separator(app)?,
                &fullscreen,
            ],
        )?
    };

    let window_menu = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::maximize(app, Some("缩放"))?,
            &PredefinedMenuItem::separator(app)?,
            &close_window_item(app)?,
        ],
    )?;

    let help_menu = {
        let shortcuts = MenuItem::with_id(
            app,
            "action:open_shortcuts",
            "快捷键设置…",
            true,
            None::<&str>,
        )?;
        Submenu::with_items(app, "帮助", true, &[&shortcuts])?
    };

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ],
    )
}

fn close_window_item<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PredefinedMenuItem<R>> {
    PredefinedMenuItem::close_window(app, Some("关闭窗口"))
}

pub fn apply_menu<R: Runtime>(
    app: &AppHandle<R>,
    version: &str,
    shortcuts: &Shortcuts,
    suppress_accelerators: bool,
) -> tauri::Result<()> {
    let menu = build_menu(app, version, shortcuts, suppress_accelerators)?;
    app.set_menu(menu)?;
    Ok(())
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = app.show();
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = window.hide();
        } else {
            show_main_window(app);
        }
    }
}

pub fn handle_menu_event(app: &AppHandle, id: &str) {
    match id {
        "tray:show" => show_main_window(app),
        "tray:toggle_recording" => {
            show_main_window(app);
            let _ = app.emit("shortcut:action", "toggle_recording");
        }
        "tray:settings" | "action:open_settings" => {
            show_main_window(app);
            let _ = app.emit("menu:action", "open_settings");
        }
        "action:open_shortcuts" => {
            show_main_window(app);
            let _ = app.emit("menu:action", "open_shortcuts");
        }
        "tray:quit" => app.exit(0),
        other => {
            if let Some(action) = other.strip_prefix("action:") {
                let _ = app.emit("menu:action", action);
            }
        }
    }
}

/// Applies the user's top status bar (tray icon) and Dock visibility preferences.
pub fn apply_visibility(app: &AppHandle, show_menu_bar_icon: bool, show_dock_icon: bool) {
    if let Some(tray) = app.tray_by_id("sonora-tray") {
        if let Err(err) = tray.set_visible(show_menu_bar_icon) {
            eprintln!("[sonora] failed to update tray visibility: {err}");
        }
    }
    #[cfg(target_os = "macos")]
    {
        let policy = if show_dock_icon {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(err) = app.set_activation_policy(policy) {
            eprintln!("[sonora] failed to update dock visibility: {err}");
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = show_dock_icon;
    }
}

pub fn create_tray(app: &AppHandle) -> AppResult<()> {
    let show = MenuItem::with_id(app, "tray:show", "显示声笺", true, None::<&str>)
        .map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let toggle = MenuItem::with_id(
        app,
        "tray:toggle_recording",
        "开始 / 完成录音",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let settings = MenuItem::with_id(app, "tray:settings", "设置…", true, None::<&str>)
        .map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let quit = MenuItem::with_id(app, "tray:quit", "退出声笺", true, None::<&str>)
        .map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let sep = PredefinedMenuItem::separator(app).map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let menu = Menu::with_items(app, &[&show, &toggle, &sep, &settings, &sep, &quit])
        .map_err(|e| format!("创建托盘菜单失败：{e}"))?;
    let icon_bytes = include_bytes!("../icons/trayTemplate.png");
    let icon = Image::from_bytes(icon_bytes).map_err(|e| format!("加载托盘图标失败：{e}"))?;
    TrayIconBuilder::with_id("sonora-tray")
        .icon_templated(icon)
        .tooltip("声笺 Sonora")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|e| format!("创建托盘图标失败：{e}"))?;
    Ok(())
}
