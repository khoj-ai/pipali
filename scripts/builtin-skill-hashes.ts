#!/usr/bin/env bun
/**
 * Record the current version of each builtin skill in SHIPPED_SKILL_HASHES, which lists
 * the versions an install may have without the user having edited it.
 *
 * - Adds one hash per skill, of its files in the working tree, unless already listed
 * - Keeps every hash already listed, as users may still have those versions
 * - Never looks at git history, so versions between two runs are not listed
 *
 * Running it after each of two edits lists both versions. If the first never reached main,
 * no one has it installed, so delete its hash.
 *
 * Run after editing a builtin skill; skills.test.ts fails until you do.
 */

import path from 'path';
import { SHIPPED_SKILL_HASHES, hashSkillFiles, readSkillDirectory } from '../src/server/skills/builtin-versions';

const SKILLS_DIR = path.join(import.meta.dir, '..', 'src', 'server', 'skills');
const BUILTIN_DIR = path.join(SKILLS_DIR, 'builtin');
const VERSIONS_FILE = path.join(SKILLS_DIR, 'builtin-versions.ts');

const hashes = structuredClone(SHIPPED_SKILL_HASHES);
for await (const entry of new Bun.Glob('*/SKILL.md').scan({ cwd: BUILTIN_DIR })) {
    const skillName = path.dirname(entry);
    const hash = hashSkillFiles(await readSkillDirectory(path.join(BUILTIN_DIR, skillName)));
    const known = hashes[skillName] ??= [];
    if (known.includes(hash)) continue;
    known.push(hash);
    console.log(`  ${skillName}: added ${hash}`);
}

const literal = Object.entries(hashes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([skillName, list]) => `    '${skillName}': [\n${list.map(h => `        '${h}',`).join('\n')}\n    ],`)
    .join('\n');

const pattern = /export const SHIPPED_SKILL_HASHES: Record<string, string\[\]> = \{[\s\S]*?^\};/m;
const source = await Bun.file(VERSIONS_FILE).text();
if (!pattern.test(source)) throw new Error('Could not find SHIPPED_SKILL_HASHES to replace in builtin-versions.ts');
await Bun.write(VERSIONS_FILE, source.replace(pattern, `export const SHIPPED_SKILL_HASHES: Record<string, string[]> = {\n${literal}\n};`));
