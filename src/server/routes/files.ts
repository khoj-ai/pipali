/**
 * Local file routes for the chat UI: images referenced inline, the source of files the
 * viewer panel renders, and the check the desktop app makes before opening a path.
 *
 * All routes share one resolver: neither a path nor its realpath may match the read deny-list
 * the agent's own view_file consults, so any file the agent reads without asking can be
 * shown. The viewer has no user to ask, so a protected path is refused outright.
 *
 * The content route never emits text/html. Whatever the file's extension, the body is
 * text/plain with nosniff and a sandboxing CSP, so the URL opened directly in a tab shows
 * source rather than a page running on the API's origin. The client decides how to render.
 * A Word document has no source to show, so it goes out as the HTML mammoth makes of it,
 * under the same headers.
 */

import os from 'os';
import path from 'path';
import type { Stats } from 'fs';
import { realpath, stat } from 'fs/promises';
import { Hono } from 'hono';
import mammoth from 'mammoth';
import { isPathDeniedForRead } from '../sandbox';
import { isNetworkPath } from '../security';
import { expandPath } from '../utils';
import { createChildLogger } from '../logger';

const log = createChildLogger({ component: 'files-routes' });

const files = new Hono();

const IMAGE_MIME: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp',
};

export const MAX_CONTENT_BYTES = 10 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8 * 1024;

type ReadablePath =
    | { ok: true; realPath: string; info: Stats }
    | { ok: false; status: 403 | 404; error: string };

/** Where a path really leads, when the agent's own view_file may read it without asking */
async function resolveReadablePath(filePath: string): Promise<ReadablePath> {
    // Judged as requested, since a mapped drive's realpath is a share's
    if (isNetworkPath(filePath)) {
        return { ok: false, status: 403, error: 'Network paths are not served' };
    }
    // ~ and home-relative paths, as the file tools read them and the model writes them
    const expanded = expandPath(filePath);
    const resolved = path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(os.homedir(), expanded);
    // Checked before realpath so a protected path is refused without revealing whether it exists
    if (isPathDeniedForRead(resolved)) {
        return { ok: false, status: 403, error: 'Path is protected' };
    }

    let real: string;
    try {
        real = await realpath(resolved);
    } catch {
        return { ok: false, status: 404, error: 'File not found' };
    }
    if (isPathDeniedForRead(real)) {
        return { ok: false, status: 403, error: 'Path is protected' };
    }
    return { ok: true, realPath: real, info: await stat(real) };
}

async function resolveServableFile(filePath: string): Promise<ReadablePath> {
    const readable = await resolveReadablePath(filePath);
    if (readable.ok && !readable.info.isFile()) return { ok: false, status: 404, error: 'File not found' };
    return readable;
}

// Serve local image files referenced in model responses
files.get('/', async (c) => {
    const filePath = c.req.query('path');
    if (!filePath) return c.json({ error: 'Missing path parameter' }, 400);

    const ext = path.extname(filePath).toLowerCase();
    if (!IMAGE_MIME[ext]) return c.json({ error: 'Only image files can be served' }, 403);

    const file = await resolveServableFile(filePath);
    if (!file.ok) return c.json({ error: file.error }, file.status);

    try {
        return c.body(await Bun.file(file.realPath).arrayBuffer(), 200, {
            'Content-Type': IMAGE_MIME[ext],
            'Cache-Control': 'private, max-age=3600',
        });
    } catch (err) {
        log.error({ err, path: file.realPath }, 'Failed to serve file');
        return c.json({ error: 'Failed to read file' }, 500);
    }
});

// Converting holds several times a document's unpacked size, and a small file can unpack huge
const MAX_UNPACKED_DOCX_BYTES = 5 * MAX_CONTENT_BYTES;

/**
 * What a zip's files add up to unpacked, as its central directory records them, or undefined
 * when there is no directory to read, which leaves reporting that to the converter.
 */
export function unpackedZipSize(bytes: Uint8Array): number | undefined {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The directory's end record closes the file, after a comment of up to 64 KiB
    for (let end = bytes.length - 22; end >= Math.max(0, bytes.length - 22 - 0xffff); end--) {
        if (view.getUint32(end, true) !== 0x06054b50) continue;
        const entries = view.getUint16(end + 10, true);
        let entry = view.getUint32(end + 16, true);
        // Only an archive of gigabytes or 65535 files needs the 64-bit format
        if (entries === 0xffff || entry === 0xffffffff) return Infinity;
        let total = 0;
        for (let i = 0; i < entries; i++) {
            if (entry + 46 > bytes.length || view.getUint32(entry, true) !== 0x02014b50) return undefined;
            total += view.getUint32(entry + 24, true);
            entry += 46 + view.getUint16(entry + 28, true) + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
        }
        return total;
    }
    return undefined;
}

/** The HTML mammoth makes of a Word document, or null when it cannot read the file as one */
async function docxToHtml(bytes: Uint8Array, filePath: string): Promise<string | null> {
    try {
        // A style map a document carries can name any element, <style> included
        const { value, messages } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) }, { includeEmbeddedStyleMap: false });
        if (messages.length) log.debug({ messages, path: filePath }, 'Document converted with warnings');
        return value;
    } catch (err) {
        log.warn({ err, path: filePath }, 'Could not convert document');
        return null;
    }
}

// Source of a text file for the viewer panel, always as inert plain text
files.get('/content', async (c) => {
    const filePath = c.req.query('path');
    if (!filePath) return c.json({ error: 'Missing path parameter' }, 400);

    const file = await resolveServableFile(filePath);
    if (!file.ok) return c.json({ error: file.error }, file.status);
    if (file.info.size > MAX_CONTENT_BYTES) return c.json({ error: 'File too large to view' }, 413);

    try {
        const bytes = new Uint8Array(await Bun.file(file.realPath).arrayBuffer());
        let body: Uint8Array<ArrayBuffer> | string = bytes;
        if (path.extname(filePath).toLowerCase() === '.docx') {
            if ((unpackedZipSize(bytes) ?? 0) > MAX_UNPACKED_DOCX_BYTES) return c.json({ error: 'File too large to view' }, 413);
            const html = await docxToHtml(bytes, file.realPath);
            if (html === null) return c.json({ error: 'Document could not be read' }, 422);
            body = html;
        } else if (bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
            return c.json({ error: 'Binary files cannot be viewed as text' }, 415);
        }
        return c.body(body, 200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': 'sandbox',
            'Cache-Control': 'no-store',
            // The absolute path behind a ~ or home-relative request, for the client to show and open
            'X-File-Path': file.realPath,
        });
    } catch (err) {
        log.error({ err, path: file.realPath }, 'Failed to serve file content');
        return c.json({ error: 'Failed to read file' }, 500);
    }
});

// Where the desktop app may open a file or folder with its default application
files.get('/openable', async (c) => {
    const filePath = c.req.query('path');
    if (!filePath) return c.json({ error: 'Missing path parameter' }, 400);

    const readable = await resolveReadablePath(filePath);
    if (!readable.ok) return c.json({ error: readable.error }, readable.status);
    return c.json({ path: readable.realPath });
});

export default files;
