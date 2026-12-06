//! Lock and display power changes arrive as window messages, so a hidden window on its own
//! thread receives them.

use super::{set, DISPLAY_ASLEEP, LOCKED};
use std::ptr::{null, null_mut};
use std::sync::OnceLock;
use tauri::AppHandle;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Power::{RegisterPowerSettingNotification, POWERBROADCAST_SETTING};
use windows_sys::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows_sys::Win32::System::SystemServices::GUID_SESSION_DISPLAY_STATUS;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    DEVICE_NOTIFY_WINDOW_HANDLE, MSG, PBT_POWERSETTINGCHANGE, WM_POWERBROADCAST,
    WM_WTSSESSION_CHANGE, WNDCLASSW, WTS_SESSION_LOCK, WTS_SESSION_UNLOCK,
};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// GUID_SESSION_DISPLAY_STATUS reports off, on or dimmed; only off hides the screen.
const DISPLAY_OFF: u32 = 0;

pub fn watch(app: AppHandle) {
    if APP.set(app).is_ok() {
        std::thread::spawn(|| unsafe { listen() });
    }
}

unsafe fn listen() {
    let class_name: Vec<u16> = "PipaliPresence\0".encode_utf16().collect();
    let instance = GetModuleHandleW(null());
    let class = WNDCLASSW {
        lpfnWndProc: Some(window_proc),
        hInstance: instance,
        lpszClassName: class_name.as_ptr(),
        ..std::mem::zeroed()
    };
    RegisterClassW(&class);

    // Top-level rather than message-only, which misses broadcast power messages. Never shown.
    let hwnd = CreateWindowExW(
        0,
        class_name.as_ptr(),
        null(),
        0,
        0,
        0,
        0,
        0,
        null_mut(),
        null_mut(),
        instance,
        null(),
    );
    if hwnd.is_null() || WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) == 0 {
        log::warn!("[Presence] Screen lock detection unavailable, so the user counts as away");
        return;
    }
    // The app starts at an unlocked screen; from here a lock is heard
    if let Some(app) = APP.get() {
        set(app, &LOCKED, false);
    }
    // Also reports the display's current state straight away
    if RegisterPowerSettingNotification(hwnd, &GUID_SESSION_DISPLAY_STATUS, DEVICE_NOTIFY_WINDOW_HANDLE) == 0 {
        log::warn!("[Presence] Display sleep detection unavailable");
    }

    let mut msg: MSG = std::mem::zeroed();
    while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
        DispatchMessageW(&msg);
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if let Some(app) = APP.get() {
        match (msg, wparam as u32) {
            (WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK) => set(app, &LOCKED, true),
            (WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK) => set(app, &LOCKED, false),
            // The display status is the only power setting this window registered for
            (WM_POWERBROADCAST, PBT_POWERSETTINGCHANGE) => {
                let setting = &*(lparam as *const POWERBROADCAST_SETTING);
                if setting.DataLength as usize >= size_of::<u32>() {
                    let state = std::ptr::read_unaligned(setting.Data.as_ptr() as *const u32);
                    set(app, &DISPLAY_ASLEEP, state == DISPLAY_OFF);
                }
                return 1;
            }
            _ => {}
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}
