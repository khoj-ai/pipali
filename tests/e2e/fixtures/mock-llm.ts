/**
 * Mock LLM Response System
 *
 * Provides deterministic LLM responses for E2E testing.
 * Scenarios define what tool calls and responses the mock LLM returns.
 */

import type { BillingErrorDetails } from '../../../src/server/http/billing-errors';
import type { RefusalInfo } from '../../../src/shared';

export interface MockToolCall {
    function_name: string;
    arguments: Record<string, unknown>;
    tool_call_id: string;
}

export interface MockToolResult {
    source_call_id: string;
    content: string;
}

export interface MockIteration {
    thought?: string;
    toolCalls: MockToolCall[];
    toolResults?: MockToolResult[];
    // Summary of the context the platform compacted to answer, as its response reports one
    compactionSummary?: string;
    // Holds this response open without blocking the server, so things can happen during it
    responseDelayMs?: number;
}

export interface MockScenario {
    name: string;
    queryPattern: string; // Regex pattern to match user query
    iterations: MockIteration[];
    finalResponse: string;
    // What the platform reports with the final response, when the account ran out of budget before it
    finalResponseContext?: { systemNotice: string; billingError: BillingErrorDetails };
    iterationDelayMs?: number; // Delay between iterations for testing async behavior
    // Async delay before the final response resolves. Unlike iterationDelayMs's
    // sync sleep, it yields the event loop so a mid-response soft interrupt lands.
    finalResponseDelayMs?: number;
    // Answer for a turn that starts on this scenario after it already finished - a
    // conversation woken by an inbox update. Without it the mock replays the scenario
    // from its first tool call, since a woken turn carries the same user message.
    resumedResponse?: string;
    // Refuse the turn as the platform does when the account can't pay for it
    billingError?: BillingErrorDetails;
    // Decline the turn as a model does when its provider's safety policy stops it
    refusal?: RefusalInfo;
}

/**
 * Create a simple response scenario with no tool calls
 */
export function simpleResponse(pattern: string, response: string): MockScenario {
    return {
        name: 'simple-response',
        queryPattern: pattern,
        iterations: [],
        finalResponse: response,
    };
}

/**
 * Create a file listing scenario
 */
export function fileListingScenario(): MockScenario {
    return {
        name: 'file-listing',
        queryPattern: '.*list.*file.*|.*files.*',
        iterations: [
            {
                thought: 'I will list the files in the specified directory.',
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: '*' },
                        tool_call_id: 'tc-list-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-list-1',
                        content:
                            '- src/\n- tests/\n- package.json\n- tsconfig.json\n- README.md',
                    },
                ],
            },
        ],
        finalResponse:
            'I found 5 items in the directory: src/, tests/, package.json, tsconfig.json, and README.md.',
        iterationDelayMs: 100,
    };
}

/**
 * Create a multi-step analysis scenario (good for pause/resume testing)
 */
export function multiStepAnalysisScenario(steps: number = 3): MockScenario {
    const iterations: MockIteration[] = [];

    for (let i = 0; i < steps; i++) {
        iterations.push({
            thought: `Step ${i + 1}: Analyzing part ${i + 1} of the codebase...`,
            toolCalls: [
                {
                    function_name: 'grep_files',
                    arguments: { pattern: `pattern-${i + 1}`, path: 'src' },
                    tool_call_id: `tc-grep-${i + 1}`,
                },
            ],
            toolResults: [
                {
                    source_call_id: `tc-grep-${i + 1}`,
                    content: `Found ${(i + 1) * 3} matches for pattern-${i + 1} in src/`,
                },
            ],
        });
    }

    return {
        name: 'multi-step-analysis',
        queryPattern: '.*analyz.*|.*research.*|.*slow.*',
        iterations,
        finalResponse: `Analysis complete. Found patterns across ${steps} search iterations.`,
        iterationDelayMs: 500, // Slower to allow pause testing
    };
}

/**
 * Create a very slow scenario for reliable pause testing
 * Uses 10 iterations with 1s delay each = ~10s total
 * This gives plenty of time to interact with pause/resume
 */
export function slowPausableScenario(): MockScenario {
    const iterations: MockIteration[] = [];

    for (let i = 0; i < 10; i++) {
        iterations.push({
            thought: `Processing step ${i + 1} of 10...`,
            toolCalls: [
                {
                    function_name: 'list_files',
                    arguments: { path: `.`, pattern: `step-${i + 1}` },
                    tool_call_id: `tc-slow-${i + 1}`,
                },
            ],
            toolResults: [
                {
                    source_call_id: `tc-slow-${i + 1}`,
                    content: `Processed step ${i + 1}`,
                },
            ],
        });
    }

    return {
        name: 'slow-pausable',
        queryPattern: '.*pausable.*|.*very.*slow.*',
        iterations,
        finalResponse: 'Slow analysis completed successfully.',
        iterationDelayMs: 1000, // 1s x 10 iterations = 10s total
    };
}

/**
 * Create a quick scenario for fast tests
 */
export function quickScenario(): MockScenario {
    return {
        name: 'quick',
        queryPattern: '.*quick.*|.*fast.*|.*hello.*',
        iterations: [],
        finalResponse: 'Quick response completed!',
        iterationDelayMs: 0,
    };
}

/**
 * Create a simple response scenario with no tool calls
 * Used for testing simple conversations
 */
export function simpleResponseNoTools(): MockScenario {
    return {
        name: 'simple-no-tools',
        queryPattern: '.*you good.*|.*how are you.*|.*simple.*',
        iterations: [],
        finalResponse: "I'm doing great, thanks for asking!",
        iterationDelayMs: 0,
    };
}

/**
 * Slow no-tool final response: leaves a window to soft-interrupt mid-answer,
 * to verify the answer is persisted rather than discarded.
 */
export function interruptDuringFinalResponseScenario(): MockScenario {
    return {
        name: 'interrupt-during-final-response',
        queryPattern: '^answer then interrupt$',
        iterations: [],
        finalResponse: 'Final answer that must survive the interrupt.',
        finalResponseDelayMs: 2000,
    };
}

/**
 * An answer that takes seconds with no step before it: the model is still thinking
 * while the test acts.
 */
export function slowThoughtScenario(): MockScenario {
    return {
        name: 'slow-thought',
        queryPattern: '^think it over slowly$',
        iterations: [],
        finalResponse: 'Here is what I thought over.',
        finalResponseDelayMs: 4000,
    };
}

/**
 * One step that runs for seconds once approved, so a test can act while a tool is
 * executing on any runner. The command prints only if the step runs to completion.
 */
export function longStepScenario(): MockScenario {
    return {
        name: 'long-step',
        queryPattern: '^work through a long step$',
        iterations: [
            {
                thought: 'Running the long step.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'Run the long step',
                            command: 'sleep 3; echo long-step-finished',
                            read_only: true,
                        },
                        tool_call_id: 'tc-long-step-1',
                    },
                ],
            },
        ],
        finalResponse: 'The long step is done.',
    };
}

export function scrollBehaviorSetupScenario(): MockScenario {
    return {
        name: 'scroll-behavior-setup',
        queryPattern: '^scroll behavior setup$',
        iterations: [],
        finalResponse: Array.from({ length: 50 }, (_, i) =>
            `Setup paragraph ${i + 1}: this response is intentionally long so the next user turn starts after a tall assistant message.`
        ).join('\n\n'),
        iterationDelayMs: 0,
    };
}

export function scrollBehaviorFollowupScenario(): MockScenario {
    return {
        name: 'scroll-behavior-followup',
        queryPattern: '^scroll behavior follow up$',
        iterations: [],
        finalResponse: Array.from({ length: 24 }, (_, i) =>
            `Follow-up paragraph ${i + 1}: this response is long enough to create real scroll space below the follow-up user message.`
        ).join('\n\n'),
        iterationDelayMs: 0,
    };
}

export function liveOutlineScrollScenario(): MockScenario {
    const iterations: MockIteration[] = Array.from({ length: 10 }, (_, i) => ({
        thought: `Live outline step ${i + 1} of 10...`,
        toolCalls: [
            {
                function_name: 'list_files',
                arguments: { path: '.', pattern: `outline-step-${i + 1}` },
                tool_call_id: `tc-outline-${i + 1}`,
            },
        ],
        toolResults: [
            {
                source_call_id: `tc-outline-${i + 1}`,
                content: `Completed outline step ${i + 1}`,
            },
        ],
    }));

    return {
        name: 'live-outline-scroll',
        queryPattern: '^live outline scroll$',
        iterations,
        finalResponse: 'Live outline scroll complete.',
        finalResponseDelayMs: 5000,
    };
}

/**
 * Create a shell command scenario that triggers shell_command with confirmation
 */
export function shellCommandScenario(): MockScenario {
    return {
        name: 'shell-command',
        queryPattern: '.*run.*command.*|.*shell.*|.*bash.*|.*execute.*',
        iterations: [
            {
                thought: 'I will run a shell command to list the files.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'User requested to list files in the directory',
                            command: 'ls -la',
                            cwd: '.',
                            read_only: true,
                        },
                        tool_call_id: 'tc-shell-1',
                    },
                ],
                // Note: toolResults are for documentation only - actual tools are executed
                toolResults: [
                    {
                        source_call_id: 'tc-shell-1',
                        content:
                            'total 24\ndrwxr-xr-x  5 user  staff  160 Jan  1 12:00 .\ndrwxr-xr-x  3 user  staff   96 Jan  1 12:00 ..\n-rw-r--r--  1 user  staff  100 Jan  1 12:00 file.txt',
                    },
                ],
            },
        ],
        finalResponse: 'The directory contains 3 items.',
        iterationDelayMs: 500,
    };
}

/**
 * Create a read-write shell command scenario that triggers confirmation with different risk level
 */
export function readWriteShellCommandScenario(): MockScenario {
    return {
        name: 'shell-command-readwrite',
        queryPattern: '.*write.*command.*|.*modify.*|.*delete.*',
        iterations: [
            {
                thought: 'I will modify the file as requested.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'User requested to modify the file contents',
                            command: 'echo "new content" >> file.txt',
                            cwd: '.',
                            read_only: false,
                        },
                        tool_call_id: 'tc-shell-rw-1',
                    },
                ],
                // Note: toolResults are for documentation only - actual tools are executed
                toolResults: [
                    {
                        source_call_id: 'tc-shell-rw-1',
                        content: 'File modified successfully.',
                    },
                ],
            },
        ],
        finalResponse: 'File has been updated.',
        iterationDelayMs: 500,
    };
}

/**
 * Create a write file scenario
 */
export function writeFileScenario(): MockScenario {
    return {
        name: 'write-file',
        queryPattern: '.*write.*file.*|.*create.*file.*|.*save.*',
        iterations: [
            {
                thought: 'I will write the content to a file.',
                toolCalls: [
                    {
                        function_name: 'write_file',
                        arguments: {
                            path: 'output.txt',
                            content: 'Hello, World!',
                        },
                        tool_call_id: 'tc-write-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-write-1',
                        content: 'File written successfully.',
                    },
                ],
            },
        ],
        finalResponse: 'The file has been created with the content.',
        iterationDelayMs: 200,
    };
}

export const FILE_VIEWER_DIR = '/tmp/pipali/e2e-file-viewer';

/** Length of export.md, which the spec writes and the response links the last line of */
export const FILE_VIEWER_EXPORT_LINES = 35_000;

/**
 * Write an HTML report and a TypeScript file for real, then link both, so a test can open
 * each in the viewer panel. The report carries a script that must never run.
 */
export function fileViewerScenario(): MockScenario {
    return {
        name: 'file-viewer',
        queryPattern: '.*viewer report.*',
        iterations: [
            {
                thought: 'Writing the report and its helper script.',
                toolCalls: [
                    {
                        function_name: 'write_file',
                        arguments: {
                            path: `${FILE_VIEWER_DIR}/report.html`,
                            content: '<!doctype html><html><body>'
                                + '<h1 id="viewer-heading">Quarterly report</h1>'
                                + '<script>document.body.dataset.ran = "yes";</script>'
                                + '<a href="https://example.com">Source</a>'
                                + '</body></html>',
                        },
                        tool_call_id: 'tc-viewer-html',
                    },
                    {
                        function_name: 'write_file',
                        arguments: {
                            path: `${FILE_VIEWER_DIR}/summarize.ts`,
                            content: 'export function summarize(rows: number[]): number {\n'
                                + '    return rows.reduce((sum, row) => sum + row, 0);\n'
                                + '}\n',
                        },
                        tool_call_id: 'tc-viewer-ts',
                    },
                    {
                        function_name: 'write_file',
                        arguments: {
                            path: `${FILE_VIEWER_DIR}/notes.md`,
                            content: '---\ntitle: Weekly sync\ntags: [ops, planning]\n---\n# Agenda\n\n- Budget\n',
                        },
                        tool_call_id: 'tc-viewer-md',
                    },
                ],
            },
        ],
        // export.md and brief.docx are not written here: the spec puts them in place, one at a
        // size no tool call should carry and one binary
        finalResponse: `Saved the report to [report.html](file://${FILE_VIEWER_DIR}/report.html), `
            + `the script to [summarize.ts](file://${FILE_VIEWER_DIR}/summarize.ts), `
            + `the notes to [notes.md](file://${FILE_VIEWER_DIR}/notes.md), `
            + `the export to [export.md](file://${FILE_VIEWER_DIR}/export.md) `
            + `and the brief to [brief.docx](file://${FILE_VIEWER_DIR}/brief.docx). `
            + `The sum is on [line 2 of the script](file://${FILE_VIEWER_DIR}/summarize.ts#L2) `
            + `and its call is [return rows](file://${FILE_VIEWER_DIR}/summarize.ts#:~:text=return%20rows,sum). `
            + `The budget item is on [line 7 of the notes](file://${FILE_VIEWER_DIR}/notes.md#L7), `
            + `the heading is [in the report](file://${FILE_VIEWER_DIR}/report.html#:~:text=Quarterly%20report) `
            + `and the passport renewal on [the export's last line](file://${FILE_VIEWER_DIR}/export.md#L${FILE_VIEWER_EXPORT_LINES}).`,
    };
}

/**
 * Create a read file scenario with thought interleaved
 */
export function readFileScenario(): MockScenario {
    return {
        name: 'read-file',
        queryPattern: '.*read.*file.*|.*view.*file.*|.*show.*content.*',
        iterations: [
            {
                thought: 'Let me first list the available files.',
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: '*' },
                        tool_call_id: 'tc-list-rf-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-list-rf-1',
                        content: '- src/\n- tests/\n- README.md',
                    },
                ],
            },
            {
                thought: 'Now I will read the README file.',
                toolCalls: [
                    {
                        function_name: 'read_file',
                        arguments: { path: 'README.md' },
                        tool_call_id: 'tc-read-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-read-1',
                        content: '# Project\n\nThis is a sample project.',
                    },
                ],
            },
        ],
        finalResponse: 'The README contains project documentation.',
        iterationDelayMs: 300,
    };
}

/**
 * Create a multi-tool scenario with different tool types (safe tools only - no confirmation required)
 * Uses list_files, read_file, and grep_files for expanded thoughts testing
 */
export function multiToolScenario(): MockScenario {
    return {
        name: 'multi-tool',
        queryPattern: '.*multi.*tool.*|.*comprehensive.*|.*all.*tools.*',
        iterations: [
            {
                thought: 'First, let me list the files.',
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: '*.ts' },
                        tool_call_id: 'tc-mt-list-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-mt-list-1',
                        content: '- index.ts\n- utils.ts\n- types.ts',
                    },
                ],
            },
            {
                thought: 'Now reading the main file.',
                toolCalls: [
                    {
                        function_name: 'read_file',
                        arguments: { path: 'index.ts' },
                        tool_call_id: 'tc-mt-read-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-mt-read-1',
                        content: 'export const main = () => console.log("Hello");',
                    },
                ],
            },
            {
                thought: 'Let me search for patterns in the code.',
                toolCalls: [
                    {
                        function_name: 'grep_files',
                        arguments: {
                            pattern: 'export',
                            path: '.',
                        },
                        tool_call_id: 'tc-mt-grep-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-mt-grep-1',
                        content: 'Found 3 matches in 2 files.',
                    },
                ],
            },
            {
                thought: 'Finally, reading another file for more context.',
                toolCalls: [
                    {
                        function_name: 'read_file',
                        arguments: {
                            path: 'utils.ts',
                        },
                        tool_call_id: 'tc-mt-read-2',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-mt-read-2',
                        content: 'export function helper() { return true; }',
                    },
                ],
            },
        ],
        finalResponse:
            'Complete analysis done using list, read, and grep operations.',
        iterationDelayMs: 400,
    };
}

/**
 * Repro scenario for pub-sub reload dedupe issues
 * - Starts with a confirmation-gated tool call (shell_command)
 * - Continues with multiple tool steps so a reload mid-run can cause duplicates if replay isn't deduped
 */
export function pubSubReloadReproScenario(): MockScenario {
    return {
        name: 'pubsub-reload-repro',
        // Keep this pattern extremely specific so it never matches other tests
        queryPattern: '^repro pubsub reload(\\s+.+)?$',
        iterations: [
            {
                thought: 'Step 1: Request permission to run a read-only command.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'E2E repro: repro-shell-1',
                            command: "printf 'repro-shell-1'",
                            cwd: '.',
                            read_only: true,
                        },
                        tool_call_id: 'tc-repro-shell-1',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-repro-shell-1',
                        content: 'repro-shell-1',
                    },
                ],
            },
            {
                thought: 'Step 2: Search for a unique marker in src.',
                toolCalls: [
                    {
                        function_name: 'grep_files',
                        arguments: { pattern: 'repro-pattern-2', path: 'src' },
                        tool_call_id: 'tc-repro-grep-2',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-repro-grep-2',
                        content: 'Found 0 matches for repro-pattern-2',
                    },
                ],
            },
            {
                thought: 'Step 3: Search for another unique marker in src.',
                toolCalls: [
                    {
                        function_name: 'grep_files',
                        arguments: { pattern: 'repro-pattern-3', path: 'src' },
                        tool_call_id: 'tc-repro-grep-3',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-repro-grep-3',
                        content: 'Found 0 matches for repro-pattern-3',
                    },
                ],
            },
            {
                thought: 'Step 4: List files with a unique pattern marker.',
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: 'repro-list-4' },
                        tool_call_id: 'tc-repro-list-4',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-repro-list-4',
                        content: 'Repro list completed',
                    },
                ],
            },
            {
                thought: 'Step 5: Final unique search marker in src.',
                toolCalls: [
                    {
                        function_name: 'grep_files',
                        arguments: { pattern: 'repro-pattern-5', path: 'src' },
                        tool_call_id: 'tc-repro-grep-5',
                    },
                ],
                toolResults: [
                    {
                        source_call_id: 'tc-repro-grep-5',
                        content: 'Found 0 matches for repro-pattern-5',
                    },
                ],
            },
        ],
        finalResponse: 'Repro run complete.',
        iterationDelayMs: 1000,
    };
}

/**
 * Hands work to a separate conversation via delegate_task.
 *
 * The mock supplies only the tool call, so the real tool runs and a real delegated
 * conversation is created. The delegated brief deliberately matches nothing but the
 * catch-all, so the child finishes immediately.
 */
export function delegationScenario(): MockScenario {
    return {
        name: 'delegation',
        queryPattern: '^delegate a task',
        iterations: [
            {
                thought: 'This is self-contained, so I will hand it off and stay responsive.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: {
                            title: 'Delegated task',
                            message: 'Handle the sub-task and report back what you found.',
                        },
                        tool_call_id: 'tc-delegate-1',
                    },
                ],
            },
        ],
        finalResponse: 'I started that in the background and will report back.',
    };
}

/**
 * Delegates work that keeps running, and holds its own final response open, so a test
 * can act while both the parent and the delegated task are in flight.
 */
export function slowDelegationScenario(): MockScenario {
    return {
        name: 'slow-delegation',
        queryPattern: '^delegate a slow task',
        iterations: [
            {
                thought: 'Handing off a long-running piece of work.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: {
                            title: 'Slow delegated task',
                            // Long enough to still be running when the test presses stop,
                            // short enough not to outlive the spec's cleanup.
                            message: 'delegated slow work',
                        },
                        tool_call_id: 'tc-delegate-slow-1',
                    },
                ],
            },
        ],
        finalResponse: 'The long task is under way.',
        finalResponseDelayMs: 8000,
    };
}

/** Hands off work that outlives the parent's turn, leaving the parent idle while it runs. */
export function longDelegationScenario(): MockScenario {
    return {
        name: 'long-delegation',
        queryPattern: '^delegate a long task',
        iterations: [
            {
                thought: 'Handing off a long-running piece of work.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: { title: 'Long delegated task', message: 'delegated long work' },
                        tool_call_id: 'tc-delegate-long-1',
                    },
                ],
            },
        ],
        finalResponse: 'The long task is under way.',
    };
}

/** The body of a long delegated task: one step, then a final response held open. */
export function delegatedLongWorkScenario(): MockScenario {
    return {
        name: 'delegated-long-work',
        queryPattern: '^delegated long work',
        iterations: [
            {
                thought: 'Getting started.',
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: '*' },
                        tool_call_id: 'tc-delegated-long-1',
                    },
                ],
            },
        ],
        finalResponse: 'The long work is done.',
        finalResponseDelayMs: 30000,
    };
}

/**
 * Starts two tasks at once, then waits on both together - the reason wait_for_tasks
 * exists once run_in_background covers the single-task case.
 */
export function delegateTwoAndWaitScenario(): MockScenario {
    return {
        name: 'delegate-two-and-wait',
        queryPattern: '^delegate two and wait',
        iterations: [
            {
                thought: 'These are independent, so I will run them at the same time.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: { title: 'First parallel task', message: 'delegated slow work' },
                        tool_call_id: 'tc-delegate-two-1',
                    },
                    {
                        function_name: 'delegate_task',
                        arguments: { title: 'Second parallel task', message: 'delegated slow work' },
                        tool_call_id: 'tc-delegate-two-2',
                    },
                ],
            },
            {
                thought: 'Both are running; waiting for them together.',
                toolCalls: [
                    {
                        function_name: 'wait_for_tasks',
                        // Preload fills in the ids the delegate calls returned.
                        arguments: { conversation_ids: ['__DELEGATED_IDS__'], timeout_seconds: 60 },
                        tool_call_id: 'tc-wait-two-1',
                    },
                ],
            },
        ],
        finalResponse: 'Both parallel tasks finished.',
    };
}

/**
 * Delegates work it needs the answer to, in a single call. run_in_background: false
 * holds the turn open and hands the result straight back.
 */
export function delegateAndWaitScenario(): MockScenario {
    return {
        name: 'delegate-and-wait',
        queryPattern: '^delegate and wait',
        iterations: [
            {
                thought: 'I need this answer before I can reply, so I will wait on it.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: {
                            title: 'Awaited task',
                            message: 'delegated slow work',
                            run_in_background: false,
                            timeout_seconds: 60,
                        },
                        tool_call_id: 'tc-delegate-wait-1',
                    },
                ],
            },
        ],
        finalResponse: 'The delegated task finished and I waited for it.',
    };
}

/** Work that runs for a few seconds, used as the body of a delegated task. */
export function delegatedSlowWorkScenario(): MockScenario {
    return {
        name: 'delegated-slow-work',
        queryPattern: '^delegated slow work',
        iterations: Array.from({ length: 3 }, (_, i) => ({
            thought: `Working through part ${i + 1}.`,
            toolCalls: [
                {
                    function_name: 'list_files',
                    arguments: { path: '.', pattern: '*' },
                    tool_call_id: `tc-delegated-work-${i + 1}`,
                },
            ],
        })),
        finalResponse: 'The delegated work is done.',
        iterationDelayMs: 1000,
    };
}

/**
 * Starts a command that outlives the tool call. The mock supplies only the tool call,
 * so a real process is spawned and reports its own exit back to the conversation.
 */
export function backgroundCommandScenario(): MockScenario {
    return {
        name: 'background-command',
        queryPattern: '^run something in the background',
        iterations: [
            {
                thought: 'This takes a while, so I will start it and stay responsive.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'Start the long job',
                            command: 'echo started-in-background; sleep 2; echo done-in-background',
                            read_only: true,
                            run_in_background: true,
                        },
                        tool_call_id: 'tc-background-1',
                    },
                ],
            },
        ],
        finalResponse: 'That is running in the background now.',
    };
}

/** A backgrounded command whose exit is meant to land at a particular moment. */
function backgroundCommandIteration(command: string, toolCallId: string, thought: string): MockIteration {
    return {
        thought,
        toolCalls: [
            {
                function_name: 'shell_command',
                arguments: {
                    justification: 'Start the job',
                    command,
                    read_only: true,
                    run_in_background: true,
                },
                tool_call_id: toolCallId,
            },
        ],
    };
}

/**
 * The command exits while the turn is still working, so the update it reports has to
 * reach the run in flight rather than wait for a run of its own.
 */
export function backgroundUpdateMidRunScenario(): MockScenario {
    return {
        name: 'background-update-mid-run',
        queryPattern: '^report the background command while working$',
        iterations: [
            backgroundCommandIteration(
                'sleep 1; echo mid-run-marker',
                'tc-bg-mid-run-1',
                'Starting the quick job, then carrying on.',
            ),
            // The command exits while the first of these responses is being written, so the
            // update is first read by the request for the second.
            ...Array.from({ length: 3 }, (_, i) => ({
                thought: `Carrying on with part ${i + 1} while it runs.`,
                responseDelayMs: i === 0 ? 4000 : undefined,
                toolCalls: [
                    {
                        function_name: 'list_files',
                        arguments: { path: '.', pattern: `mid-run-${i + 1}` },
                        tool_call_id: `tc-bg-mid-run-list-${i + 1}`,
                    },
                ],
            })),
        ],
        finalResponse: 'The background command finished while I was still working.',
        iterationDelayMs: 300,
        // Only reached if the run missed the update and had to be woken - which is the
        // failure this scenario is about, so it must not start the command again.
        resumedResponse: 'I had to be woken to report the background command.',
    };
}

/**
 * The command exits while the final answer is being produced - past the last point the
 * run could pick it up, so the conversation is woken with no user message of its own.
 */
export function backgroundUpdateDuringFinalResponseScenario(): MockScenario {
    return {
        name: 'background-update-during-final-response',
        queryPattern: '^report the background command after answering$',
        iterations: [
            backgroundCommandIteration(
                'sleep 2; echo late-marker',
                'tc-bg-late-1',
                'Starting the job and answering while it runs.',
            ),
        ],
        finalResponse: 'Started it, I will report back.',
        // Held open long enough for the command to exit mid-answer.
        finalResponseDelayMs: 5000,
        resumedResponse: 'The background command finished while I was answering.',
    };
}

/**
 * Delegates work and then changes its mind, all within one turn. The stopped task
 * reports that it did not finish, which is the outcome that was asked for.
 */
export function delegateAndStopScenario(): MockScenario {
    return {
        name: 'delegate-and-stop',
        queryPattern: '^delegate and stop',
        iterations: [
            {
                thought: 'Handing this off.',
                toolCalls: [
                    {
                        function_name: 'delegate_task',
                        arguments: { title: 'Abandoned task', message: 'delegated slow work' },
                        tool_call_id: 'tc-delegate-stop-1',
                    },
                ],
            },
            {
                thought: 'On reflection that is not needed, so I will stop it.',
                toolCalls: [
                    {
                        function_name: 'stop_task',
                        // Preload fills in the id the delegate call returned.
                        arguments: { conversation_id: '__DELEGATED_IDS__' },
                        tool_call_id: 'tc-delegate-stop-2',
                    },
                ],
            },
        ],
        finalResponse: 'I started that task and then stopped it again.',
    };
}

/** Starts a command that is still running long after the turn that started it ends. */
export function longBackgroundCommandScenario(): MockScenario {
    return {
        name: 'long-background-command',
        queryPattern: '^start a long background job',
        iterations: [
            {
                thought: 'This will run for a while, so I will start it and move on.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'Start the long job',
                            command: 'echo long-job-started; sleep 120',
                            read_only: true,
                            run_in_background: true,
                        },
                        tool_call_id: 'tc-long-background-1',
                    },
                ],
            },
        ],
        finalResponse: 'The long job is running.',
    };
}

/**
 * Starts a long command and then changes its mind, all within one turn - the case where
 * the stop's own exit event could push the conversation into answering twice.
 */
export function stopBackgroundCommandScenario(): MockScenario {
    return {
        name: 'stop-background-command',
        queryPattern: '^start and stop something in the background',
        iterations: [
            {
                thought: 'Starting the long job.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'Start the long job',
                            command: 'sleep 120',
                            read_only: true,
                            run_in_background: true,
                        },
                        tool_call_id: 'tc-stop-background-1',
                    },
                ],
            },
            {
                thought: 'On reflection that is not needed, so I will stop it.',
                toolCalls: [
                    {
                        function_name: 'stop_process',
                        // Preload fills in the pid the background command returned.
                        arguments: { pid: '__BACKGROUND_PID__' },
                        tool_call_id: 'tc-stop-background-2',
                    },
                ],
            },
        ],
        finalResponse: 'I started it and then stopped it again.',
    };
}

/**
 * Answers the memory selector's query. Only fires when a memory file exists,
 * since an empty memory directory never reaches the selector.
 */
export function memoryRecallSelectorScenario(): MockScenario {
    return {
        name: 'memory-recall-selector',
        queryPattern: '<memory_catalogue>',
        iterations: [],
        finalResponse: '{"selected_memories": ["favorite-editor.md"]}',
    };
}

/** Recall that takes seconds for one message, so a test can act before its turn's model call */
export function slowMemoryRecallSelectorScenario(): MockScenario {
    return {
        ...memoryRecallSelectorScenario(),
        name: 'slow-memory-recall-selector',
        queryPattern: '<memory_catalogue>[\\s\\S]*recall it slowly',
        finalResponseDelayMs: 3000,
    };
}

/** The user turn whose message the selector scenario recalls a memory for */
export function memoryRecallUserScenario(): MockScenario {
    return {
        name: 'memory-recall-user',
        queryPattern: 'what code editor do I prefer',
        iterations: [],
        finalResponse: 'You prefer the Helix editor.',
    };
}

/**
 * Pipali changing its own sandbox permissions the way it can in the real app: a shell
 * command against its own API.
 *
 * The body pins `enabled` to what the test server runs with, so approving the change
 * cannot switch the sandbox on under the specs that follow.
 */
export function sandboxPermissionScenario(): MockScenario {
    const domain = 'e2e-approved.example.com';
    const body = JSON.stringify({ allowedDomains: [domain], enabled: false });
    return {
        name: 'sandbox-permission',
        queryPattern: '^allow e2e-approved through the sandbox$',
        iterations: [
            {
                thought: 'I will add the domain to my sandbox allowlist through my own API.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'User asked to allow a domain out of the sandbox',
                            command: `curl -s -o /dev/null -w '%{http_code}' -X PUT "http://127.0.0.1:$PIPALI_PORT/api/user/sandbox" -H 'Content-Type: application/json' -d '${body}'`,
                            cwd: '.',
                            read_only: false,
                        },
                        tool_call_id: 'tc-sandbox-permission',
                    },
                ],
            },
        ],
        finalResponse: `Took your answer on allowing ${domain}.`,
    };
}

/**
 * Pipali adding an MCP server the way it can in the real app: a shell command against its
 * own API. The server is added turned off, so approving it launches nothing.
 */
export function addMcpServerScenario(): MockScenario {
    const body = JSON.stringify({
        name: 'e2e-asked',
        transportType: 'stdio',
        path: '/tmp/pipali/e2e-asked-server.js',
        enabled: false,
    });
    return {
        name: 'add-mcp-server',
        queryPattern: '^connect the e2e-asked tool$',
        iterations: [
            {
                thought: 'I will add the tool through my own API.',
                toolCalls: [
                    {
                        function_name: 'shell_command',
                        arguments: {
                            justification: 'User asked to connect a tool',
                            command: `curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$PIPALI_PORT/api/mcp/servers" -H 'Content-Type: application/json' -d '${body}'`,
                            cwd: '.',
                            read_only: false,
                        },
                        tool_call_id: 'tc-add-mcp-server',
                    },
                ],
            },
        ],
        finalResponse: 'Took your answer on connecting e2e-asked.',
    };
}

/**
 * The platform refusing a turn once the account's starter credits run out,
 * with free credits on offer for adding a card
 */
export function outOfFreeCreditsScenario(): MockScenario {
    return {
        name: 'out-of-free-credits',
        queryPattern: '^spend my last free credit$',
        iterations: [],
        finalResponse: '',
        billingError: {
            code: 'insufficient_credits',
            message: 'Insufficient credits. Please purchase more credits to continue.',
            card_bonus_usd: 20,
        },
    };
}

/** The platform refusing a turn once the account's credits run out, with no card offer open */
export function outOfCreditsScenario(): MockScenario {
    return {
        name: 'out-of-credits',
        queryPattern: '^spend my last credit$',
        iterations: [],
        finalResponse: '',
        billingError: {
            code: 'insufficient_credits',
            message: 'Insufficient credits. Please purchase more credits to continue.',
        },
    };
}

/** Credits run out after a step, and the platform has the agent wrap up with its last reply */
export function outOfCreditsMidTaskScenario(): MockScenario {
    return {
        name: 'out-of-credits-mid-task',
        queryPattern: '^work until credits run out$',
        iterations: [{
            toolCalls: [{ function_name: 'read_file', arguments: { path: '/tmp/pipali/no-such-note.txt' }, tool_call_id: 'tc-out-of-credits-1' }],
        }],
        finalResponse: 'Half of it is done. The rest needs more credits.',
        finalResponseContext: {
            systemNotice: 'Mock notice: out of credits.',
            billingError: {
                code: 'insufficient_credits',
                message: 'Insufficient credits. Please purchase more credits to continue.',
                card_bonus_usd: 20,
            },
        },
    };
}

/**
 * Delegates a task that the account can't pay for, which is refused at once. In the
 * background, that is while this turn is still being answered.
 */
export function unaffordableDelegationScenario(wait: boolean): MockScenario {
    return {
        name: `unaffordable-delegation-${wait ? 'foreground' : 'background'}`,
        queryPattern: wait ? '^delegate more than I can afford and wait$' : '^delegate more than I can afford$',
        iterations: [{
            toolCalls: [{
                function_name: 'delegate_task',
                arguments: { title: 'Unaffordable task', message: 'spend my last free credit', run_in_background: !wait },
                tool_call_id: 'tc-delegate-unaffordable-1',
            }],
        }],
        finalResponse: 'That is as far as I got.',
        finalResponseDelayMs: 1500,
    };
}

/** Resuming a turn the platform refused, slow enough to see it running */
export function continueScenario(): MockScenario {
    return {
        name: 'continue',
        queryPattern: '^Continue$',
        iterations: [],
        finalResponse: 'Picked up where we left off.',
        finalResponseDelayMs: 2000,
    };
}

/**
 * A model declining to respond to a message, with the reason its provider gave
 */
export function refusalScenario(): MockScenario {
    return {
        name: 'refusal',
        queryPattern: '^decline with a reason$',
        iterations: [],
        finalResponse: '',
        refusal: { category: 'reasoning_extraction', explanation: 'Asked to reproduce its reasoning' },
    };
}

/**
 * Default scenarios used in tests
 */
export const defaultMockScenarios: MockScenario[] = [
    // Catch-all simple response (lowest priority - checked last)
    simpleResponse('.*', 'This is a mock response for testing.'),
    // Specific scenarios (checked first due to more specific patterns)
    fileListingScenario(),
    multiStepAnalysisScenario(3),
    slowPausableScenario(),
    quickScenario(),
    simpleResponseNoTools(),
    interruptDuringFinalResponseScenario(),
    slowThoughtScenario(),
    longStepScenario(),
    scrollBehaviorSetupScenario(),
    scrollBehaviorFollowupScenario(),
    liveOutlineScrollScenario(),
    shellCommandScenario(),
    readWriteShellCommandScenario(),
    writeFileScenario(),
    fileViewerScenario(),
    readFileScenario(),
    multiToolScenario(),
    pubSubReloadReproScenario(),
    delegationScenario(),
    slowDelegationScenario(),
    delegatedSlowWorkScenario(),
    delegateAndWaitScenario(),
    delegateTwoAndWaitScenario(),
    backgroundCommandScenario(),
    longBackgroundCommandScenario(),
    longDelegationScenario(),
    delegatedLongWorkScenario(),
    stopBackgroundCommandScenario(),
    backgroundUpdateMidRunScenario(),
    backgroundUpdateDuringFinalResponseScenario(),
    delegateAndStopScenario(),
    sandboxPermissionScenario(),
    addMcpServerScenario(),
    outOfFreeCreditsScenario(),
    outOfCreditsScenario(),
    outOfCreditsMidTaskScenario(),
    unaffordableDelegationScenario(false),
    unaffordableDelegationScenario(true),
    continueScenario(),
    refusalScenario(),
    compactingRoutineScenario(),
    memoryRecallUserScenario(),
    // Selectors last, so their queries match here before the user-message scenario,
    // whose pattern also appears inside the selector query. The slow one goes after
    // the general one, whose pattern matches its queries too
    memoryRecallSelectorScenario(),
    slowMemoryRecallSelectorScenario(),
    // Folds a routine's older runs into its summary
    simpleResponse('^<previous_summary>', 'Earlier briefs: nothing urgent; the user asked to skip crypto.'),
];

/** A routine run whose context the platform compacts on its first step, which the run then continues from */
export function compactingRoutineScenario(): MockScenario {
    return {
        name: 'compacting-routine',
        queryPattern: '^Compact mid-run',
        iterations: [{
            toolCalls: [{ function_name: 'read_file', arguments: { path: '/tmp/pipali/no-such-note.txt' }, tool_call_id: 'tc-compact-1' }],
            compactionSummary: 'Mock compaction of the routine so far.',
        }],
        finalResponse: 'Done after the compaction.',
    };
}

/**
 * Find matching scenario for a query
 */
export function findMatchingScenario(
    query: string,
    scenarios: MockScenario[]
): MockScenario | undefined {
    // Check scenarios in order (more specific first, catch-all last)
    // Reverse order so specific patterns are checked before catch-all
    for (let i = scenarios.length - 1; i >= 0; i--) {
        const scenario = scenarios[i];
        if (!scenario) continue;
        const regex = new RegExp(scenario.queryPattern, 'i');
        if (regex.test(query)) {
            return scenario;
        }
    }
    return undefined;
}
