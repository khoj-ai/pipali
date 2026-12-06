/**
 * Pipali learns its own API from the OpenAPI document, so the document is read from
 * the live route table, and the introspect skill may only name endpoints it lists.
 */

import { describe, expect, test } from 'bun:test';
import path from 'path';
import api from '../../../src/server/routes/api';

const spec = await (await api.request('/api/openapi.json')).json() as {
    paths: Record<string, Record<string, { parameters?: unknown[]; requestBody?: { content: Record<string, { schema: unknown }> } }>>;
};

describe('the OpenAPI document', () => {
    test("describes a mounted router's request body and parameters", () => {
        const create = spec.paths['/api/automations']?.post;
        expect(create?.requestBody?.content['application/json']?.schema).toMatchObject({
            required: expect.arrayContaining(['name', 'prompt']),
            properties: { triggerConfig: expect.anything(), historyMode: expect.anything() },
        });

        expect(spec.paths['/api/automations/{id}/executions']?.get?.parameters).toEqual([
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: expect.objectContaining({ default: 20 }) },
        ]);
    });

    test('lists every endpoint the introspect skill names', async () => {
        const skillDir = path.join(import.meta.dir, '../../../src/server/skills/builtin/introspect');
        const skill = await Bun.file(path.join(skillDir, 'SKILL.md')).text()
            + await Bun.file(path.join(skillDir, 'references/api.md')).text();

        const anyParam = (endpoint: string) => endpoint.replace(/\{\w+\}|<\w+>|:\w+/g, '{}');
        const served = new Set(Object.entries(spec.paths).flatMap(([route, operations]) =>
            Object.keys(operations).map(method => anyParam(`${method.toUpperCase()} ${route}`))));
        const named = [...skill.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) `?(\/api\/[^\s`?]*)/g)]
            .map(([, method, route]) => anyParam(`${method} ${route}`));

        expect(named.length).toBeGreaterThan(10);
        expect(named.filter(endpoint => !served.has(endpoint))).toEqual([]);
    });
});
