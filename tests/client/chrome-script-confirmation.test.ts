import { describe, expect, test } from 'bun:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import en from '../../src/client/i18n/locales/en.json';
import { ConfirmationToast } from '../../src/client/components/confirmation/ConfirmationToast';
import type { ConfirmationRequest } from '../../src/client/types/confirmation';

// The dialog's platform helpers read `window` as the module loads
Object.defineProperty(globalThis, 'window', { value: { matchMedia: () => ({ matches: false }) }, configurable: true });
const { ConfirmationDialog } = await import('../../src/client/components/confirmation/ConfirmationDialog');
delete (globalThis as Record<string, unknown>).window;

const i18n = i18next.createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });

const render = (element: ReactElement) =>
    renderToStaticMarkup(createElement(I18nextProvider, { i18n }, element)).replaceAll('&#x27;', "'");

const justification = 'Read the prices in the open cart to compare them with the saved quote';
const script = `() => {\n  const prices = [...document.querySelectorAll('.cart .price')];\n  return prices.map(el => el.textContent.trim());\n}`;

// The last line sits past where an ordinary argument is cut off
const scriptLine = (index: number) => script.split('\n')[index]!.replaceAll('>', '&gt;');

const mcpRequest = (toolName: string, toolArgs: Record<string, unknown>): ConfirmationRequest => ({
    requestId: 'r1',
    inputType: 'choice',
    title: 'Confirm',
    operation: 'mcp_tool_call',
    context: { toolName, toolArgs, operationType: 'unsafe' },
    options: [{ id: 'yes', label: 'Yes', style: 'primary' }],
});

const scriptCall = mcpRequest('chrome-browser__evaluate_script', { justification, function: script, operation_type: 'unsafe' });
const otherToolCall = mcpRequest('notes__create_note', { justification: 'its own meaning', body: 'x'.repeat(200) });

const dialog = (request: ConfirmationRequest) => render(createElement(ConfirmationDialog, { request, onRespond: () => {} }));
const toast = (request: ConfirmationRequest) => render(createElement(ConfirmationToast, {
    confirmation: { key: 'k', request, source: { type: 'chat', conversationId: 'c1', conversationTitle: 'Quote check' } },
    onRespond: () => {},
    onDismiss: () => {},
}));

describe('Chrome script confirmation', () => {
    test('the dialog and the toast lead with the justification, and the dialog lists the script whole', () => {
        const html = dialog(scriptCall);

        expect(html).toContain(`<div class="reason-content">${justification}</div>`);
        expect(html).not.toContain('<span class="mcp-arg-key">justification</span>');
        expect(html).toContain(scriptLine(2));
        expect(html.indexOf('reason-content')).toBeLessThan(html.indexOf('mcp-args-list'));

        expect(toast(scriptCall)).toContain(`<span class="toast-preview">${justification}</span>`);
    });

    test("another MCP tool's justification stays an argument, shortened as before", () => {
        const html = dialog(otherToolCall);

        expect(html).not.toContain('reason-content');
        expect(html).toContain('<span class="mcp-arg-key">justification</span>');
        expect(html).toContain('x'.repeat(120) + '…');
        expect(html).not.toContain('x'.repeat(121));
        expect(toast(otherToolCall)).toContain('justification: its own meaning');
    });

    test('a script call that skipped the justification still lists its script', () => {
        const old = mcpRequest('chrome-browser__evaluate_script', { function: script, operation_type: 'unsafe' });

        expect(dialog(old)).toContain('<span class="mcp-arg-key">function</span>');
        expect(dialog(old)).not.toContain('reason-content');
    });
});
