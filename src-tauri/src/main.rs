//! Kyma for Windows: the window and its lifetime. The work is in `kyma-core`; the commands
//! the window may call are in `commands.rs`. See docs/PLAN-WINDOWS.md.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use kyma_core::{pty::PtyManager, watch::Watcher};
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Emitter, Manager, RunEvent, WebviewWindowBuilder, Wry};

/// The dialog plugin puts its own `alert` and `confirm` in the page. Its `confirm` returns a
/// promise, which is always truthy, so every "are you sure?" (deploy, discard, push elsewhere)
/// would count as yes. This keeps the browser's own two; it must be registered before the
/// dialog plugin, because plugin scripts run in that order.
fn keep_native_confirm() -> TauriPlugin<Wry> {
    PluginBuilder::new("native-confirm")
        .js_init_script(
            "for (const name of ['alert', 'confirm']) {
               const native = window[name].bind(window);
               Object.defineProperty(window, name, { get: () => native, set() {} });
             }",
        )
        .build()
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(keep_native_confirm())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(commands::handler())
        .setup(|app| {
            // The window may be gone when a background thread still has something to say.
            let (data, exit, changed) = (app.handle().clone(), app.handle().clone(), app.handle().clone());
            app.manage(PtyManager::new(
                move |id, text| drop(data.emit("pty:data", (id, text))),
                move |id| drop(exit.emit("pty:exit", (id,))),
            ));
            app.manage(Watcher::new(move || drop(changed.emit("git:changed", ()))));

            // Size, title and colours are in tauri.conf.json ("create": false there, because
            // these two settings exist only in code).
            let config = app.config().app.windows[0].clone();
            WebviewWindowBuilder::from_config(app, &config)?
                .enable_clipboard_access() // paste in the terminal without a permission prompt
                .browser_accelerator_keys(false) // no F5 / Ctrl+R (reload would lose the terminals), Ctrl+P (print) and so on
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Kyma could not start");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            if let Some(watcher) = app.try_state::<Watcher>() {
                watcher.stop();
            }
            if let Some(ptys) = app.try_state::<PtyManager>() {
                ptys.kill_all();
            }
        }
    });
}
