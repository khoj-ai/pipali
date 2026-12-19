/**
 * Test Server Fixture
 *
 * Manages the lifecycle of a test server instance for E2E tests.
 * Starts the server in test mode with mock LLM responses.
 * Uses Node.js child_process for compatibility with Playwright runner.
 */

import { spawn, type ChildProcess } from 'child_process';
import { mkdir, rm } from 'fs/promises';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import net from 'net';
import type { MockScenario } from './mock-llm';
import { APPROVAL_CODE_PARAM } from '../../../src/shared';

const APPROVAL_LINK = new RegExp(`[?&]${APPROVAL_CODE_PARAM}=([A-Z0-9]+)`);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface TestServerConfig {
    port: number;
    host?: string;
    mockScenarios?: MockScenario[];
}

export class TestServer {
    private process: ChildProcess | null = null;
    private port: number;
    private host: string;
    private dbPath: string;
    private skillsDir: string;
    private memoryDir: string;
    private backgroundLogDir: string;
    private logsDir: string;
    private requestLogPath: string;
    private mockScenarios: MockScenario[];
    private approvalCode: string | undefined;

    constructor(config: TestServerConfig) {
        this.port = config.port;
        this.host = config.host || '127.0.0.1';
        const testId = Date.now();
        this.dbPath = `/tmp/pipali/pipali-test-${testId}`;
        this.skillsDir = `/tmp/pipali/pipali-test-${testId}-skills`;
        this.memoryDir = `/tmp/pipali/pipali-test-${testId}-memory`;
        this.backgroundLogDir = `/tmp/pipali/pipali-test-${testId}-background`;
        this.logsDir = `/tmp/pipali/pipali-test-${testId}-logs`;
        this.requestLogPath = `/tmp/pipali/pipali-test-${testId}-requests.jsonl`;
        this.mockScenarios = config.mockScenarios || [];
    }

    /**
     * Get the memory directory for this test server
     */
    getMemoryDir(): string {
        return this.memoryDir;
    }

    /**
     * Get the file the mock LLM records each request's shape to
     */
    getRequestLogPath(): string {
        return this.requestLogPath;
    }

    /**
     * Get the skills directory for this test server
     */
    getSkillsDir(): string {
        return this.skillsDir;
    }

    async start(): Promise<void> {
        console.log(`[TestServer] Starting on ${this.host}:${this.port}...`);

        await assertPortFree(this.host, this.port);

        // Create isolated skills directory for testing
        await mkdir(this.skillsDir, { recursive: true });
        console.log(`[TestServer] Created test skills dir: ${this.skillsDir}`);

        // Set environment variables for the test server
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            PIPALI_PORT: String(this.port),
            PIPALI_HOST: this.host,
            POSTGRES_DB: this.dbPath,
            PIPALI_TEST_MODE: 'true',
            // Skip platform authentication for tests
            PIPALI_ANON_MODE: 'true',
            // Two stand-in models for the mock LLM to answer as, in place of any provider
            // the developer's env configures, so local runs see the same models as CI
            OPENAI_API_KEY: 'e2e-mock',
            OPENAI_MODELS: 'mock-model-a,mock-model-b',
            // Use isolated skills directory for testing
            PIPALI_SKILLS_DIR: this.skillsDir,
            // Keep the developer's real memories out of catalogues and recall
            PIPALI_MEMORY_DIR: this.memoryDir,
            // Keep background command logs out of the developer's real ~/.pipali
            PIPALI_BACKGROUND_LOG_DIR: this.backgroundLogDir,
            // Keep server logs out of the developer's real log directory
            PIPALI_LOGS_DIR: this.logsDir,
            // Let specs assert on the request the mock LLM was handed
            PIPALI_MOCK_REQUEST_LOG: this.requestLogPath,
            // Disable sandbox for e2e tests so confirmation dialogs work as expected
            PIPALI_SANDBOX_DISABLED: 'true',
            // A shell opened from the desktop app carries the Tauri bundle's resource
            // dir, whose pglite assets can be stale - always use node_modules' copies
            PIPALI_SERVER_RESOURCE_DIR: '',
        };

        // Pass mock scenarios if provided
        if (this.mockScenarios.length > 0) {
            env.PIPALI_MOCK_SCENARIOS = JSON.stringify(this.mockScenarios);
        }

        // Start the server with --preload to inject mock LLM before any modules load
        // The preload script sets globalThis.__pipaliTestMock which sendMessageToModel checks
        const preloadPath = resolve(__dirname, '../mock-preload.ts');
        this.process = spawn('bun', ['run', '--preload', preloadPath, 'src/server/index.ts'], {
            cwd: process.cwd(),
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
        });

        // Log server output for debugging
        this.process.stdout?.on('data', (data) => {
            this.approvalCode ??= data.toString().match(APPROVAL_LINK)?.[1];
            console.log(`[Server] ${data.toString().trim()}`);
        });

        this.process.stderr?.on('data', (data) => {
            console.error(`[Server Error] ${data.toString().trim()}`);
        });

        // Wait for server to be ready
        try {
            await this.waitForReady();
        } catch (error) {
            await this.stop();
            throw error;
        }
        console.log(`[TestServer] Ready on ${this.host}:${this.port}`);
    }

    /**
     * Approve a browser to answer the server's confirmations, the way a person running it
     * without the desktop app does: with the link it prints on starting.
     */
    async approveBrowser(): Promise<string> {
        // The link is printed as the server starts listening, and can trail its first reply
        for (let attempt = 0; attempt < 20 && !this.approvalCode; attempt++) {
            await new Promise((r) => setTimeout(r, 100));
        }
        if (!this.approvalCode) throw new Error('Test server printed no approval link');
        const response = await fetch(`http://${this.host}:${this.port}/api/approvers/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code: this.approvalCode }),
        });
        if (!response.ok) throw new Error(`Test server refused its approval code: ${response.status}`);
        return (await response.json() as { token: string }).token;
    }

    private async waitForReady(): Promise<void> {
        const maxAttempts = 60;
        const delay = 500;

        for (let i = 0; i < maxAttempts; i++) {
            try {
                const response = await fetch(`http://${this.host}:${this.port}/api/health`);
                if (response.ok) {
                    return;
                }
            } catch {
                // Server not ready yet
            }
            await new Promise((r) => setTimeout(r, delay));
        }
        throw new Error(`Test server failed to start after ${maxAttempts * delay}ms`);
    }

    async stop(): Promise<void> {
        if (this.process) {
            console.log('[TestServer] Stopping...');

            // Kill the process
            this.process.kill('SIGTERM');

            // Wait for process to exit
            await new Promise<void>((resolve) => {
                if (!this.process) {
                    resolve();
                    return;
                }
                this.process.on('exit', () => resolve());
                // Force kill after 5 seconds
                setTimeout(() => {
                    if (this.process && !this.process.killed) {
                        this.process.kill('SIGKILL');
                    }
                    resolve();
                }, 5000);
            });

            this.process = null;
            console.log('[TestServer] Stopped');
        }

        // Clean up test database and skills directory
        try {
            await rm(this.dbPath, { recursive: true, force: true });
            await rm(this.skillsDir, { recursive: true, force: true });
            await rm(this.memoryDir, { recursive: true, force: true });
            await rm(this.backgroundLogDir, { recursive: true, force: true });
            await rm(this.logsDir, { recursive: true, force: true });
            await rm(this.requestLogPath, { force: true });
            console.log('[TestServer] Cleaned up test database and skills directory');
        } catch {
            // Ignore cleanup errors
        }
    }

    getBaseUrl(): string {
        return `http://${this.host}:${this.port}`;
    }

    getPort(): number {
        return this.port;
    }
}

async function assertPortFree(host: string, port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', (err: NodeJS.ErrnoException) => {
            server.close();
            if (err.code === 'EADDRINUSE') {
                reject(new Error(`[TestServer] Port ${host}:${port} is already in use. Stop the existing server and re-run E2E tests.`));
                return;
            }
            reject(err);
        });
        server.listen(port, host, () => {
            server.close(() => resolve());
        });
    });
}

// Singleton instance for global setup/teardown
let globalTestServer: TestServer | null = null;

export function getGlobalTestServer(): TestServer | null {
    return globalTestServer;
}

export function setGlobalTestServer(server: TestServer | null): void {
    globalTestServer = server;
}
