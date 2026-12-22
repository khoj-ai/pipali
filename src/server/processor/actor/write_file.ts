import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import {
    type ConfirmationContext,
    requestOperationConfirmation,
} from '../confirmation';
import { isPathWithinAllowedWrite } from '../../sandbox';
import { NETWORK_PATH_REFUSAL, openJudgedFile, overwriteFile, resolveLinks } from './actor.utils';
import { isNetworkPath } from '../../security';
import { isMemoryFile, memoryWriteError, stampProvenance } from '../../memory';
import { createChildLogger } from '../../logger';

const log = createChildLogger({ component: 'write_file' });

/**
 * Arguments for the write_file tool.
 */
export interface WriteFileArgs {
    /** The absolute path to the file to write (must be absolute, not relative) */
    path: string;
    /** The content to write to the file */
    content: string;
}

export interface WriteFileResult {
    query: string;
    file: string;
    uri: string;
    compiled: string;
}

/**
 * Options for write file operation
 */
export interface WriteFileOptions {
    /** Confirmation context for requesting user approval */
    confirmationContext?: ConfirmationContext;
    /** Conversation to credit as the origin of a new memory */
    conversationId?: string;
}

/**
 * Writes content to a file, creating it if it doesn't exist or overwriting if it does.
 *
 * Features:
 * - Creates parent directories if they don't exist
 * - Overwrites existing files
 * - UTF-8 encoding
 * - Optional user confirmation before writing files
 */
export async function writeFile(
    args: WriteFileArgs,
    options?: WriteFileOptions
): Promise<WriteFileResult> {
    const { path: filePath, content } = args;

    const query = `Write file: ${filePath}`;

    // Validate inputs
    if (!filePath) {
        return {
            query,
            file: filePath || '',
            uri: filePath || '',
            compiled: 'Error: path is required',
        };
    }

    if (isNetworkPath(filePath)) {
        return { query, file: filePath, uri: filePath, compiled: `Error: ${NETWORK_PATH_REFUSAL}` };
    }

    if (content === undefined || content === null) {
        return {
            query,
            file: filePath,
            uri: filePath,
            compiled: 'Error: content is required',
        };
    }

    try {
        // Resolve to absolute path (relative paths resolve relative to home folder)
        const absolutePath = path.isAbsolute(filePath)
            ? filePath
            : path.resolve(os.homedir(), filePath);

        // The file the write lands on, links resolved, is the one judged and written
        const target = await resolveLinks(absolutePath);
        const exists = await Bun.file(target).exists();

        // Validate and stamp before the size accounting below, so what is reported
        // matches what lands on disk
        let contentToWrite = content;
        if (isMemoryFile(absolutePath) || isMemoryFile(target)) {
            const rejection = memoryWriteError(content);
            if (rejection) {
                return { query, file: filePath, uri: filePath, compiled: rejection };
            }
            contentToWrite = stampProvenance(content, options?.conversationId);
        }

        const skipConfirmation = isPathWithinAllowedWrite(absolutePath) && isPathWithinAllowedWrite(target);
        const shownPath = target === path.resolve(absolutePath) ? filePath : target;

        // A write outside the allowed write directories is asked about
        if (!skipConfirmation) {
            const lineCount = contentToWrite.split('\n').length;
            const byteSize = Buffer.byteLength(contentToWrite, 'utf-8');
            const action = exists ? 'overwrite' : 'create';

            const confirmResult = await requestOperationConfirmation(
                'write_file',
                shownPath,
                options?.confirmationContext,
                {
                    toolName: 'write_file',
                    toolArgs: { path: filePath, content: `[${lineCount} lines, ${byteSize} bytes]` },
                    additionalMessage: `This will ${action} the file with ${lineCount} lines (${byteSize} bytes).`,
                    diff: {
                        filePath: shownPath,
                        newText: contentToWrite,
                        isNewFile: !exists,
                    },
                }
            );

            if (!confirmResult.approved) {
                return {
                    query,
                    file: filePath,
                    uri: filePath,
                    compiled: `Operation cancelled: ${confirmResult.denialReason || 'User denied the write operation'}`,
                };
            }
        }

        await fs.mkdir(path.dirname(target), { recursive: true });
        const handle = await openJudgedFile(target, { create: true });
        try {
            await overwriteFile(handle, contentToWrite);
        } finally {
            await handle.close();
        }

        const action = exists ? 'Updated' : 'Created';
        const lineCount = contentToWrite.split('\n').length;
        const byteSize = Buffer.byteLength(contentToWrite, 'utf-8');
        const message = `${action} ${filePath} (${lineCount} lines, ${byteSize} bytes)`;

        log.debug({ file: filePath, lines: lineCount, bytes: byteSize }, message);

        return {
            query,
            file: filePath,
            uri: filePath,
            compiled: message,
        };
    } catch (error) {
        const errorMsg = `Error writing file ${filePath}: ${error instanceof Error ? error.message : String(error)}`;
        log.error({ err: error }, errorMsg);

        return {
            query,
            file: filePath,
            uri: filePath,
            compiled: errorMsg,
        };
    }
}
