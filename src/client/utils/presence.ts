import { isTauri, watchUserAway } from './tauri';

/**
 * Follow whether this client's user is away, which decides whether the server pushes to
 * their phone. The desktop app knows when its screen is locked or asleep. A phone or
 * tablet browser is away while Pipali is out of sight, where it can show nothing. A
 * desktop browser cannot tell, so it never calls back and the server counts it away.
 */
export function watchAway(callback: (away: boolean) => void): () => void {
    if (isTauri()) return watchUserAway(callback);
    // Phones and tablets, as IS_COARSE_POINTER; asked on each call so a test can set the window
    if (!window.matchMedia('(pointer: coarse)').matches) return () => {};

    const report = () => callback(document.visibilityState === 'hidden');
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
}
