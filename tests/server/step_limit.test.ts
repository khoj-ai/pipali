import { test, expect, describe } from 'bun:test';
import { resolveStepLimitReset, resolveStepLimitWarning, stepLimitWarningThreshold } from '../../src/server/processor/step-limit';
import type { ATIFStep } from '../../src/server/processor/conversation/atif/atif.types';

const step = (source: ATIFStep['source'], extra?: Record<string, unknown>): ATIFStep => ({
    step_id: 0, timestamp: '', source, message: '', ...(extra ? { extra } : {}),
});

/** A run as the research runner saves it: its user message, what it is told, and the steps it takes */
function run(steps: ATIFStep[], stepsTaken: number, maxSteps = 20): { steps: ATIFStep[]; told: string[] } {
    const saved = [...steps, step('user')];
    const told: string[] = [];
    const save = (systemSteps: ReturnType<typeof resolveStepLimitReset>) => {
        for (const { message, extra } of systemSteps) {
            told.push(message);
            saved.push(step('system', extra));
        }
    };
    save(resolveStepLimitReset(saved, maxSteps));
    for (let taken = 1; taken <= stepsTaken; taken++) {
        saved.push(step('agent'));
        save(resolveStepLimitWarning(taken, maxSteps));
    }
    return { steps: saved, told };
}

describe('step limit', () => {
    // The warning tells the model to wind down, so its window stays a short tail
    // instead of growing with the limit.
    test('warns over a short tail at any limit', () => {
        expect(stepLimitWarningThreshold(10)).toBe(9);
        expect(stepLimitWarningThreshold(100)).toBe(90);
        expect(stepLimitWarningThreshold(1000)).toBe(990);
    });

    test('warns a run once, and tells only the next run that the limit was reset', () => {
        const short = run([], 5);
        expect(short.told).toEqual([]);

        const long = run(short.steps, 20);
        expect(long.told).toEqual(['Step limit warning: You have used 18 of 20 steps. 2 left.']);

        const next = run(long.steps, 5);
        expect(next.told).toEqual(['Step limit reset: You have 20 steps for this turn.']);
        expect(run(next.steps, 5).told).toEqual([]);
    });

    test('resets after a warning that compaction has hidden', () => {
        const compacted = [...run([], 20).steps, step('user', { is_compaction: true }), step('agent')];
        expect(run(compacted, 1).told).toHaveLength(1);
    });
});
