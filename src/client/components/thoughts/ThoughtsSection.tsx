// Expandable thoughts section showing AI reasoning and tool calls.
// The header toggles between collapsed and an outline of step titles. A step opens on click,
// in the outline or in the live preview shown while collapsed.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Globe, FileSearch, Pencil, Lightbulb, Terminal, Wrench } from 'lucide-react';
import type { Thought } from '../../types';
import { ThoughtItem } from './ThoughtItem';
import { RunTimer } from './RunTimer';
import { buildDelegatedTaskTitleMap, formatCharCount, getToolCategory, type ToolCategory } from '../../utils/formatting';
import { parseSnapshotUids } from '../../utils/snapshotParser';

const CATEGORY_ICONS: Record<ToolCategory, React.ComponentType<{ size?: number }>> = {
    web: Globe,
    read: FileSearch,
    write: Pencil,
    execute: Terminal,
    other: Wrench,
};

const CATEGORY_ORDER: ToolCategory[] = ['web', 'read', 'write', 'execute', 'other'];

// '0' = collapsed, '1' = outline. '2', saved by a retired fully expanded view, reads as outline.
const EXPAND_LEVEL_KEY = 'thoughts-expand-level';

function getStoredExpanded(): boolean {
    const stored = localStorage.getItem(EXPAND_LEVEL_KEY);
    return stored === '1' || stored === '2';
}

interface ThoughtsSectionProps {
    thoughts: Thought[];
    isStreaming?: boolean;
    isAnswering?: boolean; // The reply is streaming, so nothing is left to decide
    startedAt?: string;
    endedAt?: string;
}

// Keyed on the source thought, so the rows of an unchanged thought keep their identity
// while a later one streams, and stay memoized.
const splitThoughts = new WeakMap<Thought, Thought[]>();

// Split a thought with multiple **heading** sections into separate thoughts for display.
// e.g. "**Doing X**\nbody\n**Doing Y**\nbody2" → two thought items.
function splitMultiHeadingThought(thought: Thought): Thought[] {
    if (thought.type !== 'thought' || !thought.content) return [thought];

    const cached = splitThoughts.get(thought);
    if (cached) return cached;

    const text = thought.content.trim();
    // Split on lines that start with **heading** (bold markdown)
    const sections = text.split(/(?=^\*\*[^*]+\*\*)/m);
    const rows = sections.length <= 1
        ? [thought]
        : sections.flatMap((rawSection, i) => {
            const section = rawSection.trim();
            return section ? [{ ...thought, id: `${thought.id}-${i}`, content: section }] : [];
        });
    splitThoughts.set(thought, rows);
    return rows;
}

function splitMultiHeadingThoughts(thoughts: Thought[]): Thought[] {
    return thoughts.flatMap(splitMultiHeadingThought);
}

/** The previous array for as long as its items are unchanged, so it can key a useMemo. */
function useStableItems<T>(items: T[]): T[] {
    const previous = useRef(items);
    if (items.length !== previous.current.length || items.some((item, i) => item !== previous.current[i])) {
        previous.current = items;
    }
    return previous.current;
}

export function getCollapsedPreviewThoughts(thoughts: Thought[]): Thought[] {
    const latestToolCall = thoughts.findLast(thought => thought.type === 'tool_call');
    if (!latestToolCall) return [];

    const latestStepGroupId = latestToolCall.stepGroupId;
    const stepThoughts = latestStepGroupId
        ? thoughts.filter(thought => thought.stepGroupId === latestStepGroupId)
        : thoughts.slice(thoughts.findLastIndex(thought => thought.type === 'tool_call'));

    return stepThoughts.filter(thought => thought.type === 'tool_call' || (thought.type === 'thought' && !thought.isInternalThought));
}

/** Stands in for the last step while a live run has none to show. */
export function TrailStart() {
    return (
        <div className="trail-start">
            <span className="thought-flow" />
            <div className="thought-step"><span className="thought-reasoning-dot" /></div>
        </div>
    );
}

export function ThoughtsSection({ thoughts, isStreaming, isAnswering, startedAt, endedAt }: ThoughtsSectionProps) {
    const [isExpanded, setIsExpanded] = useState(getStoredExpanded);
    // Steps opened individually to show their results
    const [toggledItems, setToggledItems] = useState<Set<string>>(new Set());
    const previewRef = useRef<HTMLDivElement>(null);

    const toggleItem = useCallback((id: string) => {
        setToggledItems(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    if (thoughts.length === 0) return null;

    const toolCalls = thoughts.filter(t => t.type === 'tool_call');
    // With no call in flight, the model is choosing what comes next. Whether it streams its
    // reasoning or stays quiet, the wait means the same to the reader.
    const isDeciding = !!isStreaming && !isAnswering && !toolCalls.some(t => t.isPending);
    // Collapsed hides reasoning itself, so its size is the only sign the model is
    // thinking. Its own trail category marks the count as reasoning, not as another tool.
    const internalThoughts = thoughts.filter(t => t.type === 'thought' && t.isInternalThought);
    const reasoningChars = internalThoughts.reduce((total, t) => total + t.content.trim().length, 0);
    const isThinking = internalThoughts.some(t => t.isStreaming);
    const reasoningTrailEntry = reasoningChars > 0 && (
        <span className="trail-group">
            <span className={`trail-icon trail-icon--reasoning${isThinking ? ' trail-icon--pending' : ''}`}>
                <Lightbulb size={10} />
            </span>
            <span className="trail-group-count">{formatCharCount(reasoningChars)}</span>
        </span>
    );

    // The lookups below reach every row, so they follow only the steps they read. Keyed on
    // the whole trajectory, each streamed delta would redraw every row.
    const snapshots = useStableItems(thoughts.filter(t => t.type === 'tool_call' && t.toolName === 'chrome-browser__take_snapshot' && t.toolResult));
    const delegations = useStableItems(thoughts.filter(t => t.type === 'tool_call' && t.toolName === 'delegate_task'));

    // Build uid→label map from chrome snapshot results for resolving interaction tool args
    const uidMap = useMemo(() => {
        const map = new Map<string, { role: string; label: string }>();
        for (const t of snapshots) {
            for (const [uid, info] of parseSnapshotUids(t.toolResult!)) {
                map.set(uid, info); // Later snapshots overwrite earlier ones (uid numbers change)
            }
        }
        return map.size > 0 ? map : undefined;
    }, [snapshots]);

    const delegatedTaskTitles = useMemo(() => buildDelegatedTaskTitleMap(delegations), [delegations]);

    const collapsedPreviewThoughts = useMemo(() => (
        isStreaming && !isExpanded
            ? getCollapsedPreviewThoughts(splitMultiHeadingThoughts(thoughts))
            : []
    ), [isExpanded, isStreaming, thoughts]);

    // Which step the preview is showing, keyed the way the preview itself selects one.
    const previewStepKey = collapsedPreviewThoughts[0]?.stepGroupId ?? collapsedPreviewThoughts[0]?.id;

    // Open each step on its first row. Within a step the reader is left where they are:
    // the preview redraws on every streamed character, and following that would both
    // fight anyone scrolling back and hold the view on the step's last row.
    useEffect(() => {
        const preview = previewRef.current;
        if (preview) preview.scrollTop = 0;
    }, [previewStepKey]);

    // A step too long for the preview ends out of sight, and the dots flow from its end
    useEffect(() => {
        const preview = previewRef.current;
        if (preview && isDeciding) preview.scrollTop = preview.scrollHeight;
    }, [isDeciding]);

    const toggleExpanded = () => {
        setIsExpanded(prev => {
            localStorage.setItem(EXPAND_LEVEL_KEY, prev ? '0' : '1');
            return !prev;
        });
        setToggledItems(new Set());
    };

    // Render grouped category icons with counts for the toggle button
    const renderSummary = () => {
        if (toolCalls.length === 0) {
            return reasoningTrailEntry ? <span className="thoughts-icon-trail">{reasoningTrailEntry}</span> : null;
        }

        // Count tool calls by category
        const counts = new Map<ToolCategory, number>();
        for (const tc of toolCalls) {
            const cat = getToolCategory(tc.toolName || '');
            counts.set(cat, (counts.get(cat) || 0) + 1);
        }

        // Find which category is currently pending (if any)
        const pendingToolCall = toolCalls.findLast(tc => tc.isPending);
        const pendingCategory = pendingToolCall
            ? getToolCategory(pendingToolCall.toolName || '')
            : null;

        return (
            <span className="thoughts-icon-trail">
                {CATEGORY_ORDER
                    .filter(cat => counts.has(cat))
                    .map(cat => {
                        const Icon = CATEGORY_ICONS[cat];
                        const count = counts.get(cat)!;
                        const isPending = cat === pendingCategory;
                        return (
                            <span key={cat} className="trail-group">
                                <span className={`trail-icon trail-icon--${cat}${isPending ? ' trail-icon--pending' : ''}`}>
                                    <Icon size={10} />
                                </span>
                                <span className="trail-group-count">{count}</span>
                            </span>
                        );
                    })}
                {reasoningTrailEntry}
            </span>
        );
    };

    const Chevron = isExpanded ? ChevronDown : ChevronRight;

    return (
        <div className="thoughts-section">
            <div className="thoughts-header">
                <button
                    className="thoughts-toggle"
                    onClick={toggleExpanded}
                >
                    <span className="thoughts-summary">
                        {renderSummary()}
                    </span>
                    <Chevron size={14} className="thoughts-chevron" />
                </button>
                {startedAt && <RunTimer startedAt={startedAt} endedAt={endedAt} isRunning={isStreaming} />}
            </div>

            {/* Show assistant-visible messages and tool calls of the latest step while collapsed */}
            {collapsedPreviewThoughts.length > 0 && (() => {
                let toolCallIndex = 0;
                const isPreviewOpen = collapsedPreviewThoughts.some(thought => toggledItems.has(thought.id));
                return (
                    <div className={`thoughts-preview${isDeciding ? ' deciding' : ''}${isPreviewOpen ? ' open' : ''}`} ref={previewRef}>
                        {collapsedPreviewThoughts.map((thought) => {
                            const stepNumber = thought.type === 'tool_call' ? ++toolCallIndex : 0;
                            return (
                                <ThoughtItem
                                    key={thought.id}
                                    thought={thought}
                                    stepNumber={stepNumber}
                                    isPreview={true}
                                    showResult={toggledItems.has(thought.id)}
                                    onToggle={toggleItem}
                                    uidMap={uidMap}
                                    delegatedTaskTitles={delegatedTaskTitles}
                                    runStreaming={isStreaming}
                                />
                            );
                        })}
                    </div>
                );
            })()}

            {!isExpanded && isDeciding && collapsedPreviewThoughts.length === 0 && <TrailStart />}

            {/* Outline - titles with category dots; steps toggled open add their results */}
            {isExpanded && (() => {
                const displayThoughts = splitMultiHeadingThoughts(thoughts);
                let toolCallIndex = 0;
                return (
                    <div className={`thoughts-list${isDeciding ? ' deciding' : ''}`}>
                        {displayThoughts.map((thought) => {
                            const stepNumber = thought.type === 'tool_call' ? ++toolCallIndex : 0;
                            return (
                                <ThoughtItem
                                    key={thought.id}
                                    thought={thought}
                                    stepNumber={stepNumber}
                                    isPreview={false}
                                    showResult={toggledItems.has(thought.id)}
                                    onToggle={toggleItem}
                                    uidMap={uidMap}
                                    delegatedTaskTitles={delegatedTaskTitles}
                                    runStreaming={isStreaming}
                                />
                            );
                        })}
                    </div>
                );
            })()}
        </div>
    );
}
