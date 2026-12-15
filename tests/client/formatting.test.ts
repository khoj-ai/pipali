import { test, expect, describe } from 'bun:test';
import { conversationPeriod, formatConversationAge, formatMessageTime, formatRunDuration } from '../../src/client/utils/formatting';

describe('formatMessageTime', () => {
    const now = new Date('2026-03-15T18:00:00');

    test('shows only the time for messages sent today', () => {
        expect(formatMessageTime('2026-03-15T09:05:00', 'en-US', now)).toBe('9:05 AM');
    });

    test('names the weekday within the past week', () => {
        // Saturday the 15th, so the 12th is the Thursday before it
        expect(formatMessageTime('2026-03-12T09:05:00', 'en-US', now)).toBe('Thu 9:05 AM');
    });

    test('falls back to the date beyond a week, without the year inside it', () => {
        expect(formatMessageTime('2026-01-04T09:05:00', 'en-US', now)).toBe('Jan 4, 9:05 AM');
    });

    test('carries the year for an older conversation', () => {
        expect(formatMessageTime('2025-11-20T09:05:00', 'en-US', now)).toBe('Nov 20, 2025, 9:05 AM');
    });

    test('returns nothing it cannot read', () => {
        expect(formatMessageTime('not a date', 'en-US', now)).toBe('');
    });
});

describe('formatConversationAge', () => {
    const now = new Date('2026-03-15T18:00:00');

    test('counts up through minutes, hours, days and weeks, then names the date', () => {
        expect(formatConversationAge('2026-03-15T17:59:30', 'en-US', now)).toBe('now');
        expect(formatConversationAge('2026-03-15T17:15:00', 'en-US', now)).toBe('45m');
        expect(formatConversationAge('2026-03-15T06:00:00', 'en-US', now)).toBe('12h');
        expect(formatConversationAge('2026-03-12T18:00:00', 'en-US', now)).toBe('3d');
        expect(formatConversationAge('2026-02-25T18:00:00', 'en-US', now)).toBe('2w');
        expect(formatConversationAge('2026-01-04T09:05:00', 'en-US', now)).toBe('Jan 4');
    });

    test('trades the day for the year on an older conversation', () => {
        expect(formatConversationAge('2025-11-20T09:05:00', 'en-US', now)).toBe('Nov 2025');
    });
});

describe('conversationPeriod', () => {
    const now = new Date('2026-03-15T18:00:00');
    const labels = { today: 'Today', yesterday: 'Yesterday', previous7Days: 'Previous 7 days', previous30Days: 'Previous 30 days' };
    const period = (timestamp: string) => conversationPeriod(timestamp, labels, 'en-US', now);

    test('buckets by calendar day, not by hours elapsed', () => {
        expect(period('2026-03-15T00:30:00')).toBe('Today');
        expect(period('2026-03-14T23:00:00')).toBe('Yesterday');
        expect(period('2026-03-09T12:00:00')).toBe('Previous 7 days');
        expect(period('2026-03-08T12:00:00')).toBe('Previous 30 days');
    });

    test('names the month beyond 30 days, with the year once it differs', () => {
        expect(period('2026-02-01T12:00:00')).toBe('February');
        expect(period('2025-12-01T12:00:00')).toBe('December 2025');
    });
});

describe('formatRunDuration', () => {
    test('grows units as a run wears on, padding once minutes appear', () => {
        expect(formatRunDuration(0)).toBe('0s');
        expect(formatRunDuration(59_400)).toBe('59s');
        expect(formatRunDuration(60_000)).toBe('1m 00s');
        expect(formatRunDuration(134_000)).toBe('2m 14s');
        expect(formatRunDuration(3_600_000)).toBe('1h 00m');
        expect(formatRunDuration(3_780_000)).toBe('1h 03m');
    });
});
