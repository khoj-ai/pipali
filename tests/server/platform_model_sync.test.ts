import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { version } from '../../package.json';
import { matchPlatformModels, syncPlatformModels } from '../../src/server/auth';

const row = (id: number, name: string, platformKey: string | null) => ({ id, name, platformKey });

describe('matchPlatformModels', () => {
    test('keeps each synced row across renames, provider swaps and the first keyed sync', () => {
        const renamed = row(1, 'model-a', '1');
        const replaced = row(2, 'model-b', '2');
        const unkeyed = row(3, 'model-c', null);
        const retired = row(4, 'model-d', '4');

        const { matches, unmatched } = matchPlatformModels([renamed, replaced, unkeyed, retired], [
            { id: 'model-a-2', key: '1' }, // upgraded in place
            { id: 'model-b', key: '5' }, // served by a new provider's entry
            { id: 'model-c', key: '3' }, // synced before the platform sent keys
            { id: 'model-e', key: '6' }, // new
        ]);

        expect(matches).toEqual([renamed, replaced, unkeyed, undefined]);
        expect(unmatched).toEqual([retired]);
    });

    test('pairs keys before names, so a model renamed to a former name keeps its own row', () => {
        const upgraded = row(1, 'model-a', '1');

        const { matches } = matchPlatformModels([upgraded], [
            { id: 'model-a', key: '2' },
            { id: 'model-a-old', key: '1' },
        ]);

        expect(matches).toEqual([undefined, upgraded]);
    });
});

describe('syncPlatformModels', () => {
    afterEach(() => {
        globalThis.__pipaliUnitDb = undefined;
        mock.restore();
    });

    test('tells the platform the app version, which decides the models it lists', async () => {
        const rows = [{ id: 1, accessToken: 'token' }];
        globalThis.__pipaliUnitDb = { select: () => Object.assign(Promise.resolve(rows), { limit: async () => rows, orderBy: () => ({ limit: async () => rows }) }) };
        const request = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 503 }));

        await syncPlatformModels();

        expect(new Headers(request.mock.calls[0]![1]!.headers).get('User-Agent')).toStartWith(`Pipali/${version} `);
    });
});
