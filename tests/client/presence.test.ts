import { test, expect, afterAll } from 'bun:test';
import { watchAway } from '../../src/client/utils/presence';

/**
 * A phone browser kept in the background can hold its socket open for a while, so it says
 * it is away while hidden; otherwise that socket would hold back the push it needs.
 */

const visibilityListeners = new Set<() => void>();
const fakeDocument = {
    visibilityState: 'visible',
    addEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') visibilityListeners.add(fn); },
    removeEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') visibilityListeners.delete(fn); },
};
// A phone browser: a finger for a pointer, and no desktop app around it
const fakeWindow = { matchMedia: (query: string) => ({ matches: query === '(pointer: coarse)' }) };

const realDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const realWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const install = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
install('document', fakeDocument);
install('window', fakeWindow);

afterAll(() => {
    for (const [name, real] of [['document', realDocument], ['window', realWindow]] as const) {
        if (real) Object.defineProperty(globalThis, name, real);
        else delete (globalThis as Record<string, unknown>)[name];
    }
});

function show(state: 'visible' | 'hidden') {
    fakeDocument.visibilityState = state;
    for (const fn of visibilityListeners) fn();
}

test('a phone browser is away while hidden and present while in view', () => {
    const reports: boolean[] = [];
    const stop = watchAway(away => reports.push(away));

    show('hidden');
    show('visible');
    stop();
    show('hidden');

    expect(reports).toEqual([false, true, false]);
});
