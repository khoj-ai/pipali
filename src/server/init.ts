import OpenAI from 'openai';
import { db } from './db';
import { User, AiModelApi, ChatModel, Conversation, McpServer } from './db/schema';
import { eq } from 'drizzle-orm';
import { getDefaultUser } from './utils';
import { createChildLogger } from './logger';

const log = createChildLogger({ component: 'init' });

const defaultOpenAIModels = ['gpt-6.2-sol', 'gpt-6-luna'];

/** Seed a direct Open Responses provider and reconcile its models against the desired set */
async function setupChatModelProvider(providerName: string, apiKey: string, desiredModels: string[], apiBaseUrl?: string) {
    const baseUrl = apiBaseUrl ?? null;
    const [existingProvider] = await db.select().from(AiModelApi).where(eq(AiModelApi.name, providerName));

    let providerId: number;
    if (existingProvider) {
        if (existingProvider.apiKey !== apiKey || existingProvider.apiBaseUrl !== baseUrl) {
            await db.update(AiModelApi)
                .set({ apiKey, apiBaseUrl: baseUrl })
                .where(eq(AiModelApi.id, existingProvider.id));
            log.info(`🔄 Updated ${providerName} provider config.`);
        }
        providerId = existingProvider.id;
    } else {
        const [created] = await db.insert(AiModelApi).values({
            name: providerName,
            apiKey,
            apiBaseUrl: baseUrl,
        }).returning();
        if (!created) throw new Error(`Failed to create ${providerName} provider.`);
        providerId = created.id;
    }

    // Reconcile this provider's model list against the desired set
    const existingModels = await db.select().from(ChatModel).where(eq(ChatModel.aiModelApiId, providerId));
    const existing = new Set(existingModels.map(m => m.name));
    const desired = new Set(desiredModels);

    const toAdd = desiredModels.filter(name => !existing.has(name));
    for (const name of toAdd) {
        await db.insert(ChatModel).values({ name, friendlyName: name, modelType: 'openai', visionEnabled: true, aiModelApiId: providerId });
    }

    const toRemove = existingModels.filter(m => !desired.has(m.name));
    for (const model of toRemove) {
        // Drop conversation references first (FK is no-action); agent and UserChatModel rows cascade
        await db.update(Conversation).set({ chatModelId: null }).where(eq(Conversation.chatModelId, model.id));
        await db.delete(ChatModel).where(eq(ChatModel.id, model.id));
    }

    if (toAdd.length > 0 || toRemove.length > 0) {
        log.info(`🤖 ${providerName} models reconciled: +${toAdd.length} -${toRemove.length}.`);
    }
}

/**
 * Discover available models from an Open Responses server's /v1/models endpoint.
 * Returns null on failure so callers can skip reconcile instead of nuking existing rows.
 */
async function listOpenAICompatibleModels(apiKey: string, apiBaseUrl?: string): Promise<string[] | null> {
    try {
        const client = new OpenAI({ apiKey, baseURL: apiBaseUrl ?? undefined, timeout: 6_000 });
        const page = await client.models.list();
        return page.data.length > 0 ? page.data.map(m => m.id) : null;
    } catch (err) {
        log.warn({ err: (err as Error).message, apiBaseUrl }, 'Failed to list models from OpenAI-compatible endpoint');
        return null;
    }
}

export async function initializeDatabase() {
    // 1. Create default local user (used to associate all local state in the embedded DB)
    const defaultUserEmail = getDefaultUser().email;

    const [existingUser] = await db.select().from(User).where(eq(User.email, defaultUserEmail));

    if (!existingUser) {
        log.info(`👤 Creating default local user: ${defaultUserEmail}`);
        await db.insert(User).values({
            email: defaultUserEmail,
            username: defaultUserEmail,
        });
    }

    // 2. Reconcile the env-var-driven Open Responses provider (re-runs on each boot so changes propagate)
    if (process.env.OPENAI_API_KEY) {
        const explicit = process.env.OPENAI_MODELS?.split(',').map(m => m.trim()).filter(Boolean);
        // Precedence: OPENAI_MODELS > /v1/models discovery (custom endpoints only) > built-in defaults.
        // Discovery failure returns null and we skip reconcile so a transient outage doesn't wipe existing rows.
        let models: string[] | null;
        if (explicit?.length) {
            models = explicit;
        } else if (process.env.OPENAI_BASE_URL) {
            models = await listOpenAICompatibleModels(process.env.OPENAI_API_KEY, process.env.OPENAI_BASE_URL);
        } else {
            models = defaultOpenAIModels;
        }
        if (models) {
            await setupChatModelProvider('OpenAI', process.env.OPENAI_API_KEY, models, process.env.OPENAI_BASE_URL);
        } else {
            log.warn(`Skipping OpenAI provider reconcile: could not discover models from ${process.env.OPENAI_BASE_URL}. Set OPENAI_MODELS to override.`);
        }
    }

    // 3. Setup default MCP servers
    await setupDefaultMcpServers();

    log.info('📀 Database initialization complete.');
}

/**
 * Setup default MCP servers that come pre-installed.
 */
async function setupDefaultMcpServers(): Promise<void> {
    // Chrome Browser MCP - enables browser automation capabilities
    const chromeBrowserName = 'chrome-browser';
    const [existingChromeBrowser] = await db
        .select()
        .from(McpServer)
        .where(eq(McpServer.name, chromeBrowserName));

    if (!existingChromeBrowser) {
        await db.insert(McpServer).values({
            name: chromeBrowserName,
            description: 'Use to interact with pages that require login and/or UX interactions. Useful when normal webpage read, web search tools do not suffice.',
            transportType: 'stdio',
            path: 'chrome-devtools-mcp --autoConnect',
            confirmationMode: 'unsafe_only',
            enabled: true,
            enabledTools: [
                'click',
                'close_page',
                'drag',
                'evaluate_script',
                'evaluate_script_file',
                'fill',
                'fill_form',
                'handle_dialog',
                'hover',
                'list_pages',
                'navigate_page',
                'new_page',
                'press_key',
                'select_page',
                'take_screenshot',
                'take_snapshot',
                'upload_file',
                'wait_for',
            ],
        });
        log.info('🌐 Added Chrome Browser MCP server.');
    }
}
