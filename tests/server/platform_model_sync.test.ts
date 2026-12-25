import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import path from 'path';
import journal from '../../drizzle/meta/_journal.json';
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

test.each([
    { listed: 'Auto', flagship: `(1, 'pipali:auto', 'flagship', 1), `, successor: 'pipali:auto' },
    { listed: 'no Flagship entry, as without Auto', flagship: '', successor: 'pipali:flagship' },
])('updating restores the choices an older app cleared when Flagship models were no longer listed, with $listed', async ({ flagship, successor }) => {
    const RESTORE = '0035_restore_dropped_flagship_choices';
    const db = new PGlite();
    const migrate = async (tag: string) => db.exec(await Bun.file(path.join(import.meta.dir, `../../drizzle/${tag}.sql`)).text());
    for (const { tag } of journal.entries.slice(0, journal.entries.findIndex(entry => entry.tag === RESTORE))) await migrate(tag);

    // The user's default is a Balanced model. 1/opus was a Flagship model, 2/local is their own
    await db.exec(`
        INSERT INTO "user" (id, password, username) VALUES (1, '', 'ada');
        INSERT INTO ai_model_api (id, name, kind, api_key) VALUES (1, 'Pipali', 'platform', ''), (2, 'Local', 'open_responses', '');
        INSERT INTO chat_model (id, name, tier, ai_model_api_id) VALUES ${flagship}(2, 'sonnet', 'balanced', 1);
        INSERT INTO user_chat_model (user_id, model_id) VALUES (1, 2);
    `);
    const insert = async (sql: string, values: unknown[]) => (await db.query<{ id: string }>(`${sql} RETURNING id`, values)).rows[0]!.id;
    const chat = async (title: string, replyModels: (string | null)[], { modelId = null as number | null, at = new Date() } = {}) => {
        const id = await insert(`INSERT INTO conversation (user_id, session_id, agent, title, chat_model_id) VALUES (1, '', '{"model_name": "opus"}', $1, $2)`, [title, modelId]);
        for (const [i, model] of replyModels.entries()) await db.query(`INSERT INTO conversation_step (conversation_id, step_id, source, timestamp, step) VALUES ($1, $2, 'agent', $3, $4)`, [id, i, at, { extra: { raw_output_model: model } }]);
        return id;
    };
    const routine = async (title: string, runModels: string[], at?: Date) => {
        const id = await chat(title, runModels, { at });
        const automationId = await insert(`INSERT INTO automation (user_id, name, prompt, conversation_id) VALUES (1, $1, '', $2)`, [title, id]);
        await db.query(`UPDATE conversation SET automation_id = $1 WHERE id = $2`, [automationId, id]);
    };
    await chat('on a Flagship model', ['1/opus']);
    await chat('switched to one after its last reply', ['1/sonnet']);
    await chat('on a model still listed', ['1/sonnet'], { modelId: 2 });
    await chat('on a local model', ['2/local']);
    await chat('with no model recorded, so maybe a local one', [null]);
    await routine('routine on a Flagship model, run on the default since', ['1/opus', '1/sonnet']);
    await routine('routine on the default', ['1/sonnet']);
    await routine('routine on the default, which was a Flagship model before', ['1/opus'], new Date('2026-01-01'));

    await migrate(RESTORE);

    const { rows } = await db.query<{ title: string; model: string | null }>(`
        SELECT c.title, m.name AS model FROM conversation c LEFT JOIN automation a ON a.id = c.automation_id
        LEFT JOIN chat_model m ON m.id = CASE WHEN a.id IS NULL THEN c.chat_model_id ELSE a.chat_model_id END
    `);
    expect(Object.fromEntries(rows.map(({ title, model }) => [title, model]))).toEqual({
        'on a Flagship model': successor,
        'switched to one after its last reply': successor,
        'on a model still listed': 'sonnet',
        'on a local model': null,
        'with no model recorded, so maybe a local one': null,
        'routine on a Flagship model, run on the default since': successor,
        'routine on the default': null,
        'routine on the default, which was a Flagship model before': null,
    });
    await db.close();
});
