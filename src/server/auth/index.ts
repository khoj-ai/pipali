/**
 * Platform Authentication Module
 *
 * Handles authentication with the Pipali Platform for the local app.
 * Stores tokens in the local PGlite database and provides functions
 * to check auth status, get tokens, and refresh tokens.
 */

import { db } from '../db';
import { PlatformAuth, User, AiModelApi, ChatModel, UserChatModel, Conversation, Automation, WebSearchProvider, WebScraper } from '../db/schema';
import { and, eq, desc } from 'drizzle-orm';
import { PLATFORM_AUTO_MODEL, PLATFORM_TIER_MODELS, type PlatformModelTier } from '../../shared';
import type { AuthTokens, PlatformUserInfo, PlatformAuthCapabilities } from './types';
import { getClientHeaders } from '../http/client-info';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'auth' });

// Module state
let platformUrl: string = process.env.PIPALI_PLATFORM_URL || 'https://platform.pipali.ai';
let anonMode: boolean = false;

// Mutex for token refresh to prevent race conditions
// When multiple requests detect an expired token simultaneously, only one should refresh
let refreshPromise: Promise<string | null> | null = null;

/**
 * Configure the auth module
 */
export function configureAuth(config: { platformUrl?: string; anonMode?: boolean }) {
    if (config.platformUrl) {
        platformUrl = config.platformUrl;
    }
    if (config.anonMode !== undefined) {
        anonMode = config.anonMode;
    }
}

/**
 * Get the configured platform URL
 */
export function getPlatformUrl(): string {
    return platformUrl;
}

/**
 * The platform's dashboard: pipali.ai for the hosted platform's API at platform.pipali.ai,
 * else the platform URL itself
 */
export function getPlatformFrontendUrl(): string {
    try {
        const parsed = new URL(platformUrl);
        if (parsed.hostname === 'platform.pipali.ai') {
            parsed.hostname = 'pipali.ai';
            return parsed.origin;
        }
    } catch { /* use the platform URL */ }
    return platformUrl;
}

/**
 * Check if running in anonymous mode
 */
export function isAnonMode(): boolean {
    return anonMode;
}

/**
 * Get a valid access token, refreshing if expired
 * This is the main entry point for getting a token to use with platform APIs
 */
export async function getValidAccessToken(): Promise<string | null> {
    const tokens = await getStoredTokens();
    if (!tokens) {
        return null;
    }

    // Check if access token is expired or about to expire (within 1 minute)
    const expiryBuffer = 60 * 1000; // 1 minute
    if (tokens.expiresAt && tokens.expiresAt.getTime() - expiryBuffer < Date.now()) {
        log.info('Access token expired or expiring soon, refreshing...');
        const newToken = await refreshAccessToken();
        if (newToken) {
            // Update all platform providers with the new token
            await updatePlatformProviderTokens(newToken);
            return newToken;
        }
        return null;
    }

    return tokens.accessToken;
}

/**
 * Update all platform provider API keys with a new access token
 */
async function updatePlatformProviderTokens(newToken: string): Promise<void> {
    try {
        // Update AI provider
        await db
            .update(AiModelApi)
            .set({ apiKey: newToken, updatedAt: new Date() })
            .where(eq(AiModelApi.kind, 'platform'));

        // Update web search provider
        await db
            .update(WebSearchProvider)
            .set({ apiKey: newToken, updatedAt: new Date() })
            .where(eq(WebSearchProvider.type, 'platform'));

        // Update web scraper
        await db
            .update(WebScraper)
            .set({ apiKey: newToken, updatedAt: new Date() })
            .where(eq(WebScraper.type, 'platform'));

        log.info('Updated platform provider tokens');
    } catch (error) {
        log.error({ err: error }, 'Failed to update platform provider tokens');
    }
}

/**
 * Check if the user is authenticated with the platform
 */
export async function isAuthenticated(): Promise<boolean> {
    if (anonMode) {
        return false; // In anon mode, always use local keys
    }

    const tokens = await getStoredTokens();
    if (!tokens) {
        return false;
    }

    // Check if access token is expired
    if (tokens.expiresAt && tokens.expiresAt < new Date()) {
        // Try to refresh
        const refreshed = await refreshAccessToken();
        return refreshed !== null;
    }

    return true;
}

/**
 * Get stored authentication tokens
 */
export async function getStoredTokens(): Promise<AuthTokens | null> {
    try {
        // Get the default user
        const [user] = await db.select().from(User).limit(1);
        if (!user) {
            return null;
        }

        // Get the most recent platform auth for this user
        const [auth] = await db
            .select()
            .from(PlatformAuth)
            .where(eq(PlatformAuth.userId, user.id))
            .orderBy(desc(PlatformAuth.updatedAt))
            .limit(1);

        if (!auth) {
            return null;
        }

        return {
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            expiresAt: auth.expiresAt || undefined,
        };
    } catch (error) {
        log.error({ err: error }, 'Failed to get stored tokens');
        return null;
    }
}

/**
 * Get the last known platform display name from stored auth
 */
export async function getStoredPlatformName(): Promise<string | null> {
    try {
        const [user] = await db.select().from(User).limit(1);
        if (!user) return null;

        const [auth] = await db
            .select({ platformName: PlatformAuth.platformName })
            .from(PlatformAuth)
            .where(eq(PlatformAuth.userId, user.id))
            .limit(1);

        return auth?.platformName ?? null;
    } catch (error) {
        log.error({ err: error }, 'Failed to get stored platform name');
        return null;
    }
}

/**
 * Update the stored platform display name
 */
export async function updateStoredPlatformName(name: string): Promise<void> {
    try {
        const [user] = await db.select().from(User).limit(1);
        if (!user) return;

        await db
            .update(PlatformAuth)
            .set({ platformName: name, updatedAt: new Date() })
            .where(eq(PlatformAuth.userId, user.id));
    } catch (error) {
        log.error({ err: error }, 'Failed to update stored platform name');
    }
}

/**
 * Store authentication tokens
 */
export async function storeTokens(
    tokens: AuthTokens,
    userInfo?: { platformUserId?: string; platformEmail?: string }
): Promise<void> {
    try {
        // Get the default user
        const [user] = await db.select().from(User).limit(1);
        if (!user) {
            throw new Error('No user found');
        }

        // Check if we already have a platform auth record
        const [existing] = await db
            .select()
            .from(PlatformAuth)
            .where(eq(PlatformAuth.userId, user.id))
            .limit(1);

        if (existing) {
            // Update existing record
            await db
                .update(PlatformAuth)
                .set({
                    accessToken: tokens.accessToken,
                    refreshToken: tokens.refreshToken,
                    expiresAt: tokens.expiresAt,
                    platformUserId: userInfo?.platformUserId || existing.platformUserId,
                    platformEmail: userInfo?.platformEmail || existing.platformEmail,
                    platformUrl: platformUrl,
                    updatedAt: new Date(),
                })
                .where(eq(PlatformAuth.id, existing.id));
        } else {
            // Create new record
            await db.insert(PlatformAuth).values({
                userId: user.id,
                accessToken: tokens.accessToken,
                refreshToken: tokens.refreshToken,
                expiresAt: tokens.expiresAt,
                platformUserId: userInfo?.platformUserId,
                platformEmail: userInfo?.platformEmail,
                platformUrl: platformUrl,
            });
        }

        log.info('Tokens stored successfully');
    } catch (error) {
        log.error({ err: error }, 'Failed to store tokens');
        throw error;
    }
}

/**
 * Clear stored authentication tokens (logout)
 */
export async function clearTokens(): Promise<void> {
    try {
        const [user] = await db.select().from(User).limit(1);
        if (!user) {
            return;
        }

        await db.delete(PlatformAuth).where(eq(PlatformAuth.userId, user.id));
        log.info('Tokens cleared');
    } catch (error) {
        log.error({ err: error }, 'Failed to clear tokens');
    }
}

/**
 * Refresh the access token using the refresh token
 * Returns the new access token or null if refresh failed
 *
 * Uses a mutex to prevent race conditions when multiple requests
 * try to refresh simultaneously (refresh tokens are single-use)
 */
export async function refreshAccessToken(): Promise<string | null> {
    // If a refresh is already in progress, wait for it instead of starting another
    if (refreshPromise) {
        log.debug('Token refresh already in progress, waiting...');
        return refreshPromise;
    }

    // Start the refresh and store the promise so concurrent calls can wait
    refreshPromise = doRefreshAccessToken();

    try {
        return await refreshPromise;
    } finally {
        // Clear the mutex after completion (success or failure)
        refreshPromise = null;
    }
}

/**
 * Internal function that performs the actual token refresh
 */
async function doRefreshAccessToken(): Promise<string | null> {
    const tokens = await getStoredTokens();
    if (!tokens) {
        return null;
    }

    try {
        log.info('Refreshing access token...');

        const response = await fetch(`${platformUrl}/auth/refresh`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                refreshToken: tokens.refreshToken,
            }),
        });

        if (!response.ok) {
            const errorText = await response.text();
            log.error({ status: response.status, error: errorText }, 'Token refresh failed');

            // If refresh fails, clear tokens (user needs to re-authenticate)
            if (response.status === 401) {
                await clearTokens();
            }
            return null;
        }

        const data = await response.json();

        // Calculate expiry (15 minutes from now for access token)
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

        // Store the new tokens
        await storeTokens({
            accessToken: data.accessToken,
            refreshToken: data.refreshToken,
            expiresAt,
        });

        log.info('Token refreshed successfully');
        return data.accessToken;
    } catch (error) {
        log.error({ err: error }, 'Token refresh error');
        return null;
    }
}

/**
 * Get user info from the platform
 */
export async function getPlatformUserInfo(): Promise<PlatformUserInfo | null> {
    const tokens = await getStoredTokens();
    if (!tokens) {
        return null;
    }

    try {
        const response = await fetch(`${platformUrl}/auth/me`, {
            headers: {
                Authorization: `Bearer ${tokens.accessToken}`,
            },
        });

        if (!response.ok) {
            if (response.status === 401) {
                // Token expired, try refresh
                const newToken = await refreshAccessToken();
                if (newToken) {
                    return getPlatformUserInfo(); // Retry with new token
                }
            }
            return null;
        }

        const data = await response.json();
        return {
            id: data.user.id,
            email: data.user.email,
            name: data.user.name,
            profilePictureUrl: data.user.profilePictureUrl ?? null,
            isServerOwner: data.user.isServerOwner,
            isOrgAdmin: data.organizations?.find((org: { isActive: boolean }) => org.isActive)?.role === 'admin',
        };
    } catch (error) {
        log.error({ err: error }, 'Failed to get user info');
        return null;
    }
}

/**
 * Pair each platform model with the synced row it updates: the row with its key, else
 * one with its name. Keys pair first, so a renamed model keeps its own row. Returns
 * the paired rows by model index, and the rows no model claimed.
 */
export function matchPlatformModels<Row extends { name: string; platformKey: string | null }>(
    rows: Row[],
    models: { id: string; key?: string }[],
): { matches: (Row | undefined)[]; unmatched: Row[] } {
    const unmatched = [...rows];
    const claim = (isMatch: (row: Row) => boolean) => {
        const index = unmatched.findIndex(isMatch);
        return index >= 0 ? unmatched.splice(index, 1)[0] : undefined;
    };
    const matches = models.map(model => model.key === undefined ? undefined : claim(row => row.platformKey === model.key));
    models.forEach((model, i) => { matches[i] ??= claim(row => row.name === model.id); });
    return { matches, unmatched };
}

/**
 * Where selections of a retired platform model of each tier move, the first listed
 * entry taking them. Flagship ones prefer Auto, which picks a model for each new
 * conversation. Balanced and lite ones stay on the cheaper, faster tier picked.
 */
const RETIRED_MODEL_SUCCESSORS: Record<PlatformModelTier, string[]> = {
    flagship: [PLATFORM_AUTO_MODEL, PLATFORM_TIER_MODELS.flagship],
    balanced: [PLATFORM_TIER_MODELS.balanced],
    lite: [PLATFORM_TIER_MODELS.lite],
};

/**
 * Sync platform models to the app's local database
 * This sets up Pipali Platform as an AI provider and adds available models
 */
export async function syncPlatformModels(): Promise<void> {
    const tokens = await getStoredTokens();
    if (!tokens) {
        log.debug('No tokens available, skipping platform model sync');
        return;
    }

    try {
        log.info('Syncing platform models...');

        // Fetch models from platform
        const modelsUrl = `${platformUrl}/models`;
        log.debug({ url: modelsUrl }, 'Fetching models from platform');

        const response = await fetch(modelsUrl, {
            headers: {
                ...getClientHeaders(), // The platform lists models by app version
                Authorization: `Bearer ${tokens.accessToken}`,
            },
        });

        if (!response.ok) {
            if (response.status === 401) {
                // Token expired, try refresh
                log.debug('Got 401, attempting token refresh...');
                const newToken = await refreshAccessToken();
                if (newToken) {
                    return syncPlatformModels(); // Retry
                }
            }
            const errorText = await response.text();
            log.error({ status: response.status, error: errorText.substring(0, 200) }, 'Failed to fetch platform models');
            return;
        }

        // Check content type before parsing
        const contentType = response.headers.get('content-type');
        if (!contentType?.includes('application/json')) {
            const text = await response.text();
            log.error({ contentType, response: text.substring(0, 200) }, 'Platform returned non-JSON response');
            return;
        }

        const data = await response.json();
        const listedModels = (data.models || []) as Array<{
            id: string;
            key?: string;
            name: string;
            modelType: 'openai' | 'anthropic' | 'google';
            visionEnabled: boolean;
            useResponsesApi: boolean;
            supportsToolSearch?: boolean;
            inputCostPerMillion: number;
            outputCostPerMillion: number;
            tier: 'flagship' | 'balanced' | 'lite' | null;
            tagline: string | null;
            costTier: '$' | '$$' | '$$$';
            recommended: boolean;
        }>;
        // Requests name a model by its id, so entries sharing one are one model here
        const platformModels = listedModels.filter((model, i) => listedModels.findIndex(m => m.id === model.id) === i);

        // Check if Pipali provider already exists
        const [existingProvider] = await db
            .select()
            .from(AiModelApi)
            .where(eq(AiModelApi.kind, 'platform'));

        let providerId: number;

        if (existingProvider) {
            providerId = existingProvider.id;
            // Update base URL if it has changed (e.g., platform URL was updated)
            const expectedBaseUrl = `${platformUrl}/openai/v1`;
            if (existingProvider.apiBaseUrl !== expectedBaseUrl) {
                log.info({ oldUrl: existingProvider.apiBaseUrl, newUrl: expectedBaseUrl }, 'Updating Pipali provider base URL');
                await db
                    .update(AiModelApi)
                    .set({ apiBaseUrl: expectedBaseUrl, updatedAt: new Date() })
                    .where(eq(AiModelApi.id, providerId));
            }
            log.debug('Pipali provider already exists');
        } else {
            // Create the Pipali provider
            // The API key will be the access token, and base URL is the platform URL
            const [newProvider] = await db.insert(AiModelApi).values({
                name: 'Pipali',
                kind: 'platform',
                apiKey: tokens.accessToken, // This will be refreshed when needed
                apiBaseUrl: `${platformUrl}/openai/v1`,
            }).returning();

            if (!newProvider) {
                log.error('Failed to create Pipali provider');
                return;
            }

            providerId = newProvider.id;
            log.info('Created Pipali provider');
        }

        // Get existing models for this provider
        const existingModels = await db
            .select()
            .from(ChatModel)
            .where(eq(ChatModel.aiModelApiId, providerId));

        // Add new models and update existing ones in place, so selections of them
        // survive. The platform returns models ordered by priority, so the array
        // index is the display order we persist for a stable, priority-sorted selector.
        const { matches, unmatched } = matchPlatformModels(existingModels, platformModels);
        const syncedIds = new Map<string, number>();
        let addedCount = 0;
        let updatedCount = 0;
        for (const [sortOrder, model] of platformModels.entries()) {
            const values = {
                name: model.id,
                platformKey: model.key ?? null,
                friendlyName: model.name || model.id,
                modelType: model.modelType,
                visionEnabled: model.visionEnabled,
                useResponsesApi: model.useResponsesApi,
                supportsToolSearch: model.supportsToolSearch ?? false,
                inputCostPerMillion: model.inputCostPerMillion ?? null,
                outputCostPerMillion: model.outputCostPerMillion ?? null,
                tier: model.tier,
                tagline: model.tagline,
                costTier: model.costTier,
                recommended: model.recommended,
                sortOrder,
            };
            const existingModel = matches[sortOrder];
            if (!existingModel) {
                const [added] = await db.insert(ChatModel).values({ ...values, aiModelApiId: providerId }).returning({ id: ChatModel.id });
                syncedIds.set(model.id, added!.id);
                addedCount++;
                continue;
            }
            syncedIds.set(model.id, existingModel.id);
            if (Object.entries(values).some(([field, value]) => existingModel[field as keyof typeof values] !== value)) {
                await db.update(ChatModel)
                    .set({ ...values, updatedAt: new Date() })
                    .where(eq(ChatModel.id, existingModel.id));
                updatedCount++;
            }
        }

        // Remove models that are no longer available on the platform. What used one
        // moves to its tier's successor. Without one, conversations and routines
        // follow the user's default, and a default selection is reset below.
        // Auto is listed under a tier only for display, so it has no successor.
        let removedCount = 0;
        for (const existingModel of unmatched) {
            const successorId = existingModel.tier && existingModel.name !== PLATFORM_AUTO_MODEL
                ? RETIRED_MODEL_SUCCESSORS[existingModel.tier].map(name => syncedIds.get(name)).find(id => id !== undefined)
                : undefined;
            await db.update(Conversation)
                .set({ chatModelId: successorId ?? null })
                .where(eq(Conversation.chatModelId, existingModel.id));
            await db.update(Automation)
                .set({ chatModelId: successorId ?? null })
                .where(eq(Automation.chatModelId, existingModel.id));
            if (successorId !== undefined) {
                await db.update(UserChatModel).set({ modelId: successorId }).where(eq(UserChatModel.modelId, existingModel.id));
            }
            await db.delete(ChatModel).where(eq(ChatModel.id, existingModel.id));
            removedCount++;
        }

        if (addedCount > 0 || removedCount > 0 || updatedCount > 0) {
            log.info({ added: addedCount, updated: updatedCount, removed: removedCount }, 'Platform models synced');
        } else {
            log.debug('Platform models already up to date');
        }

        // Set platform's default model as the user's default if they haven't chosen one yet
        const platformDefault = platformModels.find(m => m.recommended);
        if (platformDefault) {
            const [user] = await db.select().from(User).limit(1);
            if (user) {
                const [existingUserModel] = await db.select().from(UserChatModel).where(eq(UserChatModel.userId, user.id)).limit(1);
                if (!existingUserModel) {
                    const [defaultChatModel] = await db.select().from(ChatModel).where(and(eq(ChatModel.name, platformDefault.id), eq(ChatModel.aiModelApiId, providerId)));
                    if (defaultChatModel) {
                        await db.insert(UserChatModel).values({ userId: user.id, modelId: defaultChatModel.id });
                        log.info({ model: platformDefault.id }, 'Set platform default as user default model');
                    }
                }
            }
        }

        // Update the provider's API key with current access token
        await db
            .update(AiModelApi)
            .set({
                apiKey: tokens.accessToken,
                updatedAt: new Date(),
            })
            .where(eq(AiModelApi.id, providerId));

        log.info('Platform model sync complete');
    } catch (error) {
        log.error({ err: error }, 'Failed to sync platform models');
    }
}

/**
 * Sync platform web tools (web search and web scraper) to the app's local database
 * This sets up Pipali as a web search and web scraper provider
 * Platform tools are only used if the user hasn't configured local API keys
 */
export async function syncPlatformWebTools(): Promise<void> {
    const tokens = await getStoredTokens();
    if (!tokens) {
        log.debug('No tokens available, skipping platform web tools sync');
        return;
    }

    try {
        log.info('Syncing platform web tools...');

        // Check if platform web search provider already exists
        const [existingSearchProvider] = await db
            .select()
            .from(WebSearchProvider)
            .where(eq(WebSearchProvider.type, 'platform'));

        const expectedWebToolsBaseUrl = `${platformUrl}/tools`;

        if (existingSearchProvider) {
            // Update API key, base URL (if changed), and ensure it's enabled with low priority
            await db
                .update(WebSearchProvider)
                .set({
                    apiKey: tokens.accessToken,
                    apiBaseUrl: expectedWebToolsBaseUrl,
                    enabled: true,
                    priority: 100, // Low priority so local API keys are tried first
                    updatedAt: new Date(),
                })
                .where(eq(WebSearchProvider.id, existingSearchProvider.id));
            log.debug('Updated Pipali web search provider');
        } else {
            // Create the Pipali web search provider
            await db.insert(WebSearchProvider).values({
                name: 'Pipali',
                type: 'platform',
                apiKey: tokens.accessToken,
                apiBaseUrl: `${platformUrl}/tools`,
                priority: 100, // Low priority so local API keys are tried first
                enabled: true,
            });
            log.info('Created Pipali web search provider');
        }

        // Check if platform web scraper already exists
        const [existingScraper] = await db
            .select()
            .from(WebScraper)
            .where(eq(WebScraper.type, 'platform'));

        if (existingScraper) {
            // Update API key, base URL (if changed), and ensure it's enabled with low priority
            await db
                .update(WebScraper)
                .set({
                    apiKey: tokens.accessToken,
                    apiBaseUrl: expectedWebToolsBaseUrl,
                    enabled: true,
                    priority: 100, // Low priority so local API keys are tried first
                    updatedAt: new Date(),
                })
                .where(eq(WebScraper.id, existingScraper.id));
            log.debug('Updated Pipali web scraper');
        } else {
            // Create the Pipali web scraper
            await db.insert(WebScraper).values({
                name: 'Pipali',
                type: 'platform',
                apiKey: tokens.accessToken,
                apiBaseUrl: `${platformUrl}/tools`,
                priority: 100, // Low priority so local API keys are tried first
                enabled: true,
            });
            log.info('Created Pipali web scraper');
        }

        log.info('Platform web tools sync complete');
    } catch (error) {
        log.error({ err: error }, 'Failed to sync platform web tools');
    }
}

/**
 * Get authentication capabilities from the platform
 * Returns which auth methods (email, Google) are enabled on the platform
 */
export async function getPlatformAuthCapabilities(): Promise<PlatformAuthCapabilities> {
    try {
        const response = await fetch(`${platformUrl}/auth/config`);

        if (!response.ok) {
            log.warn({ status: response.status }, 'Failed to fetch platform auth config, defaulting to all enabled');
            return { emailEnabled: true, googleEnabled: true, newAccountOffer: null };
        }

        const data = await response.json();
        return {
            emailEnabled: data.emailEnabled ?? true,
            googleEnabled: data.googleEnabled ?? true,
            newAccountOffer: data.newAccountOffer ?? null,
        };
    } catch (error) {
        log.error({ err: error }, 'Failed to get platform auth capabilities');
        // Default to showing all auth methods if we can't reach the platform
        return { emailEnabled: true, googleEnabled: true, newAccountOffer: null };
    }
}

// Re-export types
export type { AuthTokens, PlatformUserInfo, OAuthFlowResult, AuthConfig, PlatformAuthCapabilities } from './types';
