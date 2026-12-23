/** Routes that pass a client's request on to the Pipali platform, with the app's own sign-in. */

import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getPlatformUrl } from '../auth';
import { PlatformApiError, PlatformAuthError, platformFetch } from '../http/platform-fetch';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'platform-relay' });

export async function callPlatform<T>(path: string, write?: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }): Promise<T> {
    const { data } = await platformFetch<T>(`${getPlatformUrl()}${path}`, write && {
        method: write.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(write.body),
    });
    return data;
}

/** Responds with the platform's own error message, or a general one if it can't be reached */
export function relayPlatformError(c: Context, err: unknown) {
    if (err instanceof PlatformApiError) return c.json({ error: err.detail }, err.status as ContentfulStatusCode);
    if (err instanceof PlatformAuthError) return c.json({ error: err.message, code: 'auth_error' }, 401);
    log.error({ err }, 'Request to the platform failed');
    return c.json({ error: 'Could not reach the Pipali platform' }, 502);
}
