import { expect, test } from 'bun:test';
import { Glob } from 'bun';

const CLIENT_DIR = `${import.meta.dir}/../../src/client`;

const declarations = (css: string) => [...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => `${name}: ${value}`);

// CSS drops a declaration that uses a missing property without a word, so nothing else reports one
test('styles only use custom properties that are defined', async () => {
    const defined = new Set<string>();
    const used = new Map<string, string>();
    for await (const file of new Glob('{styles,components,hooks,utils}/**/*.{css,ts,tsx}').scan(CLIENT_DIR)) {
        const source = await Bun.file(`${CLIENT_DIR}/${file}`).text();
        // Set by a stylesheet, or from script as a quoted name
        for (const [, name] of source.matchAll(/(?:^\s*|['"])(--[\w-]+)['"]?\s*[:,]/gm)) defined.add(name!);
        for (const [, name] of source.matchAll(/var\(\s*(--[\w-]+)/g)) used.set(name!, file);
    }

    expect(used.size).toBeGreaterThan(50);
    expect([...used].filter(([name]) => !defined.has(name))).toEqual([]);
});

test('dark mode is the same whether the system or the user picks it', async () => {
    const css = await Bun.file(`${CLIENT_DIR}/styles/tokens/colors-dark.css`).text();
    const [system, manual] = css.split(':root.dark {');

    expect(declarations(system!).length).toBeGreaterThan(0);
    expect(declarations(manual!)).toEqual(declarations(system!));
});
