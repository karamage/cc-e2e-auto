//! macOS ネイティブデスクトップウィンドウ（`tao` + `wry` WKWebView）とメニューバー（`muda`）。

use crate::state::{StudioState, WsEvent};
use anyhow::Result;
use e2e_core::i18n::{Lang, current_lang, pick, tr};
use muda::accelerator::Accelerator;
use muda::{AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use std::sync::{Arc, Mutex};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use tokio::runtime::Handle;
use wry::WebViewBuilder;

const APP_NAME: &str = "CC E2E Studio";
const ID_OPEN: &str = "file.open";
const ID_RELOAD: &str = "view.reload";
const ID_DEVTOOLS: &str = "view.devtools";

enum UserEvent {
    Menu(MenuEvent),
    RebuildMenu(Lang),
}

fn build_menu(lang: Lang) -> Result<(Menu, Submenu)> {
    let menu = Menu::new();
    let about_label = match lang {
        Lang::Ja => format!("{APP_NAME} について"),
        Lang::En => format!("About {APP_NAME}"),
    };
    let app_menu = Submenu::with_items(
        APP_NAME,
        true,
        &[
            &PredefinedMenuItem::about(
                Some(&about_label),
                Some(AboutMetadata { name: Some(APP_NAME.into()), version: Some(env!("CARGO_PKG_VERSION").into()), ..Default::default() }),
            ),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::hide(None),
            &PredefinedMenuItem::hide_others(None),
            &PredefinedMenuItem::show_all(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::quit(None),
        ],
    )?;
    let file_menu = Submenu::with_items(
        pick(lang, "ファイル", "File"),
        true,
        &[
            &MenuItem::with_id(ID_OPEN, pick(lang, "リポジトリを登録…", "Add Repository…"), true, Some("CmdOrCtrl+O".parse::<Accelerator>()?)),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::close_window(None),
        ],
    )?;
    // Edit メニューが無いと WKWebView 内で ⌘C / ⌘V / ⌘Z が効かない
    let edit_menu = Submenu::with_items(
        pick(lang, "編集", "Edit"),
        true,
        &[
            &PredefinedMenuItem::undo(None),
            &PredefinedMenuItem::redo(None),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::cut(None),
            &PredefinedMenuItem::copy(None),
            &PredefinedMenuItem::paste(None),
            &PredefinedMenuItem::select_all(None),
        ],
    )?;
    let view_menu = Submenu::with_items(
        pick(lang, "表示", "View"),
        true,
        &[
            &MenuItem::with_id(ID_RELOAD, pick(lang, "再読み込み", "Reload"), true, Some("CmdOrCtrl+R".parse::<Accelerator>()?)),
            &MenuItem::with_id(ID_DEVTOOLS, pick(lang, "開発者ツール", "Developer Tools"), cfg!(debug_assertions), Some("CmdOrCtrl+Alt+I".parse::<Accelerator>()?)),
            &PredefinedMenuItem::separator(),
            &PredefinedMenuItem::fullscreen(None),
        ],
    )?;
    let window_menu = Submenu::with_items(pick(lang, "ウインドウ", "Window"), true, &[&PredefinedMenuItem::minimize(None)])?;
    menu.append_items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu])?;
    Ok((menu, window_menu))
}

fn install_menu(lang: Lang) -> Option<(Menu, Submenu)> {
    let Ok((menu, window_menu)) = build_menu(lang) else { return None };
    #[cfg(target_os = "macos")]
    {
        menu.init_for_nsapp();
        window_menu.set_as_windows_menu_for_nsapp();
    }
    Some((menu, window_menu))
}

pub fn launch(url: &str, rt: Handle, state: Arc<StudioState>) -> Result<()> {
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(APP_NAME)
        .with_inner_size(LogicalSize::new(1520.0, 960.0))
        .with_min_inner_size(LogicalSize::new(1100.0, 700.0))
        .build(&event_loop)?;
    let webview = WebViewBuilder::new()
        .with_url(url)
        .with_initialization_script("window.__CCE2E_DESKTOP__ = true;")
        .with_devtools(cfg!(debug_assertions))
        .build(&window)?;

    let mut _menu_guard = install_menu(current_lang());

    let proxy = Mutex::new(event_loop.create_proxy());
    let pref_proxy = event_loop.create_proxy();
    {
        let mut rx = state.ws_tx.subscribe();
        rt.spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(WsEvent::PreferencesChanged { lang, .. }) => {
                        let _ = pref_proxy.send_event(UserEvent::RebuildMenu(lang));
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                    _ => {}
                }
            }
        });
    }
    MenuEvent::set_event_handler(Some(move |e: MenuEvent| {
        if let Ok(p) = proxy.lock() {
            let _ = p.send_event(UserEvent::Menu(e));
        }
    }));

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                // 起動したテスト対象アプリを残さない
                rt.block_on(state.stop_all_servers());
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::RebuildMenu(lang)) => {
                _menu_guard = install_menu(lang);
            }
            Event::UserEvent(UserEvent::Menu(e)) => match e.id().as_ref() {
                ID_OPEN => {
                    let title = tr("E2E テストを作るリポジトリを選択", "Select a repository for E2E tests");
                    if let Some(p) = rfd::FileDialog::new().set_title(title).pick_folder() {
                        let st = state.clone();
                        rt.spawn(async move {
                            if st.activate(&p).await.is_ok() {
                                let active = st.active.read().await.clone();
                                if let Some(a) = active
                                    && !a.join(e2e_core::workspace::PROFILE_REL).exists() {
                                        crate::jobs::spawn_analyze(st.clone(), a, None).await;
                                    }
                            }
                        });
                    }
                }
                ID_RELOAD => {
                    let _ = webview.reload();
                }
                // 開発者ツールは wry の debug ビルドでのみ使える
                #[cfg(debug_assertions)]
                ID_DEVTOOLS => webview.open_devtools(),
                _ => {}
            },
            _ => {}
        }
    });
}
