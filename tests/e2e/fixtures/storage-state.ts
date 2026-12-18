/**
 * The browser state every spec starts from. Written by the global setup once the server
 * is up, since the approval token in it is issued by that server.
 */

import { mkdir, readFile, writeFile } from 'fs/promises';
import { dirname } from 'path';

export const STORAGE_STATE_PATH = '/tmp/pipali/pipali-test-storage-state.json';
const APPROVAL_TOKEN_KEY = 'pipali-approval-token';

export async function writeStorageState(origin: string, approvalToken: string): Promise<void> {
    await mkdir(dirname(STORAGE_STATE_PATH), { recursive: true });
    await writeFile(STORAGE_STATE_PATH, JSON.stringify({
        cookies: [],
        origins: [{
            origin,
            localStorage: [
                // The app ships with the sidebar collapsed to an icon rail; expand it so
                // specs can assert against the conversation list it contains.
                { name: 'pipali-sidebar-open', value: 'true' },
                // Without it the server takes no answer to a confirmation from this browser
                { name: APPROVAL_TOKEN_KEY, value: approvalToken },
            ],
        }],
    }));
}

/** The token the suite's browser was approved with, for a spec that calls the API as it. */
export async function readApprovalToken(): Promise<string> {
    const state = JSON.parse(await readFile(STORAGE_STATE_PATH, 'utf8'));
    return state.origins[0].localStorage.find((entry: { name: string }) => entry.name === APPROVAL_TOKEN_KEY).value;
}
