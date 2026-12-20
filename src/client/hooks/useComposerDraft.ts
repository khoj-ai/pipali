// The composer's text, kept outside React state. Only what shows the draft subscribes,
// so a keystroke redraws those components alone rather than App and the whole
// conversation below it. The draft is saved as it changes, so an unsent message
// survives a reload, or a phone discarding the page in the background.

import { useSyncExternalStore } from 'react';

const DRAFT_STORAGE_KEY = 'pipali-composer-draft';

export interface ComposerDraft {
    get: () => string;
    set: (text: string) => void;
    subscribe: (listener: () => void) => () => void;
}

function loadDraft(): string {
    try {
        return localStorage.getItem(DRAFT_STORAGE_KEY) ?? '';
    } catch {
        return '';
    }
}

function saveDraft(text: string): void {
    try {
        if (text) localStorage.setItem(DRAFT_STORAGE_KEY, text);
        else localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {
        // Storage can be full or blocked; the draft still lives in memory.
    }
}

export function createComposerDraft(): ComposerDraft {
    let text = loadDraft();
    const listeners = new Set<() => void>();

    return {
        get: () => text,
        set: (next) => {
            if (next === text) return;
            text = next;
            saveDraft(text);
            for (const listener of listeners) listener();
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

export function useDraftText(draft: ComposerDraft): string {
    return useSyncExternalStore(draft.subscribe, draft.get);
}

/** Changes only as the draft empties or fills, not on every keystroke. */
export function useHasDraft(draft: ComposerDraft): boolean {
    return useSyncExternalStore(draft.subscribe, () => draft.get().trim().length > 0);
}
