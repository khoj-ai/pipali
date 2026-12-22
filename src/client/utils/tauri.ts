/**
 * Tauri-specific utilities for desktop app integration.
 * These utilities detect if running in Tauri and provide platform-specific functionality.
 */

import { apiFetch, getApiBaseUrl } from './api';
import { fileUrlToPath } from './formatting';
import { SETTINGS_TOKEN_HEADER } from '../../shared';

/**
 * Check if the app is running inside the Tauri desktop app.
 * In Tauri v2, uses window.__TAURI_INTERNALS__ (v1 used __TAURI__).
 */
export function isTauri(): boolean {
    return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Check if the app is running in desktop/sidecar mode.
 * This is true when the app communicates with a sidecar server (desktop app)
 * rather than being served directly by the same server (web mode).
 */
export function isDesktopMode(): boolean {
    // If apiBaseUrl is set, we're in sidecar mode (desktop app)
    return !!getApiBaseUrl();
}

/**
 * Open a URL in the system's default browser.
 * In Tauri v2, uses the opener plugin. In desktop mode without Tauri IPC, uses window.open.
 * In web mode, can either redirect or open in new tab based on options.
 *
 * @param url - The URL to open
 * @param options - Options for opening the URL
 */
export async function openInBrowser(url: string, options?: { newTab?: boolean }): Promise<void> {
    console.log('[openInBrowser] Opening URL:', url, { isTauri: isTauri(), isDesktop: isDesktopMode() });

    // Try Tauri opener plugin first (only available in Tauri webview)
    if (isTauri()) {
        try {
            const { openUrl } = await import('@tauri-apps/plugin-opener');
            console.log('[openInBrowser] Using Tauri opener plugin...');
            await openUrl(url);
            console.log('[openInBrowser] Tauri opener succeeded');
            return;
        } catch (err) {
            console.warn('[openInBrowser] Tauri opener failed, falling back to window.open:', err);
            // Fall through to window.open
        }
    }

    if (isDesktopMode() || options?.newTab) {
        // Desktop mode or explicit new tab - open in system browser
        console.log('[openInBrowser] Using window.open...');
        const newWindow = window.open(url, '_blank', 'noopener,noreferrer');
        if (!newWindow) {
            console.warn('[openInBrowser] window.open returned null (popup blocked?)');
        }
    } else {
        // Web mode - redirect in same window
        console.log('[openInBrowser] Redirecting in same window...');
        window.location.href = url;
    }
}

/**
 * Listen for sidecar-ready events from Tauri.
 * This event is emitted when the sidecar server has passed its health check
 * and is ready to accept requests.
 *
 * @param callback - Function to call when the sidecar is ready
 * @returns Cleanup function to unsubscribe from the event
 */
export async function onSidecarReady(callback: () => void): Promise<() => void> {
    if (!isTauri()) {
        // In web mode, sidecar is always ready (we're served by the same server)
        callback();
        return () => {};
    }

    let called = false;
    const callOnce = () => {
        if (called) return;
        called = true;
        callback();
    };

    // Check if sidecar is already running (handles page refresh case)
    const apiBase = getApiBaseUrl();
    if (apiBase) {
        fetch(`${apiBase}/api/health`).then((res) => {
            if (res.ok) {
                console.log('[onSidecarReady] Sidecar already running');
                callOnce();
            }
        }).catch(() => {});
    }

    try {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen('sidecar-ready', () => {
            console.log('[onSidecarReady] Sidecar ready event received');
            callOnce();
        });
        return unlisten;
    } catch (err) {
        console.warn('[onSidecarReady] Failed to setup listener:', err);
        callOnce();
        return () => {};
    }
}

/**
 * Listen for window-shown events from Tauri.
 * Used to focus the chat input when the app window is shown via shortcut or tray.
 *
 * @param callback - Function to call when the window is shown
 * @returns Cleanup function to unsubscribe from the event
 */
export async function onWindowShown(callback: () => void): Promise<() => void> {
    if (!isTauri()) {
        return () => {};
    }

    try {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen('window-shown', () => {
            console.log('[onWindowShown] Window shown event received');
            callback();
        });
        return unlisten;
    } catch (err) {
        console.warn('[onWindowShown] Failed to setup listener:', err);
        return () => {};
    }
}

/**
 * Follow whether the user has stepped away from this computer: its screen locked or its
 * display asleep. Calls back with the current state, then on each change. Outside the
 * desktop app it never calls back.
 */
export function watchUserAway(callback: (away: boolean) => void): () => void {
    if (!isTauri()) return () => {};

    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
        try {
            const { listen } = await import('@tauri-apps/api/event');
            const { invoke } = await import('@tauri-apps/api/core');
            const stop = await listen<boolean>('user-away-changed', (event) => callback(event.payload));
            if (disposed) return stop();
            unlisten = stop;
            callback(await invoke<boolean>('is_user_away'));
        } catch (err) {
            console.warn('[tauri] Failed to watch for the user stepping away:', err);
        }
    })();

    return () => {
        disposed = true;
        unlisten?.();
    };
}

/**
 * Open a file with the system's default application.
 * In Tauri v2, uses the opener plugin's openPath function.
 * Only works in the desktop app - no-op in web mode.
 * Opens only what the server says the agent may read without asking, at the real path it
 * resolved, since the opener's own scope admits any path.
 *
 * @param filePath - The file path to open (can be file:// URL or absolute path)
 * @returns true if the file was opened successfully, false otherwise
 */
export async function openFile(filePath: string): Promise<boolean> {
    const requested = fileUrlToPath(filePath);

    console.log('[openFile] Opening file:', requested, { isTauri: isTauri(), isDesktop: isDesktopMode() });

    if (!isTauri()) {
        console.warn('[openFile] Not in Tauri environment, cannot open file');
        return false;
    }

    let path: string;
    try {
        const res = await apiFetch(`/api/files/openable?path=${encodeURIComponent(requested)}`);
        if (!res.ok) {
            console.warn('[openFile] Refused:', requested, res.status);
            return false;
        }
        ({ path } = await res.json() as { path: string });
    } catch (err) {
        console.error('[openFile] Could not check path:', err);
        return false;
    }

    try {
        const { openPath } = await import('@tauri-apps/plugin-opener');
        console.log('[openFile] Using Tauri opener plugin openPath...');
        await openPath(path);
        console.log('[openFile] File opened successfully');
        return true;
    } catch (err) {
        console.error('[openFile] openPath failed:', err);
    }

    // Fallback: reveal the file in its folder (better than doing nothing)
    try {
        const { revealItemInDir } = await import('@tauri-apps/plugin-opener');
        console.log('[openFile] Falling back to revealItemInDir...');
        await revealItemInDir(path);
        console.log('[openFile] revealItemInDir succeeded');
        return true;
    } catch (err) {
        console.error('[openFile] revealItemInDir fallback failed:', err);
        return false;
    }
}

/**
 * Listen for deep link events from Tauri.
 * Deep links are custom URL schemes (e.g., pipali://chat/conversationId) that
 * can be used to navigate the app to specific locations.
 *
 * @param callback - Function to call when a deep link is received, with the URL string
 * @returns Cleanup function to unsubscribe from the event
 */
export async function listenForDeepLinks(callback: (url: string) => void): Promise<() => void> {
    if (!isTauri()) {
        return () => {};
    }

    try {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen<string>('deep-link', (event) => {
            callback(event.payload);
        });
        return unlisten;
    } catch (err) {
        console.warn('[tauri] Failed to setup deep link listener:', err);
        return () => {};
    }
}

// ============================================================================
// File Drag & Drop
// ============================================================================

export interface AttachedFileInfo {
    filePath: string;
    fileName: string;
    sizeBytes: number;
}

/** Listen for native file-drag-enter events from Tauri. */
export async function onFileDragEnter(callback: (data: { count: number }) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    try {
        const { listen } = await import('@tauri-apps/api/event');
        return await listen<{ count: number }>('file-drag-enter', (event) => {
            callback(event.payload);
        });
    } catch {
        return () => {};
    }
}

/** Listen for native file-drag-leave events from Tauri. */
export async function onFileDragLeave(callback: () => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    try {
        const { listen } = await import('@tauri-apps/api/event');
        return await listen('file-drag-leave', () => callback());
    } catch {
        return () => {};
    }
}

/** Listen for native file-dropped events from Tauri. */
export async function onFileDropped(callback: (data: { paths: string[] }) => void): Promise<() => void> {
    if (!isTauri()) return () => {};
    try {
        const { listen } = await import('@tauri-apps/api/event');
        return await listen<{ paths: string[] }>('file-dropped', (event) => {
            callback(event.payload);
        });
    } catch {
        return () => {};
    }
}

/** Open a native file picker dialog and return selected file paths. */
export async function pickFiles(): Promise<string[]> {
    if (!isTauri()) return [];
    try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({ multiple: true });
        if (!selected) return [];
        const paths = Array.isArray(selected) ? selected : [selected];
        return paths;
    } catch (err) {
        console.error('[pickFiles] Failed:', err);
        return [];
    }
}

/** Open a native path picker dialog. Picks folders by default, or files if directory=false. */
export async function pickPath(options?: { directory?: boolean }): Promise<string | null> {
    if (!isTauri()) return null;
    try {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const selected = await open({ directory: options?.directory ?? true });
        if (!selected) return null;
        return Array.isArray(selected) ? selected[0] : selected;
    } catch (err) {
        console.error('[pickPath] Failed:', err);
        return null;
    }
}

/** Get metadata for dropped files via Tauri command. */
export async function getDroppedFileMetadata(paths: string[]): Promise<AttachedFileInfo[]> {
    if (!isTauri()) return [];
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        return await invoke<AttachedFileInfo[]>('get_dropped_file_metadata', { paths });
    } catch (err) {
        console.error('[getDroppedFileMetadata] Failed:', err);
        return [];
    }
}

/**
 * Headers that let a request change sandbox settings. Only the desktop app holds the
 * settings token the server asks for; a browser gets none.
 */
export async function getSandboxSettingsHeaders(): Promise<Record<string, string>> {
    if (!isTauri()) return {};
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const token = await invoke<string | null>('get_settings_token');
        return token ? { [SETTINGS_TOKEN_HEADER]: token } : {};
    } catch (err) {
        console.warn('[getSandboxSettingsHeaders] Failed:', err);
        return {};
    }
}

/**
 * Return a stable hash of the OS machine identifier.
 * Sent to the platform on signup as an anti-abuse signal.
 * Returns null outside Tauri or when the machine ID cannot be read.
 */
export async function getDeviceFingerprint(): Promise<string | null> {
    if (!isTauri()) return null;
    try {
        const { invoke } = await import('@tauri-apps/api/core');
        const fingerprint = await invoke<string | null>('get_device_fingerprint');
        return fingerprint ?? null;
    } catch (err) {
        console.warn('[getDeviceFingerprint] Failed:', err);
        return null;
    }
}
