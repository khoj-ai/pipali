/**
 * A tool asks the user through the run that called it. A run that hands it no way to ask
 * gets a no, so an entry point that forgets to pass one cannot end up acting unasked.
 */

import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { shellCommand } from '../../src/server/processor/actor/shell_command';
import { writeFile } from '../../src/server/processor/actor/write_file';
import { editFile } from '../../src/server/processor/actor/edit_file';
import { readFile } from '../../src/server/processor/actor/read_file';
import { grepFiles } from '../../src/server/processor/actor/grep_files';
import { readWebpage } from '../../src/server/processor/actor/read_webpage';
import { closeMcpClients, executeMcpTool, reconnectMcpServer } from '../../src/server/processor/mcp';
import { reloadSandboxConfig } from '../../src/server/sandbox';
import { McpServer, SandboxSettings } from '../../src/server/db/schema';
import { approvingContext } from './confirmation-context';

const REFUSED = 'no way to ask';
const SECRET = 'the-contents-nobody-approved-reading';

describe('a tool with no way to ask', () => {
    let dir: string;
    let existing: string;

    beforeAll(async () => {
        fs.mkdirSync('/tmp/pipali', { recursive: true });
        dir = fs.realpathSync(fs.mkdtempSync('/tmp/pipali/no-way-to-ask-'));
        existing = path.join(dir, 'notes.txt');
        fs.writeFileSync(existing, SECRET);

        const fixture = fileURLToPath(new URL('../fixtures/mcp-echo-server.ts', import.meta.url));
        const guardedServer = {
            id: 1,
            name: 'guarded',
            transportType: 'stdio',
            path: `"${process.execPath}" "${fixture}"`,
            authType: 'none',
            oauthStatus: 'not_connected',
            confirmationMode: 'always',
            enabled: true,
            enabledTools: null,
        };
        // The user protects this folder from both reading and writing
        const settings = {
            enabled: true,
            allowedWritePaths: [],
            deniedWritePaths: [dir],
            deniedReadPaths: [dir],
            allowedDomains: [],
            allowLocalBinding: true,
        };
        globalThis.__pipaliUnitDb = {
            select: (table) => {
                if (table === SandboxSettings) return { limit: async () => [settings] };
                return table === McpServer ? [guardedServer] : [];
            },
            update: () => Promise.resolve([]),
        };
        await reloadSandboxConfig();
        await reconnectMcpServer('guarded');
    });

    afterAll(async () => {
        await closeMcpClients();
        globalThis.__pipaliUnitDb = { select: () => ({ limit: async () => [] }) };
        await reloadSandboxConfig();
        globalThis.__pipaliUnitDb = undefined;
        for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
        fs.rmdirSync(dir);
    });

    test('does not run a command outside the sandbox', async () => {
        const marker = path.join(dir, 'ran');
        const args = { justification: 'test', command: `echo x > "${marker}"`, read_only: false, execution_mode: 'direct' as const, cwd: dir };

        expect((await shellCommand(args)).compiled).toContain(REFUSED);
        expect(fs.existsSync(marker)).toBe(false);

        // With a user to ask, who says yes, the same call runs
        await shellCommand(args, { confirmationContext: approvingContext() });
        expect(fs.existsSync(marker)).toBe(true);
    });

    test('does not write or edit where a write is asked about', async () => {
        const created = path.join(dir, 'created.txt');

        expect((await writeFile({ file_path: created, content: 'new' })).compiled).toContain(REFUSED);
        expect(fs.existsSync(created)).toBe(false);

        const edit = await editFile({ file_path: existing, old_string: SECRET, new_string: 'changed' });
        expect(edit.compiled).toContain(REFUSED);
        expect(fs.readFileSync(existing, 'utf-8')).toBe(SECRET);
    });

    test('does not read or search a protected path', async () => {
        const read = await readFile({ path: existing });
        expect(read.compiled).toContain(REFUSED);
        expect(read.compiled).not.toContain(SECRET);

        const search = await grepFiles({ pattern: 'contents', path: dir });
        expect(search.compiled).toContain(REFUSED);
        expect(search.compiled).not.toContain(SECRET);
    });

    test('does not fetch from this computer', async () => {
        const fetched = await readWebpage({ url: 'http://127.0.0.1:9/private', query: 'anything' });

        expect(fetched.compiled).toContain(REFUSED);
    });

    test('does not call an MCP tool whose server asks first', async () => {
        const args = { function: '() => 1', operation_type: 'unsafe' };

        expect(await executeMcpTool('guarded__evaluate_script', args)).toContain(REFUSED);

        const echoed = await executeMcpTool('guarded__evaluate_script', args, approvingContext());
        expect(JSON.parse(echoed as string)).toEqual({ function: '() => 1' });
    });
});
