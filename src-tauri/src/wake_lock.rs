use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

const SETTINGS_FILE: &str = "settings.json";

/// Keeps the computer awake while there is any reason to
#[derive(Default)]
pub struct WakeLockState {
    held: Mutex<Held>,
    data_dir: Mutex<Option<PathBuf>>,
}

#[derive(Default)]
struct Held {
    user_enabled: bool,
    run_active: bool,
    guard: Option<keepawake::KeepAwake>,
}

fn load_keep_awake(data_dir: &Path) -> bool {
    let path = data_dir.join(SETTINGS_FILE);
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .and_then(|v| v.get("keep_awake")?.as_bool())
        .unwrap_or(false)
}

fn save_keep_awake(data_dir: &Path, enabled: bool) {
    let path = data_dir.join(SETTINGS_FILE);
    // Read existing settings to preserve other fields
    let mut settings = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    settings["keep_awake"] = serde_json::json!(enabled);
    if let Err(e) = std::fs::write(&path, serde_json::to_string_pretty(&settings).unwrap()) {
        log::warn!("[WakeLock] Failed to save preference: {}", e);
    }
}

impl WakeLockState {
    /// Initialize with a data directory. Restores saved preference and acquires wake lock if needed.
    pub fn init(&self, data_dir: &Path) {
        *self.data_dir.lock().unwrap() = Some(data_dir.to_path_buf());
        if load_keep_awake(data_dir) {
            self.update(|held| held.user_enabled = true);
            log::info!("[WakeLock] Restored keep-awake preference from previous session");
        }
    }

    /// Whether the user has manually enabled keep-awake.
    pub fn is_user_enabled(&self) -> bool {
        self.held.lock().unwrap().user_enabled
    }

    pub fn release_all(&self) {
        *self.held.lock().unwrap() = Held::default();
    }

    /// Toggle user-requested wake lock. Returns the new checked state.
    pub fn user_toggle(&self) -> bool {
        let new_state = self.update(|held| {
            held.user_enabled = !held.user_enabled;
            held.user_enabled
        });
        if let Some(dir) = self.data_dir.lock().unwrap().as_ref() {
            save_keep_awake(dir, new_state);
        }
        new_state
    }

    /// Changes the reasons to stay awake, then acquires or releases the lock to match.
    fn update<T>(&self, change: impl FnOnce(&mut Held) -> T) -> T {
        let mut held = self.held.lock().unwrap();
        let result = change(&mut held);
        let needed = held.user_enabled || held.run_active;
        if needed && held.guard.is_none() {
            match keepawake::Builder::default()
                .display(false)
                .idle(true)
                .create()
            {
                Ok(guard) => {
                    held.guard = Some(guard);
                    log::info!("[WakeLock] Acquired (preventing idle sleep)");
                }
                Err(e) => log::error!("[WakeLock] Failed to acquire: {}", e),
            }
        } else if !needed && held.guard.take().is_some() {
            log::info!("[WakeLock] Released (idle sleep re-enabled)");
        }
        result
    }
}

/// The page calls this with whether a run is going. It doesn't count holds, because a page
/// that reloads can't release the hold it took.
#[tauri::command]
pub fn set_run_active(state: State<'_, WakeLockState>, active: bool) {
    state.update(|held| held.run_active = active);
}
