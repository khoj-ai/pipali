//! The login window announces lock and unlock to every app; AppKit announces display sleep.

use super::{set, DISPLAY_ASLEEP, LOCKED};
use objc2::rc::Retained;
use objc2::{define_class, msg_send, sel, MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceScreensDidSleepNotification, NSWorkspaceScreensDidWakeNotification,
};
use objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSNotificationSuspensionBehavior, NSObject,
    NSObjectProtocol, NSString,
};
use std::sync::atomic::AtomicBool;
use std::sync::OnceLock;
use tauri::AppHandle;

static APP: OnceLock<AppHandle> = OnceLock::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PipaliPresenceObserver"]
    struct Observer;

    unsafe impl NSObjectProtocol for Observer {}

    impl Observer {
        #[unsafe(method(screenLocked:))]
        fn screen_locked(&self, _notification: &NSNotification) {
            record(&LOCKED, true);
        }

        #[unsafe(method(screenUnlocked:))]
        fn screen_unlocked(&self, _notification: &NSNotification) {
            record(&LOCKED, false);
        }

        #[unsafe(method(screensSlept:))]
        fn screens_slept(&self, _notification: &NSNotification) {
            record(&DISPLAY_ASLEEP, true);
        }

        #[unsafe(method(screensWoke:))]
        fn screens_woke(&self, _notification: &NSNotification) {
            record(&DISPLAY_ASLEEP, false);
        }
    }
);

fn record(flag: &AtomicBool, on: bool) {
    if let Some(app) = APP.get() {
        set(app, flag, on);
    }
}

pub fn watch(app: AppHandle) {
    let Some(mtm) = MainThreadMarker::new() else {
        log::warn!("[Presence] Screen lock detection needs the main thread, so the user counts as away");
        return;
    };
    if APP.set(app).is_err() {
        return;
    }
    let observer: Retained<Observer> = unsafe { msg_send![mtm.alloc::<Observer>(), init] };

    // AppKit holds distributed notifications back while the app is inactive, as it is
    // whenever the user locks the screen from another app, unless asked to deliver them
    // immediately. Undocumented, but posted on every lock and unlock since Mac OS X.
    let distributed = NSDistributedNotificationCenter::defaultCenter();
    for (name, selector) in [
        ("com.apple.screenIsLocked", sel!(screenLocked:)),
        ("com.apple.screenIsUnlocked", sel!(screenUnlocked:)),
    ] {
        unsafe {
            distributed.addObserver_selector_name_object_suspensionBehavior(
                &observer,
                selector,
                Some(&NSString::from_str(name)),
                None,
                NSNotificationSuspensionBehavior::DeliverImmediately,
            )
        };
    }

    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    unsafe {
        workspace.addObserver_selector_name_object(
            &observer,
            sel!(screensSlept:),
            Some(NSWorkspaceScreensDidSleepNotification),
            None,
        );
        workspace.addObserver_selector_name_object(
            &observer,
            sel!(screensWoke:),
            Some(NSWorkspaceScreensDidWakeNotification),
            None,
        );
    }

    // Notification centers do not retain their observers, and this one serves the app's lifetime
    std::mem::forget(observer);

    // The app starts at an unlocked screen; from here a lock is heard
    record(&LOCKED, false);
}
