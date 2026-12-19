import path from 'path';
import os from 'os';
import {
    type ConfirmationContext,
    requestOperationConfirmation,
} from '../confirmation';
import {
    isSandboxActive,
    setUpSandboxOnFirstNeed,
    prepareSandboxedCommand,
    describeSandboxRefusals,
    type SandboxedCommand,
} from '../../sandbox';
import { createChildLogger } from '../../logger';
import { buildBundledRuntimeEnv } from '../../bundled-runtimes';
import {
    getBackgroundProcess,
    startBackgroundProcess,
    stopBackgroundProcess,
    terminateProcessGroup,
    type StartBackgroundProcessOptions,
} from '../../events/background-processes';
import type { User } from '../../db/schema';

const log = createChildLogger({ component: 'shell' });

/** Whether a command changes state, as shown and granted when it asks to run directly */
export type ShellOperationType = 'read-only' | 'read-write';

/**
 * Execution mode for shell commands
 * - sandbox: Run in OS-enforced sandbox, skips user confirmation
 * - direct: Run directly without sandbox, requires user confirmation
 */
export type ShellExecutionMode = 'sandbox' | 'direct';

/**
 * Arguments for the shell_command tool.
 */
export interface ShellCommandArgs {
    /** A clear explanation of why this command needs to be run */
    justification: string;
    /** The shell command to execute (bash on Unix, PowerShell on Windows) */
    command: string;
    /** true if the command only reads, inspects or computes, false if any part of it is meant to change something */
    read_only: boolean;
    /**
     * Execution mode for the command:
     * - 'sandbox': Run in OS-enforced sandbox (skips confirmation, but restricted access)
     * - 'direct': Run directly (requires user confirmation, but full access)
     * Defaults to 'sandbox' if available, otherwise 'direct'.
     */
    execution_mode?: ShellExecutionMode;
    /** Optional working directory for command execution (defaults to home directory) */
    cwd?: string;
    /** Optional timeout in milliseconds (defaults to 30000ms / 30 seconds) */
    timeout?: number;
    /** Return the command's pid and log path instead of waiting for it to finish. */
    run_in_background?: boolean;
}

/** Arguments for the stop_process tool. */
export interface StopProcessArgs {
    pid: number;
}

/**
 * Result from executing a shell command
 */
export interface ShellCommandResult {
    query: string;
    file: string;
    uri: string;
    compiled: string;
}

/**
 * Options for shell command execution
 */
export interface ShellCommandOptions {
    /** Confirmation context for requesting user approval */
    confirmationContext?: ConfirmationContext;
    /** Conversation a backgrounded command reports its exit to */
    conversationId?: string;
    /** Owner of the run, needed to wake that conversation when the command exits */
    user?: typeof User.$inferSelect;
}

/** Default timeout for command execution (30 seconds) */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Maximum timeout allowed (1 minutes) */
const MAX_TIMEOUT_MS = 60_000;

/**
 * How long output may keep arriving once the shell has exited. Only a command that leaves
 * a process holding its pipes waits this out, everything else reaches EOF first.
 */
const OUTPUT_GRACE_MS = 1_000;

/** Bounds what a chatty command holds in memory. Past what tool results keep anyway. */
const MAX_CAPTURED_CHARS = 200_000;

/**
 * Executes a shell command on the user's system.
 * Uses bash on Unix/macOS and PowerShell on Windows.
 *
 * Features:
 * - Requires user confirmation before execution (high-risk operation)
 * - Configurable working directory
 * - Configurable timeout with sensible defaults
 * - Captures both stdout and stderr
 * - Returns exit code information
 *
 * Security:
 * - All commands require explicit user approval
 * - Commands run in a subshell with user's default shell
 */
export async function shellCommand(
    args: ShellCommandArgs,
    options?: ShellCommandOptions
): Promise<ShellCommandResult> {
    const { justification, command, cwd, timeout } = args;

    const query = `Execute command: ${command}`;

    // Validate inputs
    if (!command || command.trim() === '') {
        return {
            query,
            file: '',
            uri: '',
            compiled: 'Error: command is required and cannot be empty',
        };
    }

    if (typeof args.read_only !== 'boolean') {
        return {
            query,
            file: '',
            uri: '',
            compiled: 'Error: read_only is required and must be a boolean, true or false',
        };
    }
    const operationType: ShellOperationType = args.read_only ? 'read-only' : 'read-write';

    // Normalized, as "don't ask again" grants match folders by how they are spelled
    const workingDir = path.resolve(
        os.homedir(),
        cwd?.startsWith('~') ? path.join(os.homedir(), cwd.slice(1)) : cwd || '.',
    );

    // Validate working directory exists using cross-platform fs.stat
    try {
        const fs = await import('node:fs/promises');
        const stat = await fs.stat(workingDir);
        if (!stat.isDirectory()) {
            return {
                query,
                file: '',
                uri: '',
                compiled: `Error: Working directory is not a directory: ${workingDir}`,
            };
        }
    } catch (err) {
        // Directory doesn't exist or can't be accessed
        return {
            query,
            file: '',
            uri: '',
            compiled: `Error: Working directory does not exist: ${workingDir}`,
        };
    }

    // Clamp timeout to valid range
    const effectiveTimeout = Math.min(
        Math.max(Number(timeout) || DEFAULT_TIMEOUT_MS, 1000),
        MAX_TIMEOUT_MS
    );

    // Waits for a sandbox start under way. On Windows the first command that would run
    // sandboxed sets the sandbox up, prompting once.
    if (args.execution_mode !== 'direct') {
        await setUpSandboxOnFirstNeed();
    }

    // Check if sandbox is available (enabled AND supported platform)
    const sandboxAvailable = isSandboxActive();
    const isWindows = process.platform === 'win32';

    // Determine execution mode:
    // - If explicitly set to 'direct', use direct mode (requires confirmation)
    // - If explicitly set to 'sandbox' but sandbox not available, fall back to direct
    // - Default to sandbox if available, otherwise direct
    const requestedMode = args.execution_mode;
    let useSandbox = requestedMode === 'sandbox'
        ? sandboxAvailable  // Requested sandbox, use if available
        : requestedMode === 'direct'
            ? false  // Explicitly requested direct mode
            : sandboxAvailable;  // Default: use sandbox if available

    // Log if sandbox was requested but unavailable
    if (requestedMode === 'sandbox' && !sandboxAvailable) {
        log.debug(`Sandbox mode requested but unavailable, falling back to direct mode (requires confirmation)`);
    }

    // Files this run's sandbox refusals, so a rerun is not told of an earlier run's
    const commandId = crypto.randomUUID();

    // Wrap before deciding whether to ask: a command the sandbox cannot take goes to the user instead
    let sandboxed: SandboxedCommand | undefined;
    if (useSandbox) {
        try {
            sandboxed = await prepareSandboxedCommand(command, commandId, workingDir);
        } catch (error) {
            log.warn({ err: error }, 'Could not sandbox the command, asking to run it directly instead');
            useSandbox = false;
        }
    }

    // Request user confirmation if using direct mode (not sandboxed)
    // When using sandbox, security is enforced by the OS - skip confirmation
    if (!useSandbox) {
        const confirmResult = await requestOperationConfirmation(
            'execute_command',
            workingDir,
            options?.confirmationContext,
            {
                toolName: 'shell_command',
                toolArgs: {
                    command,
                    cwd: workingDir,
                    timeout: effectiveTimeout,
                    read_only: args.read_only,
                },
                operationSubType: operationType,
                commandInfo: {
                    command,
                    reason: justification,
                    workdir: workingDir,
                },
            }
        );

        if (!confirmResult.approved) {
            return {
                query,
                file: workingDir,
                uri: workingDir,
                compiled: `Command execution cancelled: ${confirmResult.denialReason || 'User denied the operation'}`,
            };
        }
    }

    try {
        // Determine shell command based on platform and sandbox mode
        let shellCmd: string[];
        let baseEnv: Record<string, string | undefined>;
        let startIn = workingDir;

        if (sandboxed) {
            shellCmd = sandboxed.cmd;
            baseEnv = sandboxed.env;
            startIn = sandboxed.cwd;
            log.debug(`Executing (sandboxed): ${command} in ${workingDir}`);
        } else if (isWindows) {
            shellCmd = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', command];
            baseEnv = process.env;
            log.debug(`Executing (no sandbox): ${command} in ${workingDir}`);
        } else {
            shellCmd = ['/bin/bash', '-c', command];
            baseEnv = process.env;
            log.debug(`Executing (no sandbox): ${command} in ${workingDir}`);
        }

        const env = await buildBundledRuntimeEnv(baseEnv);

        if (args.run_in_background) {
            const describeExit = sandboxed
                ? (exitCode: number, errors: string) => describeSandboxRefusals(commandId, { exitCode, errors })
                : undefined;
            return startInBackground({ command, justification, workingDir, startIn, shellCmd, env, query, describeExit }, options);
        }

        const proc = Bun.spawn({
            cmd: shellCmd,
            cwd: startIn,
            env,
            stdout: 'pipe',
            stderr: 'pipe',
            // On Unix its own process group, so a timeout takes what the command started
            // too. Killing the shell alone would leave a child holding the pipes.
            detached: !isWindows,
        });
        const stdoutCapture = captureOutput(proc.stdout);
        const stderrCapture = captureOutput(proc.stderr);

        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            terminateProcessGroup(proc.pid);
        }, effectiveTimeout);

        const exitCode = await proc.exited;
        clearTimeout(timer);
        const outputClosed = await Promise.race([
            Promise.all([stdoutCapture.closed, stderrCapture.closed]).then(() => true),
            Bun.sleep(OUTPUT_GRACE_MS).then(() => false),
        ]);

        const stdout = stdoutCapture.stop().trim();
        let stderr = stderrCapture.stop().trim();

        // Filter out known cosmetic xcrun cache creation warnings from stderr on macOS.
        // Sandbox works fine, just can't cache the SDK path lookup. Unable to disable it.
        if (useSandbox && stderr) {
            stderr = stderr
                .split('\n')
                .filter(line => !line.includes("error: couldn't create cache file") && !line.includes("xcrun_db"))
                .join('\n')
                .trim();
        }

        // Build output message
        let output = '';

        if (stdout) {
            output += stdout;
        }

        if (stderr) {
            if (output) output += '\n\n';
            output += `[stderr]\n${stderr}`;
        }

        if (!output) {
            output = '(no output)';
        }

        // Ahead of the output, which tool result truncation cuts from the end
        const status: string[] = [];
        if (exitCode !== 0 || timedOut) status.push(`[Exit code: ${exitCode}]`);
        if (timedOut) status.push(effectiveTimeout < MAX_TIMEOUT_MS
            ? `[Stopped at the ${effectiveTimeout}ms timeout. run_in_background has no time limit]`
            : `[Stopped at the ${effectiveTimeout}ms max timeout for foreground commands. run_in_background has no such time limit]`);
        if (!outputClosed) status.push('[A process this command started is still running. Its further output is not captured]');
        if (status.length > 0) output = `${status.join('\n')}\n\n${output}`;

        const refusals = sandboxed ? await describeSandboxRefusals(commandId, { exitCode, errors: stderr }) : '';
        if (refusals) {
            output += `\n\n${refusals}`;
            log.info({ command }, 'The sandbox refused part of a command');
        }

        log.debug(`Command completed with exit code ${exitCode}${refusals ? ' (refused by the sandbox)' : ''}`);

        return {
            query,
            file: workingDir,
            uri: workingDir,
            compiled: output,
        };
    } catch (error) {
        const errorMsg = `Error executing command: ${error instanceof Error ? error.message : String(error)}`;
        log.error({ err: error }, errorMsg);

        return {
            query,
            file: workingDir,
            uri: workingDir,
            compiled: errorMsg,
        };
    }
}

/**
 * Collect a stream until told to stop, then keep reading and discarding it. A process the
 * command left running may still hold the pipe, and would die of SIGPIPE if it were closed
 * or block once it filled.
 */
function captureOutput(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let text = '';
    let capturing = true;

    const closed = (async () => {
        const reader = stream.getReader();
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (capturing && text.length < MAX_CAPTURED_CHARS) text += decoder.decode(value, { stream: true });
        }
    })();

    return {
        closed,
        stop() {
            capturing = false;
            return text;
        },
    };
}

/**
 * Hand the command off and return its handle. Output goes to a log file the agent
 * reads with tail/grep, and the conversation is told when the command exits.
 */
function startInBackground(
    prepared: {
        command: string;
        justification?: string;
        workingDir: string;
        /** The folder the command starts in, workingDir as the sandbox spells it */
        startIn: string;
        shellCmd: string[];
        env: Record<string, string | undefined>;
        query: string;
        describeExit?: StartBackgroundProcessOptions['describeExit'];
    },
    options?: ShellCommandOptions,
): ShellCommandResult {
    const { command, justification, workingDir, startIn, shellCmd, env, query, describeExit } = prepared;
    const base = { query, file: workingDir, uri: workingDir };

    if (!options?.conversationId || !options?.user) {
        return { ...base, compiled: 'Error: a background command needs a conversation to report back to' };
    }

    try {
        const record = startBackgroundProcess({
            cmd: shellCmd,
            cwd: startIn,
            env,
            command,
            justification,
            conversationId: options.conversationId,
            user: options.user,
            describeExit,
        });

        return {
            ...base,
            compiled: [
                `Running in the background as pid ${record.pid}.`,
                `Output is appended to ${record.logPath} - read it with tail or grep through shell_command.`,
                'You will be told when it exits. Use stop_process to end it early.',
            ].join('\n'),
        };
    } catch (error) {
        const errorMsg = `Error starting background command: ${error instanceof Error ? error.message : String(error)}`;
        log.error({ err: error, command }, errorMsg);
        return { ...base, compiled: errorMsg };
    }
}

/**
 * Stop a background command and everything it spawned.
 *
 * A tool rather than a `kill` the agent could run itself: the sandbox permits signals
 * only within the same sandbox instance, and each shell_command is its own, so a
 * sandboxed kill fails with "Operation not permitted". The alternative would be
 * escalating to direct mode and prompting the user to stop Pipali's own process.
 */
export function stopProcess(args: StopProcessArgs): { compiled: string } {
    const pid = Number(args?.pid);
    if (!Number.isInteger(pid)) return { compiled: 'Error: pid is required' };

    const record = getBackgroundProcess(pid);
    if (!record) return { compiled: `Error: no background command with pid ${pid}` };
    if (!record.running) {
        return { compiled: `pid ${pid} already exited with code ${record.exitCode}. Its output is at ${record.logPath}.` };
    }

    stopBackgroundProcess(pid);
    return { compiled: `Stopped pid ${pid}. Its output so far is at ${record.logPath}.` };
}
