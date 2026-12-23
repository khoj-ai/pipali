/**
 * Provenance of the builtin skills installed under ~/.pipali/skills
 *
 * A builtin skill lives in the user's directory, where they are free to edit it, so a
 * new release cannot simply overwrite it. Comparing against the version shipping today
 * only tells us the files differ - it cannot separate a user's edit from an older
 * release of our own.
 *
 * So every version we have shipped is recorded here. A skill hashing to one of them is
 * untouched, whichever release it came from, and can be refreshed. Anything else is the
 * user's own work and is left alone until they ask for it back.
 *
 * Editing a builtin skill means appending its new hash below. `skills.test.ts` fails
 * until you do, because a missing hash silently freezes every existing install.
 */

import path from 'path';
import { readdir } from 'fs/promises';

/** A skill's files, keyed by path relative to the skill directory */
export type SkillFiles = Map<string, Uint8Array>;

/**
 * Written into an installed skill by running it, never shipped by us.
 *
 * A skill whose scripts have been run must still hash as the version we shipped, or
 * using a skill would be enough to stop it ever being updated again.
 */
const GENERATED_NAMES = new Set([
    'node_modules',
    'bun.lock',
    'bun.lockb',
    'package-lock.json',
    '__pycache__',
    '.venv',
    '.DS_Store',
]);

export function isGeneratedSkillPath(relPath: string): boolean {
    return relPath.split(/[\\/]/).some(segment => GENERATED_NAMES.has(segment));
}

/**
 * Fingerprint of a skill: every path it holds and what each one contains.
 *
 * Paths and contents are folded in through separate digests, so no file's bytes can be
 * read as the next file's path.
 */
export function hashSkillFiles(files: SkillFiles): string {
    const hasher = new Bun.CryptoHasher('sha256');
    for (const relPath of [...files.keys()].sort()) {
        const content = new Bun.CryptoHasher('sha256').update(files.get(relPath)!).digest('hex');
        hasher.update(`${relPath.split(/[\\/]/).join('/')} ${content}\n`);
    }
    return hasher.digest('hex');
}

/**
 * Read a skill directory, skipping what the app generated inside it.
 *
 * Ignoring the generated paths is what lets an installed skill hash to the same value
 * as the one we shipped, after `bun install` has run in it.
 */
export async function readSkillDirectory(skillDir: string): Promise<SkillFiles> {
    const files: SkillFiles = new Map();

    const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
            const relPath = prefix ? path.join(prefix, entry.name) : entry.name;
            if (isGeneratedSkillPath(relPath)) continue;
            if (entry.isDirectory()) {
                await walk(path.join(dir, entry.name), relPath);
            } else if (entry.isFile()) {
                files.set(relPath, new Uint8Array(await Bun.file(path.join(dir, entry.name)).arrayBuffer()));
            }
        }
    };

    await walk(skillDir, '');
    return files;
}

/**
 * Hashes of every version of each builtin skill we have shipped, oldest first.
 *
 * They recognize an install made from any past release as ours. After editing a builtin
 * skill, `bun scripts/builtin-skill-hashes.ts` adds its new version.
 */
export const SHIPPED_SKILL_HASHES: Record<string, string[]> = {
    'document-creator': [
        'b2dcf13d02f0cad7250b5e59c784c37d23e27d83d77e77f1e4be5f4e12744d82',
        '812c931d368a669d28a861f6bb77870c845d0bfe5c9bfd681a88526c7c0b8daf',
        '46df65862f9a3eeea34f34e1c44def8a8dd0b503e052a6856d45371086311d9b',
        '9c138279bb01b818d1a5adcca31873483effcdf229b6ca3fcc34ac528954d5c5',
        '7d29babb2781fcb9aead0c204cae156eb4e35d1a45cd57d8902c819214ec1e32',
        'bcca529dbc1a01a58192f0b63ab9e5c08641681104c3af4e4263ba654af3e348',
    ],
    'introspect': [
        'd3e02831e09870c54897f8050824cd36943cd1494f203646f2673ba4103855a6',
        'f1e92ab6d69d84ab960cd3a717d6d895a2e7f4e97bd320d057565dacbee121ea',
        'dabefc077f315dfa9e52ea7e0b1e73532d42d7b34d924ec43a5e7b239268b479',
        'beb1f7292f7b834d609eabe874fcdffbeac59d2e37f66c2d60ffa961cb1a69e1',
        '07b2c518115477f95c52c35eb0c06be334116a7aafde798aa6f37845ec15ecd9',
        '82432b42114f10e6ed3fb227354ac7683d3e8eb2945c75387dd63dca91c97b94',
        '0e7af19ce036edc4b29a5da4797c721dec3c0b40d772798b584cdc581b5af37c',
        'd847288488093259b7761cb7085f27cf22b0439f343dcbe627bacf379b730cee',
        'f9b7a19e671c65a5237b4ef5d884ae9beb851456df71a32b9158fb79aca5fb1c',
        '42b8ae50fe2bc5e8a964ac16a9d5e0f968562e64c4a2e087c7de519312dbb0ec',
        'f1f465e8415aa1e0ce240123558b3415fcb0d95677363b921ed81974975d49b5',
        '5cbf308966510cb16b66c00f2e14f2da6fa635995eba407567aff3171c945abe',
        'c7e789d9cde24367727bce3bc5a346a11cae04a11371e35e69f38d9ec39fa214',
        '6ffc40ada409b587d2b7c7f57c34747b89d7f8b5798bbec2a062dc361837d0ba',
        'bf40250ecfebc38faf548909635f935791512d6ade4501aa593ff21b9d5634d4',
        '9c2d6b5b790c9ed047555c05c2eb44dd1ed6027185c21f447ed9e9e2f1cf62d9',
        'b738f336c376919f3de2ef86190caee6d150930a0c3d9a23f714d3e1942be92b',
    ],
    'memory-dream': [
        '6061e40c02580e0197c555203e27eef31dbeb26b9cdaacb897d3d2d479281bdc',
        'c186edd938e41b8b2faad6a0681dd07cabdd40cef1362acfcf729eafc889aa12',
        '7b8b564d88cc4dd5b82c8eced6e1760fce5d8c8f3fb40585c7e5a6d017d56aae',
    ],
    'skill-creator': [
        '924a30cddd6cae87a84552fb53c6b79efc5fff885ff5ed4c784ed971a748db45',
        '8a686a33aca303b12aaa887980f77f80e67a16dd7b1ebbc77bf692e758ceb717',
    ],
};

/** Whether a hash is one of ours, meaning the install is untouched and safe to refresh */
export function isShippedSkillVersion(skillName: string, hash: string): boolean {
    return SHIPPED_SKILL_HASHES[skillName]?.includes(hash) ?? false;
}
