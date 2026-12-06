import type { Hono } from 'hono';
import { zValidator as zodValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { version } from '../../../package.json';

type JsonSchema = z.core.JSONSchema.JSONSchema;
type Parameter = { name: string; in: 'path' | 'query'; required: boolean; schema: JsonSchema };
type Operation = { parameters?: Parameter[]; requestBody?: object };

const validatorSchemas = new WeakMap<Function, { target: string; schema: z.ZodType }>();

/** zValidator that records its schema, so the OpenAPI spec can describe the route it guards */
export const zValidator = ((...args: Parameters<typeof zodValidator>) => {
    const middleware = zodValidator(...args);
    validatorSchemas.set(middleware, { target: args[0], schema: args[1] as z.ZodType });
    return middleware;
}) as typeof zodValidator;

/**
 * OpenAPI document for every route the app serves, read from its live route table.
 * Paths and methods come from the router, request bodies and query parameters from
 * each route's validators, so the document cannot drift from the code.
 */
export function buildOpenApiSpec(app: Hono<any, any, any>) {
    const paths: Record<string, Record<string, Operation>> = {};

    for (const route of app.routes) {
        if (route.method === 'ALL') continue; // middleware
        const pathParams: string[] = [];
        const path = route.path.replace(/:(\w+)(\{[^}]*\})?/g, (_, name: string) => {
            pathParams.push(name);
            return `{${name}}`;
        });
        const operations = paths[path] ??= {};
        const operation = operations[route.method.toLowerCase()] ??= pathParams.length
            ? { parameters: pathParams.map(name => ({ name, in: 'path' as const, required: true, schema: { type: 'string' as const } })) }
            : {};

        const validator = validatorSchemas.get(route.handler);
        if (!validator) continue;
        const { $schema, ...schema }: JsonSchema = z.toJSONSchema(validator.schema, { io: 'input', unrepresentable: 'any' });
        if (validator.target === 'json') {
            operation.requestBody = { required: true, content: { 'application/json': { schema } } };
        } else if (validator.target === 'query') {
            const required = new Set(schema.required ?? []);
            operation.parameters = [
                ...operation.parameters ?? [],
                ...Object.entries(schema.properties ?? {}).map(([name, property]) =>
                    ({ name, in: 'query' as const, required: required.has(name), schema: property as JsonSchema })),
            ];
        }
    }

    return { openapi: '3.1.0', info: { title: 'Pipali API', version }, paths };
}
