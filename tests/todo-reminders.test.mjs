import assert from 'node:assert/strict';
import test from 'node:test';
import { reminderNotificationId, reminderOccurrences } from '../web/todo-reminders.mjs';

test('one-time reminders skip past times and daily repeats start on the chosen date', () => {
  const anchor = new Date(2026, 10, 17, 9, 30).getTime();
  assert.deepEqual(reminderOccurrences(anchor, 'none', false, anchor - 60_000), [anchor]);
  assert.deepEqual(reminderOccurrences(anchor, 'none', false, anchor + 60_000), []);
  const daily = reminderOccurrences(anchor, 'daily', false, anchor - 86_400_000);
  assert.equal(daily[0], anchor);
  assert.equal(daily[1], new Date(2026, 10, 18, 9, 30).getTime());
});

test('monthly repeats skip dates missing the selected day', () => {
  const anchor = new Date(2026, 0, 31, 8).getTime();
  const dates = reminderOccurrences(anchor, 'monthly', false, anchor - 60_000);
  assert.equal(dates[0], anchor);
  assert.equal(dates[1], new Date(2026, 2, 31, 8).getTime());
});

test('a long-running daily reminder still schedules future alarms after 4000 days', () => {
  const anchor = new Date(2012, 1, 29, 8).getTime();
  const now = new Date(2026, 11, 26, 13).getTime();
  assert.deepEqual(reminderOccurrences(anchor, 'daily', false, now, 2), [
    new Date(2026, 11, 27, 8).getTime(), new Date(2026, 11, 28, 8).getTime()
  ]);
});

test('calendar jumps honor leap day and the original weekday across DST changes', t => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  process.env.TZ = 'America/New_York';
  const beginning = new Date(2026, 2, 1, 9).getTime();
  const before = new Date(2026, 2, 8, 8, 59).getTime();
  const after = new Date(2026, 2, 8, 9, 1).getTime();
  assert.deepEqual(reminderOccurrences(beginning, 'weekly', false, before, 1), [new Date(2026, 2, 8, 9).getTime()]);
  assert.deepEqual(reminderOccurrences(beginning, 'weekly', false, after, 1), [new Date(2026, 2, 15, 9).getTime()]);
  const leap = new Date(2012, 1, 29, 8).getTime();
  assert.deepEqual(reminderOccurrences(leap, 'yearly', false, after, 1), [new Date(2028, 1, 29, 8).getTime()]);
});

test('lunar yearly reminders follow the Chinese calendar', () => {
  const newYear2026 = new Date(2026, 1, 17, 9).getTime();
  const dates = reminderOccurrences(newYear2026, 'yearly', true, newYear2026 + 60_000);
  assert.equal(dates[0], new Date(2027, 1, 7, 9).getTime());
  assert.equal(dates[1], new Date(2028, 0, 26, 9).getTime());
  assert.deepEqual(reminderOccurrences(newYear2026, 'yearly', true, newYear2026 + 60_000, 1), dates.slice(0, 1));
});

test('requesting a short preview preserves notification limits and selection', () => {
  const when = new Date(2026, 0, 31, 0).getTime();
  for (const [rule, limit] of Object.entries({ none: 1, daily: 90, weekly: 52, monthly: 24, yearly: 8 })) {
    const full = reminderOccurrences(when, rule, false, when - 1000);
    assert.equal(full.length, limit);
    assert.deepEqual(reminderOccurrences(when, rule, false, when - 1000, 1), [when]);
    assert.deepEqual(reminderOccurrences(when, rule, false, when - 1000, 3), full.slice(0, 3));
    assert.deepEqual(reminderOccurrences(when, rule, false, when - 1000, 500), full);
    assert.deepEqual(reminderOccurrences(when, rule, false, when - 1000, 0), []);
  }
});

test('notification identifiers are stable positive Android integers', () => {
  const first = reminderNotificationId('a-note', 123);
  assert.equal(first, reminderNotificationId('a-note', 123));
  assert.notEqual(first, reminderNotificationId('a-note', 124));
  assert.ok(first > 0 && first <= 2147483647);
});
