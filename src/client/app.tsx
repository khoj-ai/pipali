/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

import './i18n';
import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useTranslation } from 'react-i18next';
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";

// Types
import type {
    Message,
    ConfirmationRequest,
    ConversationSummary,
    ConversationState,
    ActiveTask,
    AuthError,
    AuthStatus,
    BillingAlert,
    BillingError,
    ChatModelInfo,
    ConfirmationResponseAttachment,
} from "./types";
import type { PendingConfirmation } from "./types/confirmation";

// Hooks
import { useFocusManagement, useFileDrop, useModels, useSidecar, useWebSocketChat } from "./hooks";

// Utils
import { setApiBaseUrl, apiFetch } from "./utils/api";
import { IS_TOUCH } from "./utils/platform";
import { fitAppAboveKeyboard } from "./utils/viewport";
import { generateUUID, getToolCategory, formatAttachedFilesBlock, type ToolCategory } from "./utils/formatting";
import { buildChatHistory } from "./utils/chat-messages";
import { ensureServiceWorker } from "./utils/push";
import { approvalHeaders, approvalRefused, mayAnswer, redeemApprovalLink, refreshApprovalCredential } from "./utils/approval";
import { initNotifications, notifyConfirmationRequest, notifyTaskComplete, setNotificationClickHandler, setupNotificationClickListener, warmAudioContext } from "./utils/notifications";
import { ConversationNavigationContext } from "./hooks/useConversationNavigation";
import { FileViewerContext, type FileViewerRequest, type OpenInViewer } from "./hooks/useFileViewer";
import { createComposerDraft } from "./hooks/useComposerDraft";
import { useStableCallback } from "./hooks/useStableCallback";
import { useVoiceSettings } from "./hooks/useVoiceSettings";
import { useVoiceCompanion } from "./hooks/useVoiceCompanion";
import type { VoiceMode } from "./utils/voice/voice-config";
import { isTauri, onWindowShown, onSidecarReady, listenForDeepLinks } from "./utils/tauri";
import { parseDeepLink, onInAppDeepLink, conversationDeepLink } from "./utils/deep-link";

// Components
import { Header, Sidebar, InputArea, PullToRefresh } from "./components/layout";
import { MessageList } from "./components/messages";
import { ToastContainer } from "./components/confirmation/ToastContainer";
import { ApproveBrowserDialog } from "./components/approval";
import { HomePage } from "./components/home";
import { SkillsPage } from "./components/skills";
import { AutomationsPage } from "./components/automations";
import { McpToolsPage } from "./components/mcp-tools";
import { SettingsPage } from "./components/settings";
import type { SettingsTab } from "./components/settings/SettingsPage";
import { ManageBillingContext } from "./hooks/useBilling";
import { LoginPage } from "./components/auth";
import { FindInPage, type FindRequest } from "./components/FindInPage";
import { FileViewerPanel } from "./components/file-viewer";
import { getRandomBillingMessage } from "./components/billing";
import type { AutomationPendingConfirmation } from "./types/automations";
import { ErrorBoundary } from "./components/ErrorBoundary";

// Page types
type PageType = 'home' | 'chat' | 'skills' | 'automations' | 'mcp-tools' | 'settings';

const FILE_WRITE_TOOLS = new Set(['write_file', 'edit_file']);

/** The page a URL names, for both the first render and any history entry returned to */
function pageFromUrl(): PageType {
    const params = new URLSearchParams(window.location.search);
    // Show chat page if conversationId is present (takes priority over path)
    if (params.get('conversationId') || params.get('q')) return 'chat';
    switch (window.location.pathname) {
        case '/skills': return 'skills';
        case '/automations': return 'automations';
        case '/tools': return 'mcp-tools';
        case '/settings': return 'settings';
        default: return 'home';
    }
}
/** The settings tab a URL names, like /settings?tab=billing */
function settingsTabFromUrl(): SettingsTab | undefined {
    const tab = new URLSearchParams(window.location.search).get('tab');
    return tab === 'billing' ? tab : undefined;
}
type ConversationModelId = number | null;

// Sidebar starts collapsed to an icon rail; the user's choice sticks across sessions
const SIDEBAR_STORAGE_KEY = 'pipali-sidebar-open';

const App = () => {
    const { t } = useTranslation();
    const [mainViewZoom, setMainViewZoom] = useState(1);

    // Sidecar configuration (for Tauri desktop app)
    const { baseUrl, wsBaseUrl } = useSidecar();

    // Initialize API base URL on mount
    useEffect(() => {
        setApiBaseUrl(baseUrl);
    }, [baseUrl]);

    useEffect(fitAppAboveKeyboard, []);

    // Fetch user context name on sidecar ready
    const fetchUserName = () => {
        apiFetch('/api/user/context')
            .then(res => res.ok ? res.json() : null)
            .then(data => {
                setUserName(data?.name || undefined);
            })
            .catch(() => { });
    };

    // Core state
    const [composerDraft] = useState(createComposerDraft);
    const setInput = composerDraft.set;
    const [conversations, setConversations] = useState<ConversationSummary[]>([]);
    const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true');
    const [copyingConversationId, setCopyingConversationId] = useState<string | null>(null);
    const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
    const [userName, setUserName] = useState<string | undefined>(undefined);
    // Current page state - determine from URL
    const [currentPage, setCurrentPage] = useState<PageType>(pageFromUrl);
    const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(settingsTabFromUrl);

    // Set while restoring from a history entry, so the effect that mirrors the
    // conversation into the URL does not push the entry back on and trap the user
    const restoringFromHistoryRef = useRef(false);

    const updateSidebarOpen = useCallback((open: boolean) => {
        setSidebarOpen(open);
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(open));
    }, []);

    // Pending confirmations from automations
    const [automationConfirmations, setAutomationConfirmations] = useState<AutomationPendingConfirmation[]>([]);
    // Find in page is open while it has a request
    const [findRequest, setFindRequest] = useState<FindRequest | null>(null);
    const findRequestCountRef = useRef(0);
    // A conversation search carried into the conversation it opened, found once its messages show
    const [pendingFind, setPendingFind] = useState<{ query: string; conversationId: string } | null>(null);
    // A fresh request object per open, so a second link into the open file lands again
    const [viewer, setViewer] = useState<FileViewerRequest | null>(null);
    const viewerPath = viewer?.path ?? null;
    const openInViewer = useCallback<OpenInViewer>((path, target = null) => setViewer({ path, target }), []);
    // Billing alerts state
    const [billingAlerts, setBillingAlerts] = useState<BillingAlert[]>([]);

    // Refs
    const prevConversationIdRef = useRef<string | undefined>(undefined);
    // Track current conversationId for WebSocket handler (avoids stale closure)
    const conversationIdRef = useRef<string | undefined>(undefined);
    const activeRunIdRef = useRef<string | undefined>(undefined);
    // Track pending background task message (sent before conversation_created is received)
    const pendingBackgroundMessageRef = useRef<{ message: string; clientMessageId: string; runId: string } | null>(null);
    // Track initial query from URL param (sent once when WebSocket connects or after history loads)
    const initialQueryRef = useRef<string | null>(
        new URLSearchParams(window.location.search).get('q')
    );
    // Track if we have a pending query that needs to wait for history to load
    const pendingQueryAfterHistoryRef = useRef<string | null>(null);
    // Track which conversation history has loaded (for query-param continuation races)
    const authStatusRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const authStatusRetryCountRef = useRef(0);
    const historyLoadedConversationIdRef = useRef<string | null>(null);
    const awaitingConversationIdRef = useRef(false);
    const pendingNewConversationMessagesRef = useRef<Array<{ clientMessageId: string; runId: string; message: string; chatModelId?: number }>>([]);
    // Track pending confirmations for window-shown navigation (avoids stale closure)
    const pendingConfirmationsRef = useRef<Map<string, { runId: string; request: ConfirmationRequest }[]>>(new Map());
    const automationConfirmationsRef = useRef<AutomationPendingConfirmation[]>([]);
    const conversationsRef = useRef<ConversationSummary[]>([]);
    const conversationStatesRef = useRef<Map<string, ConversationState>>(new Map());
    const conversationModelIds = useRef<Map<string, ConversationModelId>>(new Map());
    const conversationModelChangeSeq = useRef<Map<string, number>>(new Map());
    const modelsRef = useRef<ChatModelInfo[]>([]);
    const defaultModelRef = useRef<ChatModelInfo | null>(null);
    // Track isConnected for callbacks that may close over stale state
    const isConnectedRef = useRef(false);
    // Distinguishes the first connect from a reconnect
    const hasConnectedRef = useRef(false);
    // When on home page, observe active conversations so confirmations and live state
    // (e.g., needs_input) can appear without opening the conversation.
    const observedActiveConversationsRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        automationConfirmationsRef.current = automationConfirmations;
    }, [automationConfirmations]);

    useEffect(() => {
        conversationsRef.current = conversations;
    }, [conversations]);

    // Hooks
    const { textareaRef, scheduleTextareaFocus } = useFocusManagement();
    const { models, defaultModel, selectedModel, setSelectedModel, selectModel, showModelDropdown, setShowModelDropdown, refetchModels } = useModels();
    const { isDragging, stagedFiles, uploadFiles, pickAndStageFiles, removeFile, clearFiles } = useFileDrop();
    const wsUrl = `${wsBaseUrl}/ws/chat`;
    // While feature flag off, no voice UI renders and voice mode is 'off', so no session can start.
    const { enabled: voiceFeatureEnabled, mode: voiceMode, lastActiveMode: lastVoiceMode, setMode: setVoiceMode, gender: voiceGender } = useVoiceSettings();

    // Voice companion handlers are wired after the hook; the ref lets the
    // WebSocket callbacks below reach them without a forward reference.
    const voiceCompanionRef = useRef<{
        onConfirmationRequest: (request: ConfirmationRequest, convId: string, runId: string) => void;
        onConfirmationResponded: (requestId: string, convId: string) => void;
        onTaskComplete: (response: string, convId: string) => void;
        onStepStart: (convId: string) => void;
    } | null>(null);
    // Let the voice companion (wired above sendMessage) reuse the standard send pipeline.
    const sendMessageRef = useRef<((e?: React.FormEvent, options?: { text?: string; attachedFiles?: string[] }) => void) | null>(null);

    const {
        isConnected,
        conversationId,
        messages,
        isProcessing,
        isStopped,
        currentRunId: activeRunId,
        conversationStates,
        pendingConfirmations,
        sendMessage: sendWsMessage,
        addMessage,
        startOptimisticRun,
        stop,
        respondToConfirmation,
        fork,
        observe,
        setConversationId: setChatConversationId,
        setMessages: setChatMessages,
        clearConversation,
        syncConversationState,
        removeConversationState,
        clearCompleted,
        clearStopped,
        clearConfirmations,
        dismissConfirmation,
        mergeHistory,
    } = useWebSocketChat({
        wsUrl,
        voiceMode: voiceMode !== 'off',
        shouldActivateConversationOnCreate: () => pendingBackgroundMessageRef.current === null,
        onConversationCreated: (newConversationId) => {
            // A conversation started from a new chat is on screen from here. The ref would
            // learn of it a render later, after a turn refused at once has been handled.
            if (pendingBackgroundMessageRef.current === null && conversationIdRef.current === undefined) {
                conversationIdRef.current = newConversationId;
            }

            // Cache the current model for this new conversation
            const modelForNewConversation = selectedModel ?? defaultModelRef.current;
            if (newConversationId && modelForNewConversation) {
                conversationModelIds.current.set(newConversationId, modelForNewConversation.id);
            }
            // Refresh list so sidebar picks up new conversations quickly.
            fetchConversations();

            // For background tasks, add the user message to the conversation state
            // so it shows up in the task gallery with the correct title.
            const pending = pendingBackgroundMessageRef.current;
            if (pending && newConversationId) {
                addMessage(
                    { id: pending.clientMessageId, stableId: pending.clientMessageId, role: 'user', content: pending.message },
                    newConversationId
                );
                startOptimisticRun(newConversationId, pending.runId, pending.clientMessageId);
            }

            // Clear background marker once the server has created the conversation.
            pendingBackgroundMessageRef.current = null;
        },
        onConfirmationRequest: (request, convId, runId) => {
            const conv = conversationsRef.current.find(c => c.id === convId);
            notifyConfirmationRequest(request, conv?.title, convId);
            voiceCompanionRef.current?.onConfirmationRequest(request, convId, runId);
        },
        onConfirmationResolved: (requestId, convId) => {
            // Drop the polled copy of a routine's confirmation too, so answering the live
            // one doesn't leave the dialog to reappear until the next poll.
            setAutomationConfirmations(prev => {
                const remaining = prev.filter(c => c.request.requestId !== requestId);
                return remaining.length === prev.length ? prev : remaining;
            });
            voiceCompanionRef.current?.onConfirmationResponded(requestId, convId);
        },
        onRunStarted: (convId) => {
            // Delegated tasks and routines create their conversation server-side, so a run
            // on an unknown conversation is the sidebar's first sight of it.
            if (!conversationsRef.current.some(c => c.id === convId)) fetchConversations();
        },
        onTaskComplete: (_request, response, convId, billingError) => {
            const state = conversationStatesRef.current.get(convId);
            const userRequest = state?.messages.filter(m => m.role === 'user').pop()?.content;
            // A delegated task reports back to the conversation that started it, which
            // announces itself when it responds. Only that end result is news to the user.
            const isDelegated = !!conversationsRef.current.find(c => c.id === convId)?.parentConversationId;
            if (!isDelegated) notifyTaskComplete(userRequest, response, convId);
            voiceCompanionRef.current?.onTaskComplete(response, convId);
            setBillingAlerts([]);
            if (billingError) {
                addBillingAlert(billingError, convId);
                addBillingCard(billingError, convId);
            }
            fetchConversations();
        },
        onStepStart: (convId) => {
            voiceCompanionRef.current?.onStepStart(convId);
        },
        onAuthError: (authError, convId) => handleAuthError(authError, convId),
        onBillingError: (billingError, convId) => {
            console.warn("Billing error:", billingError);
            addBillingAlert(billingError, convId);
            if (convId && convId !== conversationIdRef.current) {
                removeConversationState(convId);
            } else {
                addBillingCard(billingError, convId);
            }
        },
        onTaskBillingError: (billingError, convId, taskConvId) => {
            addBillingAlert(billingError, taskConvId);
            addBillingCard(billingError, convId);
        },
        onError: (error, convId) => {
            console.warn("Run error:", { error, conversationId: convId });
        },
    });

    const handleAuthError = (authError: AuthError, convId?: string) => {
        console.warn("Auth error:", authError);

        if (convId && convId !== conversationIdRef.current) {
            removeConversationState(convId);
        } else {
            const authMsgId = generateUUID();
            addMessage({
                id: authMsgId,
                stableId: authMsgId,
                role: 'assistant',
                content: '',
                authInfo: { code: authError.code, message: authError.message },
            }, convId);
        }

        // Refresh auth status — if refresh truly failed server-side,
        // this will flip the app to the LoginPage.
        fetchAuthStatus();
    };

    const addBillingAlert = (error: BillingError, convId?: string) => {
        const alert: BillingAlert = {
            id: generateUUID(),
            code: error.code,
            message: error.message,
            conversationId: convId,
            conversationTitle: convId ? conversationsRef.current.find(c => c.id === convId)?.title : undefined,
            source: 'chat',
            timestamp: new Date(),
            details: {
                credits_balance_cents: error.credits_balance_cents,
                current_period_spent_cents: error.current_period_spent_cents,
                spend_hard_limit_cents: error.spend_hard_limit_cents,
                card_bonus_usd: error.card_bonus_usd,
            },
        };
        // One alert per chat, as the banner counts the others as further tasks affected
        setBillingAlerts(prev => [alert, ...prev.filter(({ conversationId }) => conversationId !== convId)]);
    };

    const addBillingCard = (error: BillingError, convId?: string) => {
        const id = generateUUID();
        addMessage({
            id,
            stableId: id,
            role: 'assistant',
            content: '',
            billingInfo: {
                code: error.code,
                message: getRandomBillingMessage(error.code, error.card_bonus_usd),
                cardBonusUsd: error.card_bonus_usd,
            },
        }, convId);
    };

    // Late-bound: stopResearch is defined below, and voice only calls it on speech.
    const stopResearchRef = useRef<() => void>(() => {});

    // Route spoken messages through the standard send pipeline.
    const sendVoiceMessage = useCallback((text: string) => {
        sendMessageRef.current?.(undefined, { text });
    }, []);

    // Voice companion — hands-free layer over the chat run flow.
    const voice = useVoiceCompanion({
        mode: voiceMode,
        voice: voiceGender,
        activeConversationId: conversationId,
        sendMessage: sendVoiceMessage,
        respondToConfirmation,
        stopRun: () => stopResearchRef.current(),
        onError: (msg) => console.warn('[voice]', msg),
        onSessionError: (error) => {
            console.warn('[voice] session ended:', error.message);
            if (!error.billing && error.code !== 'auth_error') return;
            // Home has no messages to show the card among, so it shows in a new chat
            setCurrentPage(page => page === 'home' ? 'chat' : page);
            if (error.billing) {
                addBillingAlert(error.billing, conversationId);
                addBillingCard(error.billing, conversationId);
            } else {
                handleAuthError({ code: 'session_expired', message: error.message }, conversationId);
            }
        },
        onModeChange: setVoiceMode,
    });
    voiceCompanionRef.current = voice;

    // Turning voice on requires a user gesture to unlock audio playback.
    const selectVoiceMode = useCallback(async (mode: VoiceMode) => {
        if (mode !== 'off') await warmAudioContext();
        setVoiceMode(mode);
    }, [setVoiceMode]);
    const enableVoice = useCallback(() => selectVoiceMode(lastVoiceMode), [selectVoiceMode, lastVoiceMode]);

    const syncSelectedModelForConversation = useCallback((id: string | undefined) => {
        if (!id) {
            setSelectedModel(defaultModelRef.current);
            return;
        }

        if (!conversationModelIds.current.has(id)) {
            setSelectedModel(null);
            return;
        }

        const modelId = conversationModelIds.current.get(id);
        const model = modelId === null
            ? defaultModelRef.current
            : modelsRef.current.find(m => m.id === modelId) ?? null;
        setSelectedModel(model);
    }, [setSelectedModel]);

    const getChatModelIdForRun = useCallback((id: string | undefined) => {
        if (!id) return selectedModel?.id ?? defaultModelRef.current?.id;
        if (!conversationModelIds.current.has(id)) return selectedModel?.id;
        const modelId = conversationModelIds.current.get(id);
        return modelId === null ? defaultModelRef.current?.id : modelId;
    }, [selectedModel]);

    const cacheConversationModelFromServer = useCallback((
        id: string,
        chatModelId: ConversationModelId,
        changeSeqAtRequest: number,
    ) => {
        const currentSeq = conversationModelChangeSeq.current.get(id) ?? 0;
        if (currentSeq !== changeSeqAtRequest) return false;
        conversationModelIds.current.set(id, chatModelId);
        return true;
    }, []);

    useEffect(() => {
        modelsRef.current = models;
    }, [models]);

    useEffect(() => {
        defaultModelRef.current = defaultModel;
    }, [defaultModel]);

    useEffect(() => {
        syncSelectedModelForConversation(conversationId);
    }, [conversationId, models, defaultModel, syncSelectedModelForConversation]);

    useEffect(() => {
        conversationStatesRef.current = conversationStates;
    }, [conversationStates]);

    useEffect(() => {
        pendingConfirmationsRef.current = pendingConfirmations;
    }, [pendingConfirmations]);

    useEffect(() => {
        activeRunIdRef.current = activeRunId;
    }, [activeRunId]);

    useEffect(() => {
        isConnectedRef.current = isConnected;
    }, [isConnected]);

    useEffect(() => {
        if (!isConnected) {
            observedActiveConversationsRef.current.clear();
        }
    }, [isConnected]);

    // Initialize data fetching - wait for sidecar to be ready in desktop mode
    useEffect(() => {
        let unlisten: (() => void) | undefined;
        let pollInterval: ReturnType<typeof setInterval> | undefined;

        const fetchInitialData = () => {
            fetchConversations();
            fetchAutomationConfirmations();
            fetchAuthStatus();
            fetchUserName();
            refetchModels();
        };

        // Wait for sidecar-ready event before fetching data
        // In web mode, this fires immediately; in Tauri, it waits for the health check
        onSidecarReady(() => {
            fetchInitialData();
            void refreshApprovalCredential();
            void redeemApprovalLink();

            // Check URL for conversationId
            const params = new URLSearchParams(window.location.search);
            const cid = params.get('conversationId');
            if (cid) {
                setChatConversationId(cid);
            }

            // Poll for automation confirmations every 30 seconds
            pollInterval = setInterval(fetchAutomationConfirmations, 30000);
        }).then((unlistenFn) => {
            unlisten = unlistenFn;
        });

        return () => {
            unlisten?.();
            if (pollInterval) clearInterval(pollInterval);
            if (authStatusRetryTimeoutRef.current) {
                clearTimeout(authStatusRetryTimeoutRef.current);
                authStatusRetryTimeoutRef.current = null;
            }
        };
    }, []);

    // Initialize native OS notifications and register click handler
    useEffect(() => {
        initNotifications();

        ensureServiceWorker();

        // Register click handler for web notifications (navigates to conversation)
        // This handler is also used by the focus navigation listener for Tauri notifications
        setNotificationClickHandler((convId) => {
            setCurrentPage('chat');
            setChatConversationId(convId);
            conversationIdRef.current = convId;
            scheduleTextareaFocus();
        });

        // Listen for notification-clicked events from Rust backend (macOS/Windows)
        setupNotificationClickListener();

        return () => {
            setNotificationClickHandler(null);
        };
    }, [scheduleTextareaFocus]);

    // Helper function to parse deep link URL and route the app
    const handleDeepLink = useCallback((url: string) => {
        const target = parseDeepLink(url);
        if (!target) return;

        // Return to the MCP tools page (e.g. after completing an MCP server's
        // OAuth flow in the browser)
        if (target.kind === 'tools') {
            setCurrentPage('mcp-tools');
            window.history.pushState({}, '', '/tools');
            window.dispatchEvent(new CustomEvent('pipali:tools-return'));
            return;
        }

        setCurrentPage('chat');
        setChatConversationId(target.conversationId);
        conversationIdRef.current = target.conversationId;
        scheduleTextareaFocus();
    }, [scheduleTextareaFocus]);

    // Deep links arrive from Tauri when opened outside the app, and as a window
    // event when clicked inside a conversation
    useEffect(() => {
        let unlisten: (() => void) | undefined;

        listenForDeepLinks(handleDeepLink).then((unlistenFn) => {
            unlisten = unlistenFn;
        });
        const unlistenInApp = onInAppDeepLink(handleDeepLink);

        return () => {
            unlisten?.();
            unlistenInApp();
        };
    }, [handleDeepLink]);

    // Focus chat input and navigate to pending confirmations when window is shown via shortcut/tray (Tauri)
    useEffect(() => {
        let unlisten: (() => void) | undefined;

        onWindowShown(() => {
            // Refetch conversations and models when window is re-shown via shortcut/tray
            fetchConversations();
            refetchModels();

            // Check for pending confirmations and navigate accordingly
            // Use refs to get current values (avoids stale closure issue)
            const chatConfirmations = pendingConfirmationsRef.current;
            const autoConfirmations = automationConfirmationsRef.current;

            const firstChatConfirmation = Array.from(chatConfirmations.entries())[0];
            if (firstChatConfirmation) {
                const [convId] = firstChatConfirmation;
                setCurrentPage('chat');
                setChatConversationId(convId);
                conversationIdRef.current = convId;
            } else if (autoConfirmations.length > 0 && autoConfirmations[0]?.conversationId) {
                // Navigate to the first automation's conversation
                setCurrentPage('chat');
                setChatConversationId(autoConfirmations[0].conversationId);
                conversationIdRef.current = autoConfirmations[0].conversationId;
            }
            scheduleTextareaFocus();
        }).then((unlistenFn) => {
            unlisten = unlistenFn;
        });

        return () => {
            unlisten?.();
        };
    }, [scheduleTextareaFocus, refetchModels]);

    // Keep conversationIdRef in sync with state (for WebSocket handler)
    useEffect(() => {
        conversationIdRef.current = conversationId;
    }, [conversationId]);

    // Global keyboard shortcut: Cmd/Ctrl+N for new chat
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'n') {
                e.preventDefault();
                setCurrentPage('chat');
                conversationIdRef.current = undefined;
                clearConversation();
                syncSelectedModelForConversation(undefined);
                scheduleTextareaFocus();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [scheduleTextareaFocus, syncSelectedModelForConversation]);

    useEffect(() => {
        const updateZoom = (change?: number) => setMainViewZoom(current => {
            if (change === undefined) return 1;
            return Math.min(Math.max(Math.round((current + change) * 10) / 10, 0.2), 10);
        });
        const handleKeyDown = (event: KeyboardEvent) => {
            if (!(event.metaKey || event.ctrlKey)) return;

            const change = event.key === '-' || event.key === '_' ? -0.2
                : event.key === '=' || event.key === '+' ? 0.2
                    : event.key === '0' ? undefined
                        : null;
            if (change === null) return;

            event.preventDefault();
            updateZoom(change);
        };
        const handleWheel = (event: WheelEvent) => {
            if (!event.ctrlKey) return;
            event.preventDefault();
            updateZoom(event.deltaY < 0 ? 0.2 : -0.2);
        };

        window.addEventListener('keydown', handleKeyDown);
        window.addEventListener('wheel', handleWheel, { passive: false });
        return () => {
            window.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('wheel', handleWheel);
        };
    }, []);

    // Focus textarea on various state changes
    useEffect(() => { scheduleTextareaFocus(); }, [conversationId]);
    useEffect(() => {
        if (!isConnected) return;
        if (isProcessing) return;
        scheduleTextareaFocus();
    }, [isConnected, isProcessing]);

    // Fetch history if conversationId changes
    useEffect(() => {
        const prevId = prevConversationIdRef.current;

        // Update URL - when viewing a conversation, always use root path.
        // A conversation restored by going back is already the URL we are on; pushing
        // it again would re-add the entry the user just left and strand them there.
        if (restoringFromHistoryRef.current) {
            restoringFromHistoryRef.current = false;
        } else if (conversationId) {
            const url = new URL(window.location.href);
            url.pathname = '/';
            url.searchParams.set('conversationId', conversationId);
            window.history.pushState({}, '', url);
        } else {
            const url = new URL(window.location.href);
            url.searchParams.delete('conversationId');
            window.history.pushState({}, '', url);
        }

        // Skip fetching if this is just a new conversation getting its server-assigned ID
        // and we already have optimistic messages in memory.
        // Only applies when we're actively awaiting a conversation_created response
        // (not when loading a conversation from URL on page load).
        const isNewConversationGettingId = prevId === undefined && conversationId !== undefined && awaitingConversationIdRef.current;
        if (isNewConversationGettingId && messages.length > 0) {
            syncConversationState(conversationId, messages);
            prevConversationIdRef.current = conversationId;
            return;
        }

        if (conversationId) {
            const convState = conversationStates.get(conversationId);
            if (convState?.messages && convState.messages.length > 0) {
                setChatMessages(convState.messages);
                // Refresh history in the background to avoid stale cached state
                // (especially important for automations and mid-run history opens).
                void fetchHistory(conversationId);
            } else {
                fetchHistory(conversationId);
            }
        }

        prevConversationIdRef.current = conversationId;
    }, [conversationId]);

    // Observe whenever the viewed conversation or connection state changes.
    // This is required for: multi-tab observers and automation conversations
    // (which may not appear in the main conversations list).
    useEffect(() => {
        if (!conversationId || !isConnected) return;
        observe(conversationId);
    }, [conversationId, isConnected, observe]);

    // The viewer shows a file from the conversation on screen, so it closes with it
    useEffect(() => {
        setViewer(null);
    }, [conversationId]);

    // Counts completed writes to the open file, so the viewer refetches after Pipali edits it
    const viewerRevision = useMemo(() => {
        if (!viewerPath) return 0;
        let revision = 0;
        for (const message of messages) {
            for (const thought of message.thoughts ?? []) {
                if (thought.toolName && FILE_WRITE_TOOLS.has(thought.toolName)
                    && thought.toolArgs?.path === viewerPath && thought.toolResult) {
                    revision++;
                }
            }
        }
        return revision;
    }, [messages, viewerPath]);

    // A dropped connection misses every event published while it was down, and the bus replays
    // nothing once the run it belonged to has finished. Re-read persisted state on reconnect.
    useEffect(() => {
        if (!isConnected) return;
        const isReconnect = hasConnectedRef.current;
        hasConnectedRef.current = true;
        if (!isReconnect) return; // the first connect is covered by the fetches on mount

        fetchConversations();
        if (conversationIdRef.current) void fetchHistory(conversationIdRef.current);
    }, [isConnected]);

    useEffect(() => {
        if (!isConnected) return;
        if (currentPage !== 'home') return;

        // Observe conversations that might need live updates on Home:
        // - server-reported active runs (conversations[].isActive)
        // - locally persisted in-flight runs (conversationStates.isProcessing)
        //
        // This is important for confirmation toasts on reload: pending confirmations
        // aren't persisted, so Home must re-observe the conversation to receive
        // the replayed confirmation_request event.
        const idsToObserve = new Set<string>();
        for (const conv of conversations) {
            if (conv.isActive) idsToObserve.add(conv.id);
        }
        for (const [convId, state] of conversationStates.entries()) {
            if (state.isProcessing) idsToObserve.add(convId);
        }

        for (const convId of idsToObserve) {
            if (observedActiveConversationsRef.current.has(convId)) continue;
            observedActiveConversationsRef.current.add(convId);
            observe(convId);
        }
    }, [currentPage, conversations, conversationStates, isConnected, observe]);

    const stopResearch = useCallback(() => {
        if (!isConnected || !isProcessing || !conversationId) return;

        stop(conversationId, activeRunIdRef.current, { optimistic: true, reason: 'user_stop' });
    }, [isConnected, isProcessing, conversationId, stop]);
    stopResearchRef.current = stopResearch;

    const openFind = useCallback((query?: string) => {
        setFindRequest({ query, id: ++findRequestCountRef.current });
    }, []);

    const closeFind = useCallback(() => {
        setFindRequest(null);
        textareaRef.current?.focus();
    }, [textareaRef]);

    // Escape closes find in page, else stops the running task. A dialog or editor that
    // handles an Escape itself prevents its default, and the key is spent there.
    useEffect(() => {
        const handleEscape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (findRequest) {
                e.preventDefault();
                closeFind();
            } else if (isProcessing && isConnected && conversationId) {
                e.preventDefault();
                stopResearch();
                textareaRef.current?.focus();
            }
        };

        window.addEventListener('keydown', handleEscape);
        return () => window.removeEventListener('keydown', handleEscape);
    }, [findRequest, closeFind, isProcessing, isConnected, conversationId, stopResearch]);

    // Cmd/Ctrl+F opens find in page, or refocuses it when already open
    useEffect(() => {
        const handleFindShortcut = (e: KeyboardEvent) => {
            if (e.key === 'f' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                openFind();
            }
        };

        window.addEventListener('keydown', handleFindShortcut);
        return () => window.removeEventListener('keydown', handleFindShortcut);
    }, [openFind]);

    useEffect(() => {
        if (!pendingFind) return;
        if (pendingFind.conversationId !== conversationId) {
            setPendingFind(null);
        } else if (messages.length > 0) {
            setPendingFind(null);
            openFind(pendingFind.query);
        }
    }, [pendingFind, conversationId, messages.length, openFind]);

    // Global Cmd/Ctrl+R listener for page reload in desktop app
    useEffect(() => {
        if (!isTauri()) return;
        const handleReload = (e: KeyboardEvent) => {
            if (e.key === 'r' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                window.location.reload();
            }
        };
        window.addEventListener('keydown', handleReload);
        return () => window.removeEventListener('keydown', handleReload);
    }, []);

    // ===== API Functions =====

    const fetchConversations = async () => {
        try {
            const modelSeqAtRequest = new Map(conversationModelChangeSeq.current);
            const res = await apiFetch('/api/conversations');
            if (res.ok) {
                const data = await res.json();
                const nextConversations = data.conversations as ConversationSummary[];
                for (const conversation of nextConversations) {
                    cacheConversationModelFromServer(
                        conversation.id,
                        conversation.chatModelId ?? null,
                        modelSeqAtRequest.get(conversation.id) ?? 0,
                    );
                }
                setConversations(nextConversations);
                syncSelectedModelForConversation(conversationIdRef.current);
            }
        } catch (e) {
            console.error("Failed to fetch conversations", e);
        }
    };

    const fetchAutomationConfirmations = async () => {
        try {
            const res = await apiFetch('/api/automations/confirmations/pending');
            if (res.ok) {
                const data = await res.json();
                const newConfirmations: AutomationPendingConfirmation[] = data.confirmations || [];

                // A confirmation from a routine this client is watching already announced
                // itself live, so the poll finding it again is not news.
                const announcedLive = new Set<string>();
                for (const queue of pendingConfirmationsRef.current.values()) {
                    for (const item of queue) announcedLive.add(item.request.requestId);
                }

                // Notify for any new confirmations that weren't in the previous state
                setAutomationConfirmations(prev => {
                    const prevIds = new Set(prev.map(c => c.id));
                    for (const confirmation of newConfirmations) {
                        if (!prevIds.has(confirmation.id) && !announcedLive.has(confirmation.request.requestId)) {
                            // New confirmation - send OS notification with conversation ID for navigation
                            notifyConfirmationRequest(
                                confirmation.request,
                                confirmation.automationName || t('tasks.routine'),
                                confirmation.conversationId ?? undefined
                            );
                        }
                    }
                    return newConfirmations;
                });
            }
        } catch (e) {
            console.error("Failed to fetch automation confirmations", e);
        }
    };

    const fetchAuthStatus = async () => {
        try {
            const res = await apiFetch('/api/auth/status');
            if (res.ok) {
                const data = await res.json();
                setAuthStatus(data);
                authStatusRetryCountRef.current = 0;
                if (authStatusRetryTimeoutRef.current) {
                    clearTimeout(authStatusRetryTimeoutRef.current);
                    authStatusRetryTimeoutRef.current = null;
                }
            } else {
                // If auth status check fails, retry after a short delay
                console.error("Auth status check failed with status:", res.status);
                if (!authStatusRetryTimeoutRef.current) {
                    const delay = Math.min(1000 * (2 ** authStatusRetryCountRef.current), 8000);
                    authStatusRetryTimeoutRef.current = setTimeout(() => {
                        authStatusRetryTimeoutRef.current = null;
                        authStatusRetryCountRef.current += 1;
                        fetchAuthStatus();
                    }, delay);
                }
            }
        } catch (e) {
            // If we can't reach the server, retry after a short delay
            console.error("Failed to fetch auth status", e);
            if (!authStatusRetryTimeoutRef.current) {
                const delay = Math.min(1000 * (2 ** authStatusRetryCountRef.current), 8000);
                authStatusRetryTimeoutRef.current = setTimeout(() => {
                    authStatusRetryTimeoutRef.current = null;
                    authStatusRetryCountRef.current += 1;
                    fetchAuthStatus();
                }, delay);
            }
        }
    };

    const handleLogout = async () => {
        try {
            const res = await apiFetch('/api/auth/logout', { method: 'POST' });
            if (res.ok) {
                // Fetch auth status again - this will return authenticated: false
                // which will trigger the login page to show
                await fetchAuthStatus();
            }
        } catch (e) {
            console.error("Failed to logout", e);
        }
    };

    const respondToAutomationConfirmation = async (
        confirmationId: string,
        optionId: string,
        guidance?: string,
        attachments?: ConfirmationResponseAttachment[]
    ) => {
        if (!mayAnswer(optionId)) return;
        try {
            const body: {
                selectedOptionId: string;
                guidance?: string;
                attachments?: ConfirmationResponseAttachment[];
            } = { selectedOptionId: optionId };
            if (guidance) {
                body.guidance = guidance;
            }
            if (attachments && attachments.length > 0) {
                body.attachments = attachments;
            }
            const res = await apiFetch(`/api/automations/confirmations/${confirmationId}/respond`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...approvalHeaders() },
                body: JSON.stringify(body),
            });
            if (res.status === 403) approvalRefused('question');
            if (res.ok) {
                // Remove from local state
                setAutomationConfirmations(prev =>
                    prev.filter(c => c.id !== confirmationId)
                );
            }
        } catch (e) {
            console.error("Failed to respond to automation confirmation", e);
        }
    };

    const dismissAutomationConfirmation = (confirmationId: string) => {
        // Just remove from local state - doesn't actually respond
        setAutomationConfirmations(prev =>
            prev.filter(c => c.id !== confirmationId)
        );
    };

    const fetchHistory = async (id: string) => {
        try {
            const modelSeqAtRequest = conversationModelChangeSeq.current.get(id) ?? 0;
            historyLoadedConversationIdRef.current = null;
            const res = await apiFetch(`/api/chat/${id}/history?view=chat`);
            if (!res.ok) return;
            const data = await res.json();
            mergeHistory(id, buildChatHistory(data.history, count => t('thoughts.recalledMemories', { count })));
            historyLoadedConversationIdRef.current = id;

            // Sync model dropdown to conversation's model and cache it
            const chatModelId = typeof data.chatModelId === 'number' ? data.chatModelId : null;
            const appliedModel = cacheConversationModelFromServer(id, chatModelId, modelSeqAtRequest);
            if (appliedModel && conversationIdRef.current === id) {
                syncSelectedModelForConversation(id);
            }

            // Check if there's a pending query to send after history loaded
            sendPendingQueryForConversation(id);
        } catch (e) {
            console.error("Failed to fetch history", e);
        }
    };

    const copyConversationLink = (id: string) => {
        navigator.clipboard.writeText(conversationDeepLink(id));
    };

    const copyConversationChat = (id: string) => {
        if (!id || copyingConversationId) return;
        setCopyingConversationId(id);
        const blobPromise = apiFetch(`/api/conversations/${id}/export/atif`)
            .then(async (res) => {
                if (!res.ok) throw new Error(`Copy failed (${res.status})`);
                const atif = await res.json();
                const conv = conversations.find(c => c.id === id);
                const lines: string[] = [];
                if (conv?.title) lines.push(`# ${conv.title}`);
                for (const step of atif.steps ?? []) {
                    if (!step.message || (step.source !== 'user' && step.source !== 'agent')) continue;
                    const role = step.source === 'user' ? 'User' : 'Assistant';
                    lines.push(`## ${role}\n\n${step.message}`);
                }
                return new Blob([lines.join('\n\n---\n\n')], { type: 'text/plain' });
            })
            .catch((e) => {
                console.error('Failed to copy conversation', e);
                alert(e instanceof Error ? e.message : t('errors.failedToCopy'));
                return new Blob([''], { type: 'text/plain' });
            })
            .finally(() => setCopyingConversationId(null));
        navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
    };

    const copyConversationRaw = (id: string) => {
        if (!id || copyingConversationId) return;
        setCopyingConversationId(id);
        // Use ClipboardItem with a deferred blob to reserve clipboard access
        // synchronously during the user gesture, then fulfill after the fetch.
        const blobPromise = apiFetch(`/api/conversations/${id}/export/atif`)
            .then(async (res) => {
                if (!res.ok) {
                    const text = await res.text().catch(() => '');
                    throw new Error(text || `Copy failed (${res.status})`);
                }
                const text = await res.text();
                return new Blob([text], { type: 'text/plain' });
            })
            .catch((e) => {
                console.error('Failed to copy conversation', e);
                alert(e instanceof Error ? e.message : t('errors.failedToCopy'));
                return new Blob([''], { type: 'text/plain' });
            })
            .finally(() => setCopyingConversationId(null));
        navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
    };

    // ===== Chat Runtime (WebSocket via hook) =====

    const sendPendingQueryForConversation = useCallback((conversationId: string) => {
        const pendingQuery = pendingQueryAfterHistoryRef.current;
        if (!pendingQuery) return;
        // Use ref to avoid stale closure when called from async fetchHistory
        if (!isConnectedRef.current) return;
        const chatModelId = getChatModelIdForRun(conversationId);

        pendingQueryAfterHistoryRef.current = null;
        setCurrentPage('chat');
        setChatConversationId(conversationId);
        clearConfirmations(conversationId);

        sendWsMessage(pendingQuery, conversationId, { chatModelId });
    }, [sendWsMessage, setChatConversationId, clearConfirmations, getChatModelIdForRun]);

    useEffect(() => {
        if (!isConnected) return;
        const initialQuery = initialQueryRef.current;
        if (!initialQuery) return;
        initialQueryRef.current = null;

        const url = new URL(window.location.href);
        url.searchParams.delete('q');
        window.history.replaceState({}, '', url);

        const urlConversationId = new URLSearchParams(window.location.search).get('conversationId') || undefined;
        setCurrentPage('chat');

        if (urlConversationId) {
            pendingQueryAfterHistoryRef.current = initialQuery;
            if (historyLoadedConversationIdRef.current === urlConversationId) {
                sendPendingQueryForConversation(urlConversationId);
            }
            return;
        }

        clearConversation();
        awaitingConversationIdRef.current = true;
        sendWsMessage(initialQuery);
    }, [isConnected, clearConversation, sendWsMessage, sendPendingQueryForConversation]);

    useEffect(() => {
        if (!conversationId) return;
        if (!awaitingConversationIdRef.current) return;

        awaitingConversationIdRef.current = false;
        const queued = pendingNewConversationMessagesRef.current;
        pendingNewConversationMessagesRef.current = [];
        for (const qm of queued) {
            sendWsMessage(qm.message, conversationId, {
                clientMessageId: qm.clientMessageId,
                runId: qm.runId,
                optimistic: false,
                chatModelId: qm.chatModelId,
            });
        }
    }, [conversationId, sendWsMessage]);

    // ===== Conversation Actions =====

    // Derive active tasks from conversationStates for home page display
    // Delegated conversations are reached from the step that started them, not the
    // sidebar. The open one stays listed so navigating into it does not leave the
    // sidebar showing nothing for where you are.
    const sidebarConversations = conversations.filter(
        conv => !conv.parentConversationId || conv.id === conversationId,
    );

    const getActiveTasks = (): ActiveTask[] => {
        const activeTasks: ActiveTask[] = [];

        conversationStates.forEach((state, convId) => {
            const hasPendingConfirmation = (pendingConfirmations.get(convId)?.length ?? 0) > 0;
            if (state.isProcessing || state.isStopped || state.isCompleted || hasPendingConfirmation) {
                const conv = conversations.find(c => c.id === convId);
                // A delegated task belongs to the conversation that started it, and shows
                // there as a step. Home lists work the user began.
                if (conv?.parentConversationId) return;
                // Get latest user message from conversation messages or title
                const latestUserMessage = state.messages
                    .filter(m => m.role === 'user')
                    .pop()?.content || conv?.title || t('tasks.newTask');

                // Find the latest assistant message (streaming or finalized)
                const assistantMsg = state.messages.findLast(m => m.role === 'assistant');
                // Compute tool call categories for visual display
                const toolCategories: Partial<Record<ToolCategory, number>> = {};
                for (const t of assistantMsg?.thoughts?.filter(t => t.type === 'tool_call') || []) {
                    const cat = getToolCategory(t.toolName || '');
                    toolCategories[cat] = (toolCategories[cat] || 0) + 1;
                }

                // Determine status: pending confirmation takes precedence over processing
                const status = hasPendingConfirmation ? 'needs_input' as const
                    : state.isProcessing ? 'running' as const
                        : state.isCompleted ? 'completed' as const
                            : 'stopped' as const;

                // For completed tasks, show the final response instead of intermediate reasoning
                const reasoning = (status === 'completed' || status === 'stopped') && assistantMsg?.content
                    ? assistantMsg.content
                    : state.latestReasoning;

                activeTasks.push({
                    conversationId: convId,
                    title: latestUserMessage,
                    reasoning,
                    status,
                    toolCategories,
                    isPinned: conv?.isPinned,
                    onTogglePin: () => pinConversation(convId, !conv?.isPinned),
                });
            }
        });

        // Add pinned conversations that aren't already shown as active tasks
        const activeIds = new Set(activeTasks.map(t => t.conversationId));
        for (const conv of conversations) {
            if (conv.isPinned && !activeIds.has(conv.id)) {
                activeTasks.push({
                    conversationId: conv.id,
                    title: conv.title || t('tasks.untitled'),
                    reasoning: conv.preview || undefined,
                    status: 'pinned',
                    isPinned: true,
                    onTogglePin: () => pinConversation(conv.id, false),
                });
            }
        }

        return activeTasks;
    };

    const goToHomePage = () => {
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }
        conversationIdRef.current = undefined;

        setCurrentPage('home');
        clearConversation();

        // Update URL to root
        window.history.pushState({}, '', '/');
    };

    const goToSkillsPage = () => {
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }

        setCurrentPage('skills');
        clearConversation();

        // Update URL to /skills
        window.history.pushState({}, '', '/skills');
    };

    const goToAutomationsPage = () => {
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }

        setCurrentPage('automations');
        clearConversation();

        // Update URL to /automations
        window.history.pushState({}, '', '/automations');
    };

    const goToMcpToolsPage = () => {
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }

        setCurrentPage('mcp-tools');
        clearConversation();

        // Update URL to /tools
        window.history.pushState({}, '', '/tools');
    };

    const goToSettingsPage = (tab?: SettingsTab) => {
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }

        setCurrentPage('settings');
        setSettingsTab(tab);
        clearConversation();

        window.history.pushState({}, '', tab ? `/settings?tab=${tab}` : '/settings');
    };
    const goToBillingPage = () => goToSettingsPage('billing');
    const showBilling = !!authStatus?.authenticated && !authStatus.anonMode && !!authStatus.user?.isOrgAdmin;

    // Back and forward move between conversations and pages. Without this the URL
    // changes and the view does not, so leaving a conversation appears to do nothing.
    useEffect(() => {
        const restoreFromHistory = () => {
            const urlConversationId = new URLSearchParams(window.location.search).get('conversationId') || undefined;
            setCurrentPage(pageFromUrl());
            setSettingsTab(settingsTabFromUrl());

            if (urlConversationId === conversationIdRef.current) return;

            restoringFromHistoryRef.current = true;
            conversationIdRef.current = urlConversationId;
            if (urlConversationId) {
                setChatConversationId(urlConversationId);
                syncSelectedModelForConversation(urlConversationId);
            } else {
                clearConversation();
            }
        };

        window.addEventListener('popstate', restoreFromHistory);
        return () => window.removeEventListener('popstate', restoreFromHistory);
    }, [setChatConversationId, clearConversation, syncSelectedModelForConversation]);

    /**
     * `find` carries a conversation search into the conversation it opened; null closes any
     * find a previous search left open.
     */
    const selectConversation = (id: string, find?: string | null) => {
        setCurrentPage('chat');
        if (conversationId) {
            syncConversationState(conversationId, messages);
        }
        conversationIdRef.current = id;
        setChatConversationId(id);
        if (find) {
            setPendingFind({ query: find, conversationId: id });
        } else if (find === null) {
            setPendingFind(null);
            setFindRequest(null);
        }

        // Sync model dropdown from cached model ID immediately; history fetch will reconcile.
        syncSelectedModelForConversation(id);
    };
    // A context value that changes redraws every consumer straight through memo
    const navigateToConversation = useStableCallback(selectConversation);

    const startNewConversation = () => {
        conversationIdRef.current = undefined;
        awaitingConversationIdRef.current = false;
        pendingNewConversationMessagesRef.current = [];

        setCurrentPage('chat');
        clearConversation();
        syncSelectedModelForConversation(undefined);
    };

    // A new chat with a message drafted for the user to finish and send
    const draftNewConversation = (draft: string) => {
        startNewConversation();
        setInput(draft);
        scheduleTextareaFocus();
    };

    const renameConversation = async (id: string, title: string): Promise<boolean> => {
        try {
            const res = await apiFetch(`/api/conversations/${id}/title`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title }),
            });
            if (res.ok) {
                setConversations(prev => prev.map(c => c.id === id ? { ...c, title } : c));
                return true;
            }
        } catch (e) {
            console.error("Failed to rename conversation", e);
        }
        return false;
    };

    const pinConversation = async (id: string, isPinned: boolean) => {
        try {
            const res = await apiFetch(`/api/conversations/${id}/pin`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ isPinned }),
            });
            if (res.ok) {
                setConversations(prev => prev.map(c => c.id === id ? { ...c, isPinned } : c));
            }
        } catch (e) {
            console.error("Failed to pin conversation", e);
        }
    };

    const deleteConversation = async (id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        try {
            const res = await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
            if (res.ok) {
                setConversations(prev => prev.filter(c => c.id !== id));
                removeConversationState(id);
                if (conversationId === id) {
                    startNewConversation();
                }
            }
        } catch (e) {
            console.error("Failed to delete conversation", e);
        }
    };

    const deleteMessage = async (messageId: string, role: 'user' | 'assistant') => {
        if (!conversationId) return;

        try {
            const res = await apiFetch(`/api/conversations/${conversationId}/messages/${messageId}?role=${role}`, {
                method: 'DELETE'
            });
            if (res.ok) {
                // Remove messages from local state
                let next: Message[];
                if (role === 'user') {
                    // For user messages, also remove the following assistant message (if any)
                    const messageIndex = messages.findIndex(m => m.id === messageId);
                    if (messageIndex === -1) {
                        next = messages;
                    } else {
                        // Find the next assistant message after this user message
                        let endIndex = messageIndex;
                        for (let i = messageIndex + 1; i < messages.length; i++) {
                            if (messages[i]?.role === 'assistant') {
                                endIndex = i;
                                break;
                            }
                        }
                        // Remove from messageIndex to endIndex (inclusive)
                        next = [...messages.slice(0, messageIndex), ...messages.slice(endIndex + 1)];
                    }
                } else {
                    // For assistant messages, just remove that message
                    next = messages.filter(m => m.id !== messageId);
                }
                setChatMessages(next);
                syncConversationState(conversationId, next);
            } else {
                const data = await res.json();
                console.error("Failed to delete message:", data.error);
            }
        } catch (e) {
            console.error("Failed to delete message", e);
        }
    };

    /**
     * Rewind the conversation to just before a message, then ask it again with the
     * edited text. Everything the agent said after it is dropped, so the new answer
     * takes the place of the old one instead of landing at the end of the thread.
     * The rewrite falls back to the composer if the rewind fails, rather than vanishing.
     */
    const editMessage = async (messageId: string, text: string) => {
        if (!conversationId) return;

        const index = messages.findIndex(m => m.id === messageId);
        if (index === -1) return;

        // Rewinding with no way to send would drop the turn and the rewrite with it
        if (!isConnected) {
            setInput(text);
            return;
        }

        try {
            const res = await apiFetch(`/api/conversations/${conversationId}/messages/${messageId}?role=user&rewind=true`, {
                method: 'DELETE'
            });
            if (!res.ok) {
                const data = await res.json();
                console.error("Failed to rewind conversation:", data.error);
                setInput(text);
                return;
            }
        } catch (e) {
            console.error("Failed to rewind conversation", e);
            setInput(text);
            return;
        }

        const kept = messages.slice(0, index);
        setChatMessages(kept);
        syncConversationState(conversationId, kept);

        sendMessage(undefined, { text, attachedFiles: messages[index]?.attachedFiles });
    };

    /**
     * Branch the conversation into a copy of itself that stops just short of a message,
     * handing that message back to the composer. The same rewrite `editMessage` makes
     * in place, without disturbing the thread it came from.
     */
    const forkConversationFrom = async (messageId: string) => {
        if (!conversationId) return;

        const stepId = Number(messageId);
        if (!Number.isInteger(stepId)) return;
        const message = messages.find(m => m.id === messageId);
        const upToStepId = stepId - 1;

        // Nothing precedes the opening question, so a fork of it is just a fresh chat.
        if (upToStepId < 1) {
            startNewConversation();
            setInput(message?.content ?? '');
            return;
        }

        const sourceTitle = conversations.find(c => c.id === conversationId)?.title;
        try {
            const res = await apiFetch(`/api/conversations/${conversationId}/fork`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    upToStepId,
                    ...(sourceTitle && { title: t('messages.forkedTitle', { title: sourceTitle }) }),
                }),
            });
            const data = await res.json();
            if (!res.ok) {
                console.error("Failed to fork conversation:", data.error);
                return;
            }
            await fetchConversations();
            selectConversation(data.conversationId);
            setInput(message?.content ?? '');
        } catch (e) {
            console.error("Failed to fork conversation", e);
        }
    };

    // ===== Billing Actions =====

    const handleBillingDismiss = (messageId: string) => {
        const next = messages.filter(m => m.id !== messageId);
        setChatMessages(next);
        if (conversationId) syncConversationState(conversationId, next);
    };

    const handleBillingContinue = (messageId: string) => {
        // Remove the billing message and send a continue message to resume the task
        handleBillingDismiss(messageId);
        if (!conversationId || !isConnected) return;
        const clientMessageId = generateUUID();
        const runId = generateUUID();
        const continueMessage = t('common.continue');
        const chatModelId = getChatModelIdForRun(conversationId);
        addMessage({ id: clientMessageId, stableId: clientMessageId, role: 'user', content: continueMessage }, conversationId);
        startOptimisticRun(conversationId, runId, clientMessageId);
        sendWsMessage(continueMessage, conversationId, { clientMessageId, runId, optimistic: false, chatModelId });
    };

    // ===== Auth Actions =====

    const handleAuthDismiss = (messageId: string) => {
        const next = messages.filter(m => m.id !== messageId);
        setChatMessages(next);
        if (conversationId) syncConversationState(conversationId, next);
    };

    const handleAuthSignIn = async (messageId: string) => {
        handleAuthDismiss(messageId);
        // Log out to clear any stale tokens; this forces the LoginPage to render
        // so the user can complete a fresh sign-in flow.
        await handleLogout();
    };

    const handleRunErrorDismiss = (messageId: string) => {
        const next = messages.filter(m => m.id !== messageId);
        setChatMessages(next);
        if (conversationId) syncConversationState(conversationId, next);
    };

    // ===== Message Sending =====

    const getStagedConfirmationAttachments = (): ConfirmationResponseAttachment[] | undefined => {
        if (stagedFiles.length === 0) return undefined;
        return stagedFiles.map(file => ({
            path: file.filePath,
            name: file.fileName,
        }));
    };

    const sendConfirmationResponse = (
        convId: string,
        requestId: string,
        optionId: string,
        guidance?: string,
        attachments?: ConfirmationResponseAttachment[]
    ) => {
        const queue = pendingConfirmations.get(convId);
        const pendingConfirmation = queue?.find(c => c.request.requestId === requestId);
        if (!pendingConfirmation || !isConnected) return;
        const sent = respondToConfirmation(convId, pendingConfirmation.runId, requestId, optionId, guidance, attachments);
        if (sent) voiceCompanionRef.current?.onConfirmationResponded(requestId, convId);
    };

    const sendCurrentConfirmationResponse = (optionId: string, guidance?: string) => {
        if (!conversationId) return;
        // Check chat confirmations first
        const pending = pendingConfirmations.get(conversationId)?.[0];
        if (pending) {
            const attachments = (optionId === 'guidance' || pending.request.operation === 'ask_user')
                ? getStagedConfirmationAttachments()
                : undefined;
            const effectiveGuidance = optionId === 'guidance'
                && attachments
                && attachments.length > 0
                && !guidance?.trim()
                ? t('messages.pleaseLookAtFiles')
                : guidance;
            sendConfirmationResponse(conversationId, pending.request.requestId, optionId, effectiveGuidance, attachments);
            if (attachments && attachments.length > 0) clearFiles();
            return;
        }
        // Check automation confirmations for this conversation
        const autoConfirmation = automationConfirmations.find(c => c.conversationId === conversationId);
        if (autoConfirmation) {
            const attachments = optionId === 'guidance'
                ? getStagedConfirmationAttachments()
                : undefined;
            const effectiveGuidance = optionId === 'guidance'
                && attachments
                && attachments.length > 0
                && !guidance?.trim()
                ? t('messages.pleaseLookAtFiles')
                : guidance;
            respondToAutomationConfirmation(autoConfirmation.id, optionId, effectiveGuidance, attachments);
            if (attachments && attachments.length > 0) clearFiles();
        }
    };

    // Transform chat confirmation to standard format
    const toChatConfirmation = useCallback((convId: string, request: ConfirmationRequest, convTitle: string, isRoutine: boolean): PendingConfirmation => ({
        key: `chat-${convId}-${request.requestId}`,
        request,
        source: { type: 'chat', conversationId: convId, conversationTitle: convTitle, isRoutine },
    }), []);

    // Transform automation confirmation to standard format
    const toAutomationConfirmation = useCallback((confirmation: AutomationPendingConfirmation): PendingConfirmation => ({
        key: `automation-${confirmation.id}`,
        request: confirmation.request,
        source: {
            type: 'automation',
            confirmationId: confirmation.id,
            automationId: confirmation.automationId,
            automationName: confirmation.automationName,
            executionId: confirmation.executionId,
            conversationId: confirmation.conversationId,
        },
        expiresAt: confirmation.expiresAt,
    }), []);

    // Compute list of all pending confirmations
    const allConfirmations = useMemo((): PendingConfirmation[] => {
        const chatConfirmations: PendingConfirmation[] = [];
        // Flatten the queue: for each conversation, take all confirmations in the queue
        for (const [convId, queue] of pendingConfirmations.entries()) {
            const conv = conversations.find(c => c.id === convId);
            const convTitle = conv?.title || t('tasks.backgroundTask');
            for (const item of queue) {
                chatConfirmations.push(toChatConfirmation(convId, item.request, convTitle, !!conv?.isAutomation));
            }
        }
        // A routine's confirmation arrives live on its conversation and is polled for
        // separately, so the same request can show up twice. The live copy is answerable
        // over the open socket, so it wins.
        const liveRequestIds = new Set(chatConfirmations.map(c => c.request.requestId));
        const automationConfirmationsList = automationConfirmations
            .filter(c => !liveRequestIds.has(c.request.requestId))
            .map(toAutomationConfirmation);
        return [...chatConfirmations, ...automationConfirmationsList];
    }, [pendingConfirmations, automationConfirmations, conversations, toChatConfirmation, toAutomationConfirmation]);

    const sidebarPendingConfirmations = useMemo((): Map<string, ConfirmationRequest[]> => {
        const next = new Map<string, ConfirmationRequest[]>();
        for (const [convId, queue] of pendingConfirmations.entries()) {
            next.set(convId, queue.map(item => item.request));
        }
        return next;
    }, [pendingConfirmations]);

    // Confirmation response handler
    const handleConfirmationResponse = (confirmation: PendingConfirmation, optionId: string, guidance?: string) => {
        if (confirmation.source.type === 'chat') {
            sendConfirmationResponse(confirmation.source.conversationId, confirmation.request.requestId, optionId, guidance);
        } else {
            respondToAutomationConfirmation(confirmation.source.confirmationId, optionId, guidance);
        }
    };

    // Confirmation dismiss handler - removes specific confirmation from queue
    const handleConfirmationDismiss = (confirmation: PendingConfirmation) => {
        const { source } = confirmation;
        if (source.type === 'chat') {
            dismissConfirmation(source.conversationId, confirmation.request.requestId);
        } else {
            dismissAutomationConfirmation(source.confirmationId);
        }
    };

    const sendMessage = async (e?: React.FormEvent, options?: { text?: string; attachedFiles?: string[] }) => {
        e?.preventDefault();
        if (!isConnected) return;

        // Voice and message edits supply the text directly; typed sends read the composer.
        const isSupplied = options?.text !== undefined;
        const rawValue = options?.text ?? (textareaRef.current?.value ?? composerDraft.get());
        let messageText = rawValue.trim();
        const filePaths = isSupplied
            ? (options?.attachedFiles ?? [])
            : stagedFiles.map(f => f.filePath);
        const hasFiles = filePaths.length > 0;

        // Allow sending with only files (no text)
        if (!messageText && hasFiles) {
            messageText = t('messages.pleaseLookAtFiles');
        }
        if (!messageText) return;

        // Build the full message with file paths for the agent
        const fullMessage = messageText + formatAttachedFilesBlock(filePaths);
        const attachedFiles = hasFiles ? filePaths : undefined;

        // Don't clear the user's typed draft when the text came from elsewhere.
        if (!isSupplied) {
            setInput("");
            clearFiles();
        }

        if (conversationId) clearConfirmations(conversationId);

        const clientMessageId = generateUUID();
        const runId = generateUUID();
        // Show only the user's typed text in the UI (not the <attached_files> block)
        const userMsg: Message = { id: clientMessageId, stableId: clientMessageId, role: 'user', content: messageText, attachedFiles, createdAt: new Date().toISOString() };
        const chatModelId = getChatModelIdForRun(conversationId);

        setCurrentPage('chat');

        if (!conversationId && awaitingConversationIdRef.current) {
            addMessage(userMsg);
            startOptimisticRun(undefined, runId, clientMessageId);
            pendingNewConversationMessagesRef.current.push({ clientMessageId, runId, message: fullMessage, chatModelId });
            scheduleTextareaFocus();
            return;
        }

        if (!conversationId) {
            awaitingConversationIdRef.current = true;
        }
        // Add optimistic user message with clean text, then send full message to server
        addMessage(userMsg, conversationId);
        startOptimisticRun(conversationId, runId, clientMessageId);
        sendWsMessage(fullMessage, conversationId, { clientMessageId, runId, optimistic: false, chatModelId });
        scheduleTextareaFocus();
    };
    sendMessageRef.current = sendMessage;

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && !e.shiftKey && !IS_TOUCH) {
            e.preventDefault();
            sendMessage();
        }
    };

    // Send message as a new background task (Cmd/Ctrl+Enter)
    const sendAsBackgroundTask = () => {
        if (!isConnected) return;

        const rawValue = textareaRef.current?.value ?? composerDraft.get();
        let userMsg = rawValue.trim();
        const hasFiles = stagedFiles.length > 0;

        if (!userMsg && hasFiles) {
            userMsg = t('messages.pleaseLookAtFiles');
        }
        if (!userMsg) return;

        const fullMessage = userMsg + formatAttachedFilesBlock(stagedFiles.map(f => f.filePath));

        setInput("");
        clearFiles();

        // Store pending message to associate when conversation_created arrives
        const clientMessageId = generateUUID();
        const runId = generateUUID();
        pendingBackgroundMessageRef.current = { message: fullMessage, clientMessageId, runId };
        const chatModelId = getChatModelIdForRun(conversationId);

        // If we have a conversationId, fork it (includes chat history)
        // Otherwise, create a new conversation from scratch
        if (conversationId) {
            fork(fullMessage, conversationId, { clientMessageId, runId, chatModelId });
        } else {
            // No conversationId - create new conversation from scratch. Voice only follows the open one.
            sendWsMessage(fullMessage, undefined, { clientMessageId, runId, optimistic: false, chatModelId, voiceMode: false });
        }

        scheduleTextareaFocus();
    };

    // ===== Render =====

    // Handle successful login - refetch auth status and models
    const handleLoginSuccess = useCallback(async () => {
        await fetchAuthStatus();
        // Refetch models after a delay to allow server sync to complete
        setTimeout(() => refetchModels(), 3000);
    }, [refetchModels]);

    // Show loading state while fetching auth status
    // This prevents showing the home screen before we know if user needs to login
    if (authStatus === null) {
        return (
            <div className="app-wrapper">
                <div className="app-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
                    <div style={{ textAlign: 'center', color: 'var(--color-text-secondary)' }}>
                        Loading...
                    </div>
                </div>
            </div>
        );
    }

    // Show login page if not authenticated and not in anonymous mode
    if (!authStatus.authenticated && !authStatus.anonMode) {
        return <LoginPage onLoginSuccess={handleLoginSuccess} />;
    }

    return (
        <ConversationNavigationContext.Provider value={navigateToConversation}>
        <FileViewerContext.Provider value={openInViewer}>
        <ManageBillingContext.Provider value={showBilling ? goToBillingPage : null}>
        <ErrorBoundary>
            <div className="app-wrapper">
                <Sidebar
                    isOpen={sidebarOpen}
                    conversations={sidebarConversations}
                    conversationStates={conversationStates}
                    pendingConfirmations={sidebarPendingConfirmations}
                    currentConversationId={conversationId}
                    copyingConversationId={copyingConversationId}
                    currentPage={currentPage}
                    authStatus={authStatus}
                    userName={userName}
                    billingAlerts={billingAlerts}
                    onNewChat={startNewConversation}
                    onSelectConversation={selectConversation}
                    onDeleteConversation={deleteConversation}
                    onCopyConversationLink={copyConversationLink}
                    onCopyConversationChat={copyConversationChat}
                    onCopyConversationRaw={copyConversationRaw}
                    onRenameConversation={renameConversation}
                    onPinConversation={pinConversation}
                    onGoToSkills={goToSkillsPage}
                    onGoToAutomations={goToAutomationsPage}
                    onGoToMcpTools={goToMcpToolsPage}
                    onGoToSettings={() => goToSettingsPage()}
                    onGoHome={goToHomePage}
                    onLogout={handleLogout}
                    onClose={() => updateSidebarOpen(false)}
                    onExpand={() => updateSidebarOpen(true)}
                    onDismissAllBillingAlerts={() => setBillingAlerts([])}
                />

                <div className="app-container">
                    <Header
                        sidebarOpen={sidebarOpen}
                        onToggleSidebar={() => updateSidebarOpen(!sidebarOpen)}
                        onGoHome={goToHomePage}
                    />

                    <PullToRefresh onRefresh={() => window.location.reload()} />

                    {currentPage === 'home' && (
                        <HomePage
                            activeTasks={getActiveTasks()}
                            onSelectTask={selectConversation}
                            onClearFinished={() => {
                                for (const task of getActiveTasks()) {
                                    if (task.status === 'completed') clearCompleted(task.conversationId);
                                    else if (task.status === 'stopped') clearStopped(task.conversationId);
                                }
                            }}
                            userFirstName={userName?.split(' ')[0] ?? authStatus?.user?.name?.split(' ')[0]}
                            draft={composerDraft}
                        />
                    )}
                    {currentPage === 'skills' && (
                        <SkillsPage />
                    )}
                    {currentPage === 'automations' && (
                        <AutomationsPage
                            pendingConfirmations={automationConfirmations}
                            onConfirmationRespond={respondToAutomationConfirmation}
                            onConfirmationDismiss={dismissAutomationConfirmation}
                            onViewConversation={selectConversation}
                            onAskPipali={draftNewConversation}
                            onAutomationChanged={fetchConversations}
                        />
                    )}
                    {currentPage === 'mcp-tools' && (
                        <McpToolsPage />
                    )}
                    {currentPage === 'settings' && (
                        <SettingsPage
                            key={settingsTab}
                            onUserContextSaved={fetchUserName}
                            showBilling={showBilling}
                            accountEmail={authStatus.anonMode ? undefined : authStatus.user?.email}
                            initialTab={settingsTab}
                        />
                    )}
                    {currentPage === 'chat' && (
                        <div className={`chat-split${viewerPath ? ' has-viewer' : ''}`}>
                            <ErrorBoundary>
                                <MessageList messages={messages} conversationId={conversationId} onDeleteMessage={deleteMessage} onEditMessage={editMessage} onForkConversation={forkConversationFrom} onBillingContinue={handleBillingContinue} onBillingDismiss={handleBillingDismiss} onAuthSignIn={handleAuthSignIn} onAuthDismiss={handleAuthDismiss} onRunErrorDismiss={handleRunErrorDismiss} userFirstName={userName?.split(' ')[0] ?? authStatus?.user?.name?.split(' ')[0]} draft={composerDraft} isProcessing={isProcessing} activeRunId={activeRunId} zoom={mainViewZoom} />
                            </ErrorBoundary>
                            {viewer && (
                                <ErrorBoundary>
                                    {/* Keyed so a new file starts from loading instead of rendering the last file's text under its kind */}
                                    <FileViewerPanel key={viewer.path} request={viewer} revision={viewerRevision} onClose={() => setViewer(null)} />
                                </ErrorBoundary>
                            )}
                        </div>
                    )}

                    <InputArea
                        draft={composerDraft}
                        onSubmit={sendMessage}
                        onKeyDown={handleKeyDown}
                        isConnected={isConnected}
                        isProcessing={isProcessing}
                        isStopped={isStopped}
                        conversationId={conversationId}
                        onStop={stopResearch}
                        pendingConfirmation={conversationId
                            ? (pendingConfirmations.get(conversationId)?.[0]?.request
                                ?? automationConfirmations.find(c => c.conversationId === conversationId)?.request)
                            : undefined}
                        onConfirmationRespond={sendCurrentConfirmationResponse}
                        textareaRef={textareaRef}
                        onBackgroundSend={sendAsBackgroundTask}
                        stagedFiles={stagedFiles}
                        isDragging={isDragging}
                        onRemoveFile={removeFile}
                        onPasteFiles={uploadFiles}
                        onPickFiles={pickAndStageFiles}
                        voiceSupported={voice.supported && voiceFeatureEnabled}
                        voiceMode={voiceMode}
                        voiceStatus={voice.status}
                        voiceTranscript={voice.liveTranscript}
                        onVoiceEnable={enableVoice}
                        onVoiceModeChange={selectVoiceMode}
                        onVoiceTap={voice.handleTap}
                        models={models}
                        selectedModel={selectedModel}
                        showModelDropdown={showModelDropdown}
                        setShowModelDropdown={setShowModelDropdown}
                        onSelectModel={(model) => {
                            if (conversationId) {
                                const targetConversationId = conversationId;
                                const pickSeq = (conversationModelChangeSeq.current.get(targetConversationId) ?? 0) + 1;
                                conversationModelChangeSeq.current.set(targetConversationId, pickSeq);
                                setSelectedModel(model);
                                setShowModelDropdown(false);
                                conversationModelIds.current.set(targetConversationId, model.id);
                                setConversations(prev => prev.map(c => c.id === targetConversationId ? { ...c, chatModelId: model.id } : c));
                                apiFetch(`/api/conversations/${targetConversationId}/model`, {
                                    method: 'PUT',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ chatModelId: model.id }),
                                }).then(res => {
                                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                                }).catch((e) => {
                                    console.error("Failed to update conversation model", e);
                                    if (conversationModelChangeSeq.current.get(targetConversationId) !== pickSeq) return;
                                    if (conversationIdRef.current === targetConversationId) {
                                        void fetchHistory(targetConversationId);
                                    } else {
                                        void fetchConversations();
                                    }
                                });
                            } else {
                                selectModel(model);
                            }
                        }}
                    />
                </div>

                <ToastContainer
                    confirmations={allConfirmations}
                    currentConversationId={conversationId}
                    onRespond={handleConfirmationResponse}
                    onDismiss={handleConfirmationDismiss}
                    onNavigateToConversation={selectConversation}
                    onNavigateToAutomations={goToAutomationsPage}
                />


                {findRequest && (
                    <FindInPage
                        request={findRequest}
                        contentKey={currentPage === 'chat' ? messages : currentPage}
                        onClose={closeFind}
                    />
                )}

                <ApproveBrowserDialog />
            </div>
        </ErrorBoundary>
        </ManageBillingContext.Provider>
        </FileViewerContext.Provider>
        </ConversationNavigationContext.Provider>
    );
};

// Export for use in Tauri wrapper
export default App;

// Direct render for web mode only (skip in Tauri - main.tsx handles rendering with SidecarProvider)
if (typeof window !== 'undefined' && document.getElementById("root") && !('__TAURI_INTERNALS__' in window)) {
    const root = createRoot(document.getElementById("root")!);
    root.render(<App />);
}
