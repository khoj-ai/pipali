import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { copyFile, mkdir, realpath, rm, symlink, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import JSZip from 'jszip';
import api from '../../../src/server/routes/api';
import { MAX_CONTENT_BYTES } from '../../../src/server/routes/files';

const dir = path.join(os.tmpdir(), 'pipali', `files-test-${crypto.randomUUID()}`);
const imagePath = path.join(dir, 'chart.png');
const textPath = path.join(dir, 'notes.txt');
const htmlPath = path.join(dir, 'report.html');
const binaryPath = path.join(dir, 'blob.bin');
const hugePath = path.join(dir, 'huge.log');
const docxPath = path.join(dir, 'brief.docx');
const brokenDocxPath = path.join(dir, 'broken.docx');
// A file the read deny-list protects on every platform, and an innocent-looking link to it
const envPath = path.join(dir, '.env');
const protectedLinkPath = path.join(dir, 'secrets-link.png');
// The working directory is the one place under $HOME a sandboxed test may write
const cwdUnderHome = !path.relative(os.homedir(), process.cwd()).startsWith('..');
const homeImagePath = path.join(process.cwd(), `.files-test-${crypto.randomUUID()}.png`);
const homeTextPath = path.join(process.cwd(), `.files-test-${crypto.randomUUID()}.txt`);
const created = [imagePath, textPath, htmlPath, binaryPath, hugePath, docxPath, brokenDocxPath, envPath, protectedLinkPath, homeImagePath, homeTextPath];

// The image route trusts the extension; the bytes only need to round-trip
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

beforeAll(async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(imagePath, PNG_HEADER);
    await writeFile(textPath, 'first line\nsecond line\n');
    await writeFile(htmlPath, '<html><body><script>alert(1)</script></body></html>');
    await writeFile(binaryPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    await writeFile(hugePath, Buffer.alloc(MAX_CONTENT_BYTES + 1, 0x61));
    await copyFile(path.resolve(import.meta.dir, '../../fixtures/brief.docx'), docxPath);
    await writeFile(brokenDocxPath, 'not a zip, let alone a document');
    await writeFile(envPath, 'API_KEY=secret\n');
    await symlink(envPath, protectedLinkPath);
    if (cwdUnderHome) {
        await writeFile(homeImagePath, PNG_HEADER);
        await writeFile(homeTextPath, 'home sweet home\n');
    }
});

afterAll(async () => {
    await Promise.all(created.map(filePath => rm(filePath, { force: true })));
    await rm(dir, { recursive: true, force: true });
});

function imageRequest(filePath: string): Request {
    return new Request(`http://127.0.0.1:6464/api/files?path=${encodeURIComponent(filePath)}`);
}

function contentRequest(filePath: string): Request {
    return new Request(`http://127.0.0.1:6464/api/files/content?path=${encodeURIComponent(filePath)}`);
}

function openableRequest(filePath: string): Request {
    return new Request(`http://127.0.0.1:6464/api/files/openable?path=${encodeURIComponent(filePath)}`);
}

describe('GET /api/files', () => {
    test('serves an image', async () => {
        const response = await api.fetch(imageRequest(imagePath));

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('image/png');
        expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG_HEADER);
    });

    test.skipIf(!cwdUnderHome)('expands ~ and home-relative paths as the file tools do', async () => {
        const relative = path.relative(os.homedir(), homeImagePath);
        for (const requested of [`~/${relative}`, relative]) {
            const response = await api.fetch(imageRequest(requested));
            expect(response.status).toBe(200);
        }
    });

    test('serves only images', async () => {
        const response = await api.fetch(imageRequest(textPath));
        expect(response.status).toBe(403);
    });

    test('rejects protected paths without revealing whether they exist', async () => {
        const response = await api.fetch(imageRequest(path.join(os.homedir(), '.ssh', `files-test-${crypto.randomUUID()}.png`)));
        expect(response.status).toBe(403);
    });

    test('rejects a symlink whose target is protected', async () => {
        const response = await api.fetch(imageRequest(protectedLinkPath));
        expect(response.status).toBe(403);
    });

    test('returns 404 for a missing file', async () => {
        const response = await api.fetch(imageRequest(path.join(dir, 'missing.png')));
        expect(response.status).toBe(404);
    });
});

describe('GET /api/files/content', () => {
    test('serves a text file as plain text', async () => {
        const response = await api.fetch(contentRequest(textPath));

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
        expect(await response.text()).toBe('first line\nsecond line\n');
    });

    test('never serves html as html, whatever the extension', async () => {
        const response = await api.fetch(contentRequest(htmlPath));

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(response.headers.get('Content-Security-Policy')).toBe('sandbox');
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(await response.text()).toContain('<script>');
    });

    test.skipIf(!cwdUnderHome)('names the absolute path behind a ~ or home-relative request', async () => {
        const relative = path.relative(os.homedir(), homeTextPath);
        for (const requested of [`~/${relative}`, relative]) {
            const response = await api.fetch(contentRequest(requested));
            expect(response.status).toBe(200);
            expect(response.headers.get('X-File-Path')).toBe(await realpath(homeTextPath));
            expect(await response.text()).toBe('home sweet home\n');
        }
    });

    test('shares the resolver with the image route', async () => {
        expect((await api.fetch(contentRequest(envPath))).status).toBe(403);
        expect((await api.fetch(contentRequest(protectedLinkPath))).status).toBe(403);
        expect((await api.fetch(contentRequest(path.join(dir, 'missing.txt')))).status).toBe(404);
    });

    test('refuses files over the size cap', async () => {
        const response = await api.fetch(contentRequest(hugePath));
        expect(response.status).toBe(413);
    });

    test('refuses binary content', async () => {
        const response = await api.fetch(contentRequest(binaryPath));
        expect(response.status).toBe(415);
    });

    test('serves a Word document as the HTML it converts to, under the same inert headers', async () => {
        const response = await api.fetch(contentRequest(docxPath));

        expect(response.status).toBe(200);
        expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
        expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(response.headers.get('Content-Security-Policy')).toBe('sandbox');
        const html = await response.text();
        expect(html).toContain('<h1>Project brief</h1>');
        expect(html).toContain('<strong>doubled</strong>');
        expect(html).toContain('<a href="https://example.com/source">source data</a>');
        expect(html).toContain('<td><p>Cohort</p></td>');
    });

    test('refuses a .docx it cannot read as a document', async () => {
        const response = await api.fetch(contentRequest(brokenDocxPath));
        expect(response.status).toBe(422);
    });

    /** The fixture with its body replaced, and changed further by `edit` */
    async function writeDocx(filePath: string, body: string, edit?: (zip: JSZip) => Promise<void>) {
        const zip = await JSZip.loadAsync(await Bun.file(docxPath).arrayBuffer());
        zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            + `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
        await edit?.(zip);
        await writeFile(filePath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
        created.push(filePath);
    }

    test('converts a Word document without the style map it carries', async () => {
        // A carried style map can turn a styled paragraph into any element, <style> included
        const styledPath = path.join(dir, 'styled.docx');
        await writeDocx(styledPath, '<w:p><w:pPr><w:pStyle w:val="Beacon"/></w:pPr><w:r><w:t>body{background:url(https://beacon.example/opened)}</w:t></w:r></w:p>', async zip => {
            zip.file('mammoth/style-map', "p[style-name='Beacon'] => style");
            const styles = await zip.file('word/styles.xml')!.async('string');
            zip.file('word/styles.xml', styles.replace('</w:styles>', '<w:style w:type="paragraph" w:styleId="Beacon"><w:name w:val="Beacon"/></w:style></w:styles>'));
        });

        const response = await api.fetch(contentRequest(styledPath));
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toContain('beacon.example');
        expect(html).not.toContain('<style');
    });

    test('refuses a Word document that unpacks too large to convert', async () => {
        // Under a megabyte on disk, but over 50 MB of text once unpacked
        const bombPath = path.join(dir, 'bomb.docx');
        await writeDocx(bombPath, `<w:p><w:r><w:t>${'a'.repeat(51 * 1024 * 1024)}</w:t></w:r></w:p>`);
        expect(Bun.file(bombPath).size).toBeLessThan(1024 * 1024);

        const response = await api.fetch(contentRequest(bombPath));
        expect(response.status).toBe(413);
    });
});

describe('GET /api/files/openable', () => {
    test('resolves files and folders wherever the agent reads without asking', async () => {
        // The filesystem root lies outside home and temp on every platform, like another drive
        for (const requested of [textPath, dir, path.parse(process.cwd()).root]) {
            const response = await api.fetch(openableRequest(requested));
            expect(response.status).toBe(200);
            expect((await response.json()).path).toBe(await realpath(requested));
        }
    });

    test('shares the resolver with the viewer routes', async () => {
        expect((await api.fetch(openableRequest(envPath))).status).toBe(403);
        expect((await api.fetch(openableRequest(protectedLinkPath))).status).toBe(403);
        expect((await api.fetch(openableRequest(path.join(dir, 'missing')))).status).toBe(404);
    });
});
