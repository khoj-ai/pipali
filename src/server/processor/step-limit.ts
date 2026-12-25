/**
 * What the model is told of the limit on steps in a run.
 *
 * Told by system steps saved to the conversation: a warning as a run nears its limit,
 * then, as the limit is per run, a reset when the next run starts.
 */

import type { ATIFStep } from './conversation/atif/atif.types';

export const STEP_LIMIT_KIND = 'step_limit';

type SystemSteps = Array<{ message: string; extra: Record<string, unknown> }>;

/** Steps a run takes before it is warned: all but the last tenth, at most 10 steps. */
export function stepLimitWarningThreshold(maxSteps: number): number {
    return maxSteps - Math.min(10, Math.ceil(maxSteps * 0.1));
}

/** The warning, once a run has taken just enough steps to need it */
export function resolveStepLimitWarning(stepsTaken: number, maxSteps: number): SystemSteps {
    if (stepsTaken !== stepLimitWarningThreshold(maxSteps)) return [];
    return [{
        message: `Step limit warning: You have used ${stepsTaken} of ${maxSteps} steps. ${maxSteps - stepsTaken} left.`,
        extra: { kind: STEP_LIMIT_KIND, warned: true },
    }];
}

/**
 * The reset, for a run starting after one that was warned. The warning counts even if
 * compaction has since hidden it, as the summary can still speak of it.
 */
export function resolveStepLimitReset(steps: ATIFStep[], maxSteps: number): SystemSteps {
    const latest = steps.findLast(step => step.extra?.kind === STEP_LIMIT_KIND);
    if (!latest?.extra?.warned) return [];
    return [{
        message: `Step limit reset: You have ${maxSteps} steps for this turn.`,
        extra: { kind: STEP_LIMIT_KIND, warned: false },
    }];
}
