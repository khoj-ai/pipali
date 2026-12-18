//! Whether the user has stepped away from this computer: its screen locked or its display
//! asleep.
//!
//! Pipali's own notifications reach someone at an unlocked, awake screen, so the server
//! pushes to their phone only while they are away. The webview relays each change to it.
//! Until lock detection is running the user counts as away, so a platform that cannot tell
//! never holds phone pushes back. Linux shows no native notifications yet, so it never runs
//! it.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;

#[cfg(target_os = "macos")]
#[path = "presence/macos.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "presence/windows.rs"]
mod platform;

/// Until lock detection reports the screen unlocked.
static LOCKED: AtomicBool = AtomicBool::new(true);
static DISPLAY_ASLEEP: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn is_user_away() -> bool {
    LOCKED.load(Ordering::SeqCst) || DISPLAY_ASLEEP.load(Ordering::SeqCst)
}

/// Start following the screen where it can be followed. Emits `user-away-changed` whenever
/// the user leaves or returns.
pub fn watch(app: AppHandle) {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    platform::watch(app);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let _ = app;
}

/// Record a change to the lock or the display, telling the webview if it moved the user.
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn set(app: &AppHandle, flag: &AtomicBool, on: bool) {
    let was_away = is_user_away();
    flag.store(on, Ordering::SeqCst);
    let away = is_user_away();
    if away != was_away {
        log::info!("[Presence] User {}", if away { "away" } else { "back" });
        let _ = tauri::Emitter::emit(app, "user-away-changed", away);
    }
}
