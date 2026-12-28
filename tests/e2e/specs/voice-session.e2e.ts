/**
 * Voice Session Tests
 *
 * A session listening through a microphone that keeps hearing speech. The browser plays it a
 * recording, as each launch has one microphone.
 */

import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { test, expect } from '@playwright/test';
import { ChatPage } from '../helpers/page-objects';
import { signedInAs } from '../helpers/signed-in';
import { encodeWavPcm16 } from '../../../src/client/utils/voice/voice-pcm';

/** Speech, as the voice detector hears it: a loud half second, then the pause that ends a segment */
const SAMPLE_RATE = 16_000;
const recording = join(tmpdir(), 'pipali-e2e-speech.wav');
const samples = Float32Array.from({ length: SAMPLE_RATE * 2 }, (_, i) => i < SAMPLE_RATE / 2 ? Math.random() - 0.5 : 0);
writeFileSync(recording, encodeWavPcm16(samples, SAMPLE_RATE));

test.use({
    permissions: ['microphone'],
    launchOptions: {
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${recording}`],
    },
});

const lastingErrors = [
    {
        name: 'the account is out of credits',
        status: 402,
        body: {
            error: 'Insufficient credits.',
            code: 'billing_error',
            billing: { code: 'insufficient_credits', message: 'Insufficient credits.', card_bonus_usd: 20 },
        },
        card: 'Free Credits Used Up',
    },
    { name: 'the user is signed out', status: 401, body: { error: 'Please sign in again.', code: 'auth_error' }, card: 'Session Expired' },
    { name: 'no speech provider is set up', status: 503, body: { error: 'No provider is configured for voice', code: 'voice_unavailable' }, card: null },
];

for (const { name, status, body, card } of lastingErrors) {
    test(`listening stops once ${name}, and the chat ${card ? 'says why' : 'stays as it was'}`, async ({ page }) => {
        await signedInAs(page, 'admin');
        let transcriptions = 0;
        await page.route('**/api/voice/transcribe', (route) => {
            transcriptions++;
            // Speech nobody addressed to Pipali, then the refusal
            return transcriptions === 1 ? route.fulfill({ json: { text: 'so anyway' } }) : route.fulfill({ status, json: body });
        });
        await new ChatPage(page).goto();
        // Marked, to tell Home from the look-alike new chat it could be swapped for
        await page.locator('.home-empty').evaluate((home) => { home.dataset.marked = ''; });
        await page.getByRole('button', { name: 'Enable voice mode' }).click();

        const asleep = page.getByRole('button', { name: 'Voice asleep — tap to wake' });
        await expect(asleep).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('.billing-message-title')).toHaveText(card ? [card] : []);
        await expect(page.locator('.home-empty[data-marked]')).toHaveCount(card ? 0 : 1);

        // The microphone hears more speech in this time, which is no longer sent
        await page.waitForTimeout(5_000);
        expect(transcriptions).toBe(2);

        // It can be woken once that is sorted out
        await asleep.click();
        await expect.poll(() => transcriptions).toBeGreaterThan(2);
    });
}
