/**
 * Global Setup for E2E Tests
 *
 * Starts the test server before all tests run.
 */

import type { FullConfig } from '@playwright/test';
import { TestServer, setGlobalTestServer } from './fixtures/test-server';
import { writeStorageState } from './fixtures/storage-state';

const TEST_PORT = 6466;

async function globalSetup(config: FullConfig): Promise<void> {
    console.log('\n[E2E Setup] Starting test server...');

    const server = new TestServer({
        port: TEST_PORT,
        host: '127.0.0.1',
    });

    await server.start();
    try {
        await writeStorageState(`http://127.0.0.1:${TEST_PORT}`, await server.approveBrowser());
    } catch (error) {
        // Teardown does not run when setup throws, and an orphaned server holds the port
        await server.stop();
        throw error;
    }

    // Store server instance for teardown
    setGlobalTestServer(server);

    // Export skills directory for tests to use
    // This is set as environment variable so tests can access it
    process.env.TEST_SKILLS_DIR = server.getSkillsDir();
    process.env.TEST_MEMORY_DIR = server.getMemoryDir();
    process.env.TEST_REQUEST_LOG = server.getRequestLogPath();

    console.log('[E2E Setup] Test server ready\n');
}

export default globalSetup;
