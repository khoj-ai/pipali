import { useCallback, useEffect, useRef } from 'react';
import type { Message } from '../../types';

interface UseMessageListScrollOptions {
    messages: Message[];
    conversationId?: string;
    isProcessing: boolean;
    activeRunId?: string;
}

interface FreshLoadAnchor {
    // The last user message can shift as markdown/code/math/images settle.
    // Keep its previous offset so ResizeObserver can preserve the viewport by delta.
    anchorOffset: number | null;
    // Programmatic scrolls update this; a later mismatch means the user scrolled.
    expectedScrollTop: number | null;
}

const USER_SCROLL_TOLERANCE = 10;
const FRESH_LOAD_TIMEOUT_MS = 15000;
const FRESH_LOAD_STABLE_MS = 1500;
const TAIL_PADDING = 16;
const RESUME_DISTANCE = 120;

function clampScrollTop(container: HTMLElement, scrollTop: number): number {
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    return Math.min(Math.max(0, scrollTop), maxScrollTop);
}

function scrollToTop(container: HTMLElement, scrollTop: number) {
    const nextScrollTop = clampScrollTop(container, scrollTop);
    if (Math.abs(container.scrollTop - nextScrollTop) <= 1) return;

    container.scrollTo({ top: nextScrollTop });
}

function scheduleAfterLayout(callback: () => void) {
    requestAnimationFrame(callback);
}

export function useMessageListScroll({ messages, conversationId, isProcessing, activeRunId }: UseMessageListScrollOptions) {
    const mainContentRef = useRef<HTMLElement>(null);
    const messagesRef = useRef<HTMLDivElement>(null);
    const lastUserMessageRef = useRef<HTMLDivElement | null>(null);
    const messageRefsMap = useRef<Map<number, HTMLElement>>(new Map());

    const previousConversationIdRef = useRef<string | undefined>(undefined);
    const previousMessagesLengthRef = useRef(0);
    const previousLastUserStableIdRef = useRef<string | undefined>(undefined);
    const previousHasActiveRunRef = useRef(false);
    const previousActiveRunIdRef = useRef<string | undefined>(undefined);

    const freshLoadAnchorRef = useRef<FreshLoadAnchor | null>(null);
    // New turns first frame the user's prompt at the top of the viewport.
    const isFramingTurnStartRef = useRef(false);
    // True while a turn we initiated is in progress (kept following its output).
    const shouldFrameTurnAfterRunRef = useRef(false);
    // While true, new trajectory/output growth keeps the live tail visible.
    const isFollowingActiveRunRef = useRef(false);

    const lastUserMessageIndex = messages.findLastIndex(msg => msg.role === 'user');
    const lastUserStableId = lastUserMessageIndex >= 0 ? messages[lastUserMessageIndex]?.stableId : undefined;
    const hasMessages = messages.length > 0; // The list is only mounted while it has any
    const lastMessage = messages.at(-1);
    const latestAssistantContentLength = lastMessage?.role === 'assistant'
        ? lastMessage.content.length
        : 0;

    const stopFreshLoadAnchor = useCallback(() => {
        freshLoadAnchorRef.current = null;
    }, []);

    const cancelManagedScroll = useCallback(() => {
        stopFreshLoadAnchor();
        isFramingTurnStartRef.current = false;
        shouldFrameTurnAfterRunRef.current = false;
        isFollowingActiveRunRef.current = false;
    }, [stopFreshLoadAnchor]);

    const getElementTargetScrollTop = useCallback((anchor: HTMLElement) => {
        const container = mainContentRef.current;
        const messagesEl = messagesRef.current;
        if (!container || !messagesEl) return null;

        const paddingTop = Number.parseFloat(getComputedStyle(messagesEl).paddingTop) || 0;
        const anchorRect = anchor.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        return container.scrollTop + anchorRect.top - containerRect.top - paddingTop;
    }, []);

    const getLastUserTargetScrollTop = useCallback(() => {
        const anchor = lastUserMessageRef.current;
        if (!anchor) return null;

        return getElementTargetScrollTop(anchor);
    }, [getElementTargetScrollTop]);

    const getLastAssistantMessage = useCallback(() => {
        const assistantMessages = messagesRef.current?.querySelectorAll('.assistant-message');
        const assistant = assistantMessages?.[assistantMessages.length - 1];
        return assistant instanceof HTMLElement ? assistant : null;
    }, []);

    const isUserMessageInFrame = useCallback(() => {
        const container = mainContentRef.current;
        const anchor = lastUserMessageRef.current;
        if (!container || !anchor) return false;

        const containerRect = container.getBoundingClientRect();
        const anchorRect = anchor.getBoundingClientRect();
        // Framed only while the prompt's own top is still at/below the viewport top.
        // A long trajectory scrolls it above the top, which flips this to false.
        return anchorRect.top >= containerRect.top - TAIL_PADDING;
    }, []);

    const scrollLastUserTowardTurnStart = useCallback((behavior: ScrollBehavior, afterScroll?: () => void) => {
        const container = mainContentRef.current;
        const targetScrollTop = getLastUserTargetScrollTop();
        if (!container || targetScrollTop === null) return;

        const nextScrollTop = clampScrollTop(container, targetScrollTop);
        if (nextScrollTop <= container.scrollTop + 1) {
            if (container.scrollTop >= targetScrollTop - 1) {
                isFramingTurnStartRef.current = false;
            }
            afterScroll?.();
            return;
        }

        container.scrollTo({ top: nextScrollTop, behavior });
        if (nextScrollTop >= targetScrollTop - 1) {
            isFramingTurnStartRef.current = false;
        }
        afterScroll?.();
    }, [getLastUserTargetScrollTop]);

    // The newest output is whatever the run's message ends with, so follow its bottom edge
    const scrollActiveRunTail = useCallback(() => {
        const container = mainContentRef.current;
        const message = getLastAssistantMessage();
        if (!container || !message) return;

        const containerRect = container.getBoundingClientRect();
        const tail = message.getBoundingClientRect().bottom;
        let nextScrollTop = container.scrollTop;

        if (tail > containerRect.bottom - TAIL_PADDING) {
            nextScrollTop += tail - containerRect.bottom + TAIL_PADDING;
        } else if (tail < containerRect.top + TAIL_PADDING) {
            nextScrollTop += tail - containerRect.top - TAIL_PADDING;
        } else {
            return;
        }

        // Decide live, every follow: a reply that starts in the upper half of the view, below
        // a prompt still in frame, is read from its start, so keep the prompt framed (cap at
        // its top). Pure trajectory, a reply further down or a scrolled-away prompt
        // free-follows the tail instead. The answer text is fed in bursts that clear and
        // refill, so this is read live rather than latched at a single "text started" moment.
        const answer = message.querySelector('.message-content');
        const promptScrollTop = answer && isUserMessageInFrame() ? getLastUserTargetScrollTop() : null;
        if (answer && promptScrollTop !== null) {
            const answerOffset = answer.getBoundingClientRect().top - containerRect.top + container.scrollTop - promptScrollTop;
            if (answerOffset < containerRect.height / 2) nextScrollTop = Math.min(nextScrollTop, promptScrollTop);
        }

        scrollToTop(container, nextScrollTop);
    }, [getLastAssistantMessage, getLastUserTargetScrollTop, isUserMessageInFrame]);

    // A run can end in the same update as its last output, so follow that before stopping
    const finishFollowing = useCallback(() => {
        if (isFollowingActiveRunRef.current) scrollActiveRunTail();
        isFollowingActiveRunRef.current = false;
        shouldFrameTurnAfterRunRef.current = false;
        isFramingTurnStartRef.current = false;
    }, [scrollActiveRunTail]);

    const startFreshLoadAnchor = useCallback(() => {
        freshLoadAnchorRef.current = {
            anchorOffset: null,
            expectedScrollTop: null,
        };

        scheduleAfterLayout(() => {
            // A run found live in the meantime is followed instead
            if (!freshLoadAnchorRef.current) return;

            scrollLastUserTowardTurnStart('instant', () => {
                const anchor = lastUserMessageRef.current;
                const container = mainContentRef.current;
                if (!anchor || !container) return;

                freshLoadAnchorRef.current = {
                    anchorOffset: anchor.offsetTop,
                    expectedScrollTop: container.scrollTop,
                };
            });
        });
    }, [scrollLastUserTowardTurnStart]);

    const registerMessageRef = useCallback((index: number, el: HTMLDivElement | null) => {
        if (index === lastUserMessageIndex) {
            lastUserMessageRef.current = el;
        }

        if (el) {
            messageRefsMap.current.set(index, el);
        } else {
            messageRefsMap.current.delete(index);
        }
    }, [lastUserMessageIndex]);

    // Any direct user scroll/input should stop managed anchoring immediately.
    useEffect(() => {
        const container = mainContentRef.current;
        if (!container) return;

        const handleScroll = () => {
            const freshLoadAnchor = freshLoadAnchorRef.current;
            if (!freshLoadAnchor || freshLoadAnchor.expectedScrollTop === null) return;

            if (Math.abs(container.scrollTop - freshLoadAnchor.expectedScrollTop) > USER_SCROLL_TOLERANCE) {
                stopFreshLoadAnchor();
            }
        };

        container.addEventListener('scroll', handleScroll, { passive: true });
        handleScroll();
        return () => container.removeEventListener('scroll', handleScroll);
    }, [stopFreshLoadAnchor]);

    // Wheel/touch/key navigation is explicit user intent, so stop auto-scroll until it
    // brings the reader back to the end.
    useEffect(() => {
        const container = mainContentRef.current;
        if (!container) return;

        const isWithin = (distance: number) =>
            container.scrollHeight - container.clientHeight - container.scrollTop <= distance;
        const resumeAtEnd = () => {
            if (isWithin(TAIL_PADDING)) isFollowingActiveRunRef.current = true;
        };

        let lastScrollTop = container.scrollTop;
        const onScroll = () => {
            // Output that lands during the scroll down moves the end away, so near it is enough
            if (container.scrollTop > lastScrollTop && isWithin(RESUME_DISTANCE)) isFollowingActiveRunRef.current = true;
            lastScrollTop = container.scrollTop;
        };

        const onWheel = (event: WheelEvent) => {
            if (event.deltaY === 0) return;
            cancelManagedScroll();
            // Already at the end, scrolling down moves nothing and so fires no scroll event
            if (event.deltaY > 0) resumeAtEnd();
        };

        const onKeyDown = (event: KeyboardEvent) => {
            const target = event.target instanceof HTMLElement ? event.target : null;
            if (target?.closest('input, textarea, [contenteditable="true"]')) return;
            if (['ArrowDown', 'ArrowUp', 'End', 'Home', 'PageDown', 'PageUp', ' '].includes(event.key)) {
                cancelManagedScroll();
                if (['ArrowDown', 'End', 'PageDown', ' '].includes(event.key)) resumeAtEnd();
            }
        };

        container.addEventListener('scroll', onScroll, { passive: true });
        container.addEventListener('wheel', onWheel, { passive: true });
        container.addEventListener('touchmove', cancelManagedScroll, { passive: true });
        container.addEventListener('touchend', resumeAtEnd, { passive: true });
        window.addEventListener('keydown', onKeyDown);
        return () => {
            container.removeEventListener('scroll', onScroll);
            container.removeEventListener('wheel', onWheel);
            container.removeEventListener('touchmove', cancelManagedScroll);
            container.removeEventListener('touchend', resumeAtEnd);
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [cancelManagedScroll]);

    // Fresh loads and new turns both anchor around the most recent user message.
    useEffect(() => {
        const prevLength = previousMessagesLengthRef.current;
        const prevLastUserStableId = previousLastUserStableIdRef.current;
        previousMessagesLengthRef.current = messages.length;
        previousLastUserStableIdRef.current = lastUserStableId;

        const isNewConversation = conversationId !== previousConversationIdRef.current;
        const isFreshLoad = !isProcessing && messages.length > 0 && (prevLength === 0 || isNewConversation);

        if (isNewConversation) {
            previousConversationIdRef.current = conversationId;
            isFramingTurnStartRef.current = false;
            shouldFrameTurnAfterRunRef.current = false;
            if (!isProcessing) {
                isFollowingActiveRunRef.current = false;
            }
        }

        if (isFreshLoad) {
            // Historical conversations can relayout for several seconds after
            // mount; ResizeObserver below keeps the anchor fixed during that window.
            startFreshLoadAnchor();
            const fallback = setTimeout(stopFreshLoadAnchor, FRESH_LOAD_TIMEOUT_MS);
            return () => clearTimeout(fallback);
        }

        const hasNewUserTurn = messages.length > prevLength && !!lastUserStableId && lastUserStableId !== prevLastUserStableId && prevLength > 0;
        if (hasNewUserTurn) {
            stopFreshLoadAnchor();
            isFramingTurnStartRef.current = true;
            shouldFrameTurnAfterRunRef.current = true;
            isFollowingActiveRunRef.current = true;
            scheduleAfterLayout(() => scrollLastUserTowardTurnStart('smooth'));
        }
    }, [
        conversationId,
        isProcessing,
        lastUserStableId,
        messages.length,
        scrollLastUserTowardTurnStart,
        startFreshLoadAnchor,
        stopFreshLoadAnchor,
    ]);

    // Active runs follow the latest trajectory/output. The live cap in
    // scrollActiveRunTail decides per-follow whether to keep the prompt or the
    // response framed, so completion only stops following — it never restores the
    // prompt: wherever the last live follow left the scroll is the final position.
    useEffect(() => {
        const previousActiveRunId = previousActiveRunIdRef.current;
        const didFinishActiveRun = previousHasActiveRunRef.current && !isProcessing;
        const didStartActiveRun = isProcessing && (
            !previousHasActiveRunRef.current || activeRunId !== previousActiveRunId
        );
        previousHasActiveRunRef.current = isProcessing;
        previousActiveRunIdRef.current = activeRunId;

        if (didStartActiveRun) {
            stopFreshLoadAnchor();
            isFollowingActiveRunRef.current = true;
        }

        if (didFinishActiveRun) finishFollowing();
    }, [
        isProcessing,
        activeRunId,
        finishFollowing,
        stopFreshLoadAnchor,
    ]);

    useEffect(() => {
        if (isProcessing || !shouldFrameTurnAfterRunRef.current || latestAssistantContentLength === 0) return;

        // Some short mock/provider paths append the final answer without a visible
        // active-run transition, so content length is the completion signal.
        finishFollowing();
    }, [isProcessing, latestAssistantContentLength, finishFollowing]);

    // Output grows, content reflows after render and the composer takes room from the chat.
    // Keep the active managed scroll mode locked through all of it. The observer runs before
    // paint, so following the tail here shows new output in view from its first frame.
    useEffect(() => {
        const container = mainContentRef.current;
        const messagesEl = messagesRef.current;
        if (!container || !messagesEl) return;

        let stableTimer: ReturnType<typeof setTimeout> | null = null;
        const observer = new ResizeObserver(() => {
            const freshLoadAnchor = freshLoadAnchorRef.current;

            if (freshLoadAnchor) {
                const anchor = lastUserMessageRef.current;
                if (anchor) {
                    const currentOffset = anchor.offsetTop;
                    if (freshLoadAnchor.anchorOffset === null) {
                        freshLoadAnchor.anchorOffset = currentOffset;
                    } else if (currentOffset !== freshLoadAnchor.anchorOffset) {
                        const delta = currentOffset - freshLoadAnchor.anchorOffset;
                        scheduleAfterLayout(() => {
                            const currentFreshLoadAnchor = freshLoadAnchorRef.current;
                            if (!currentFreshLoadAnchor) return;

                            container.scrollTop += delta;
                            currentFreshLoadAnchor.anchorOffset = anchor.offsetTop;
                            currentFreshLoadAnchor.expectedScrollTop = container.scrollTop;
                        });
                    }
                }

                if (stableTimer) clearTimeout(stableTimer);
                stableTimer = setTimeout(() => {
                    stopFreshLoadAnchor();
                    stableTimer = null;
                }, FRESH_LOAD_STABLE_MS);
                return;
            }

            if (isProcessing && isFollowingActiveRunRef.current) {
                scrollActiveRunTail();
                return;
            }

            if (isFramingTurnStartRef.current) {
                scheduleAfterLayout(() => scrollLastUserTowardTurnStart('auto'));
            }
        });
        observer.observe(messagesEl);
        observer.observe(container);
        return () => {
            observer.disconnect();
            if (stableTimer) clearTimeout(stableTimer);
        };
    }, [
        hasMessages,
        isProcessing,
        scrollActiveRunTail,
        scrollLastUserTowardTurnStart,
        stopFreshLoadAnchor,
    ]);

    return {
        mainContentRef,
        messageRefsMap,
        messagesRef,
        registerMessageRef,
    };
}
