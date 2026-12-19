// What a conversation still has running after its turn ended: shell commands and delegated chats

import { useEffect, useRef, useState } from 'react';
import { Activity, ArrowUpRight, FileText, MessagesSquare, Square, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useBackgroundWork, type BackgroundCommand } from '../../hooks/useBackgroundWork';
import { useConversationNavigation } from '../../hooks/useConversationNavigation';
import { useFileViewer } from '../../hooks/useFileViewer';
import { formatRunDuration } from '../../utils/formatting';

interface BackgroundWorkProps {
    conversationId?: string;
    isProcessing: boolean;
}

export function BackgroundWork({ conversationId, isProcessing }: BackgroundWorkProps) {
    const { t } = useTranslation();
    const { commands, tasks, stopCommand, stopTask } = useBackgroundWork(conversationId, isProcessing);
    const openInViewer = useFileViewer();
    const openConversation = useConversationNavigation();
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const count = commands.length + tasks.length;
    const none = count === 0;

    // Closed whenever the chip goes away or the conversation changes, so it never reopens on its own
    useEffect(() => setOpen(false), [conversationId, none]);

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => {
            if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    if (count === 0) return null;

    const now = Date.now();
    const age = (startedAt: string) => formatRunDuration(now - Date.parse(startedAt));
    const stopLabel = t('inputArea.background.stop');

    return (
        <div className="background-work" ref={ref}>
            <button
                type="button"
                className="background-work-btn"
                onClick={() => setOpen(v => !v)}
                title={t('inputArea.background.running', { count })}
                aria-label={t('inputArea.background.running', { count })}
                aria-expanded={open}
            >
                <Activity size={12} />
                <span>{count}</span>
            </button>

            {open && (
                <div className="background-work-menu">
                    {commands.map(command => (
                        <CommandRow
                            key={command.pid}
                            command={command}
                            age={age(command.startedAt)}
                            onViewLog={openInViewer && (() => { openInViewer(command.logPath); setOpen(false); })}
                            onStop={() => void stopCommand(command.pid)}
                        />
                    ))}
                    {tasks.map(task => (
                        <div key={task.conversationId} className="background-work-row">
                            <MessagesSquare size={14} />
                            <span className="background-work-label">{task.title || t('tasks.untitled')}</span>
                            <span className="background-work-age">{age(task.startedAt)}</span>
                            {openConversation && (
                                <button
                                    type="button"
                                    className="toolbar-button"
                                    onClick={() => { openConversation(task.conversationId); setOpen(false); }}
                                    title={t('inputArea.background.openChat')}
                                    aria-label={t('inputArea.background.openChat')}
                                >
                                    <ArrowUpRight size={14} />
                                </button>
                            )}
                            <button
                                type="button"
                                className="toolbar-button"
                                onClick={() => void stopTask(task.conversationId)}
                                title={stopLabel}
                                aria-label={stopLabel}
                            >
                                <Square size={14} />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

interface CommandRowProps {
    command: BackgroundCommand;
    age: string;
    onViewLog: (() => void) | null;
    onStop: () => void;
}

/** Labelled by why it runs; the raw command is a click away for whoever wants it. */
function CommandRow({ command, age, onViewLog, onStop }: CommandRowProps) {
    const { t } = useTranslation();
    const [expanded, setExpanded] = useState(false);
    const justification = command.justification?.trim();

    return (
        <>
            <div className="background-work-row">
                <Terminal size={14} />
                <button
                    type="button"
                    className="background-work-label"
                    onClick={() => setExpanded(v => !v)}
                    title={expanded ? undefined : t('inputArea.background.showCommand')}
                    aria-expanded={expanded}
                >
                    {justification || command.command}
                </button>
                <span className="background-work-age">{age}</span>
                {onViewLog && (
                    <button
                        type="button"
                        className="toolbar-button"
                        onClick={onViewLog}
                        title={t('inputArea.background.viewLog')}
                        aria-label={t('inputArea.background.viewLog')}
                    >
                        <FileText size={14} />
                    </button>
                )}
                <button
                    type="button"
                    className="toolbar-button"
                    onClick={onStop}
                    title={t('inputArea.background.stop')}
                    aria-label={t('inputArea.background.stop')}
                >
                    <Square size={14} />
                </button>
            </div>
            {expanded && justification && (
                <pre className="background-work-command"><code>{command.command}</code></pre>
            )}
        </>
    );
}
