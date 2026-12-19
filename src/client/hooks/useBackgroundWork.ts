import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../utils/api';

export interface BackgroundCommand {
    pid: number;
    command: string;
    justification?: string;
    logPath: string;
    startedAt: string;
}

export interface BackgroundTask {
    conversationId: string;
    title: string | null;
    startedAt: string;
}

interface BackgroundWork {
    commands: BackgroundCommand[];
    tasks: BackgroundTask[];
}

const NONE: BackgroundWork = { commands: [], tasks: [] };

/** Work that ends on its own is noticed within this long. */
const POLL_MS = 3_000;

/**
 * The shell commands and delegated chats a conversation has running, kept current while
 * the conversation is open. Idle and with nothing running it asks only when a run ends,
 * since only a run starts new work.
 */
export function useBackgroundWork(conversationId: string | undefined, isProcessing: boolean) {
    const [loaded, setLoaded] = useState<BackgroundWork & { conversationId?: string }>(NONE);
    const work = loaded.conversationId === conversationId ? loaded : NONE;
    const isActive = work.commands.length + work.tasks.length > 0;

    useEffect(() => {
        if (!conversationId) return;
        let cancelled = false;

        const refresh = async () => {
            try {
                const res = await apiFetch(`/api/conversations/${conversationId}/background`);
                if (!res.ok || cancelled) return;
                setLoaded({ ...await res.json() as BackgroundWork, conversationId });
            } catch {
                // The next poll, or the next run ending, tries again.
            }
        };

        void refresh();
        if (!isProcessing && !isActive) return () => { cancelled = true; };

        const timer = setInterval(refresh, POLL_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [conversationId, isProcessing, isActive]);

    // Gone from the list at once, rather than at the next poll
    const stopCommand = useCallback(async (pid: number) => {
        const res = await apiFetch(`/api/conversations/${conversationId}/background/commands/${pid}/stop`, { method: 'POST' });
        if (res.ok) setLoaded(prev => ({ ...prev, commands: prev.commands.filter(command => command.pid !== pid) }));
    }, [conversationId]);

    const stopTask = useCallback(async (taskId: string) => {
        const res = await apiFetch(`/api/conversations/${conversationId}/background/tasks/${taskId}/stop`, { method: 'POST' });
        if (res.ok) setLoaded(prev => ({ ...prev, tasks: prev.tasks.filter(task => task.conversationId !== taskId) }));
    }, [conversationId]);

    return { ...work, stopCommand, stopTask };
}
