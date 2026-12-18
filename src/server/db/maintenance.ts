import { sql } from 'drizzle-orm';
import { db } from '.';
import { EMBEDDED_MAINTENANCE_MIGRATIONS, IS_COMPILED_BINARY } from '../embedded-assets';
import { createChildLogger } from '../logger';
import { getMigrationsFolder } from '../utils';

const log = createChildLogger({ component: 'db-maintenance' });

type MaintenanceMigration = { sql: string; tag: string };

async function readMaintenanceMigrations(): Promise<MaintenanceMigration[]> {
    if (IS_COMPILED_BINARY) {
        return EMBEDDED_MAINTENANCE_MIGRATIONS;
    }

    const maintenanceFolder = `${getMigrationsFolder()}/maintenance`;
    const journalPath = `${maintenanceFolder}/_journal.json`;
    const journalFile = Bun.file(journalPath);

    if (!await journalFile.exists()) {
        return [];
    }

    const journal = await journalFile.json();
    if (!journal?.entries || !Array.isArray(journal.entries)) {
        throw new Error(`Invalid maintenance migration journal at ${journalPath}`);
    }

    const migrations: MaintenanceMigration[] = [];
    for (const entry of journal.entries) {
        const migrationPath = `${maintenanceFolder}/${entry.tag}.sql`;
        const sqlText = await Bun.file(migrationPath).text();
        migrations.push({ tag: entry.tag, sql: sqlText });
    }

    return migrations;
}

async function ensureMaintenanceTable() {
    await db.execute(sql`
        CREATE TABLE IF NOT EXISTS app_maintenance (
            key text PRIMARY KEY,
            completed_at timestamp DEFAULT now() NOT NULL
        )
    `);
}

async function hasMaintenanceMarker(key: string): Promise<boolean> {
    const result = await db.execute(sql`
        SELECT EXISTS (
            SELECT 1
            FROM app_maintenance
            WHERE key = ${key}
        ) AS exists
    `);
    return Boolean((result.rows[0] as { exists?: boolean } | undefined)?.exists);
}

async function markMaintenanceComplete(key: string): Promise<void> {
    await db.execute(sql`
        INSERT INTO app_maintenance (key, completed_at)
        VALUES (${key}, now())
        ON CONFLICT (key) DO UPDATE SET completed_at = excluded.completed_at
    `);
}

export async function runMaintenanceMigrations() {
    const migrations = await readMaintenanceMigrations();
    if (migrations.length === 0) {
        return;
    }

    await ensureMaintenanceTable();

    for (const migration of migrations) {
        if (await hasMaintenanceMarker(migration.tag)) {
            continue;
        }

        log.info({ migration: migration.tag }, 'Running maintenance migration');
        try {
            const statements = migration.sql.split('--> statement-breakpoint');
            for (const statement of statements) {
                const trimmed = statement.trim();
                if (trimmed) {
                    await db.execute(sql.raw(trimmed));
                }
            }
            await markMaintenanceComplete(migration.tag);
            log.info({ migration: migration.tag }, 'Maintenance migration complete');
        } catch (error) {
            log.warn({ err: error, migration: migration.tag }, 'Maintenance migration failed; will retry on a future launch.');
        }
    }
}

/**
 * Gather the query planner's statistics for each table that has none or has grown by a tenth
 * since they were gathered, the point at which Postgres's autovacuum would. PGlite runs no
 * autovacuum, so without this the planner guesses at table sizes and value spreads.
 */
export async function refreshPlannerStatistics() {
    try {
        const { rows } = await db.execute<{ name: string }>(sql`
            SELECT c.relname AS name
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            CROSS JOIN LATERAL (SELECT pg_relation_size(c.oid) / current_setting('block_size')::int AS pages) size
            WHERE n.nspname = 'public' AND c.relkind = 'r'
              -- Plans over a few pages come out the same with or without statistics
              AND size.pages > 8
              AND (size.pages > c.relpages * 1.1
                   OR NOT EXISTS (SELECT 1 FROM pg_statistic s WHERE s.starelid = c.oid))
        `);
        if (rows.length === 0) return;

        const tables = rows.map(row => row.name);
        const started = performance.now();
        await db.execute(sql`ANALYZE ${sql.join(tables.map(table => sql.identifier(table)), sql`, `)}`);
        log.info({ tables, ms: Math.round(performance.now() - started) }, 'Refreshed planner statistics');
    } catch (error) {
        log.warn({ err: error }, 'Refreshing planner statistics failed; queries keep their current plans.');
    }
}
