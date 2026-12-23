import type { Page } from '@playwright/test';

/**
 * Stands in for the desktop app, which keeps running when the page reloads. isKeptAwake says
 * whether it is keeping the computer awake for a run. It never sends the page events.
 */
export async function runInDesktopApp(page: Page): Promise<{ isKeptAwake: () => boolean }> {
    let isAwake = false;
    await page.exposeFunction('__setRunActive', (active: boolean) => { isAwake = active; });
    // If this is set as the page loads, the page waits for the desktop app to mount it. So set
    // it just after.
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        const app = window as unknown as {
            __setRunActive: (active: boolean) => Promise<void>;
            __TAURI_INTERNALS__: unknown;
        };
        app.__TAURI_INTERNALS__ = {
            invoke: async (command: string, args: { active: boolean }) => {
                if (command === 'set_run_active') return app.__setRunActive(args.active);
                if (command === 'get_settings_token') return localStorage.getItem('pipali-approval-token');
            },
        };
    }));
    return { isKeptAwake: () => isAwake };
}
