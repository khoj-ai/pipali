/**
 * Playwright's `test`, with a `request` that carries the suite browser's approval the way
 * the app's own calls do. Without it the server takes a change to what Pipali may do,
 * such as adding an MCP server, as Pipali asking and puts it to the user.
 */

import { test as base } from '@playwright/test';
import { readApprovalToken } from './storage-state';
import { APPROVAL_TOKEN_HEADER } from '../../../src/shared';

export const test = base.extend({
    request: async ({ playwright, baseURL }, use) => {
        const context = await playwright.request.newContext({
            baseURL,
            extraHTTPHeaders: { [APPROVAL_TOKEN_HEADER]: await readApprovalToken() },
        });
        await use(context);
        await context.dispose();
    },
});

export { expect } from '@playwright/test';
