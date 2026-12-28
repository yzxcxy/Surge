import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarPlan, recordedLinks } from '../macos/Resources/calendar.mjs';

const original = { title:'看展', day:'2027-01-22', time:'11:45', location:'美术馆' };
const event = (fields = original, options = {}) => ({ id:'e', task:'', external:'ext', stamp:1, fields, ...options });
const tasks = (fields = original, state = 'live') => new Map([['t', { state, fields }]]);
const snapshot = (...events) => ({ calendar:'a', start:'2026-01-01', end:'2029-01-01', events });
const index = { version:1, calendar:'a', links:[{ id:'t', event:'e', external:'ext', base:original, detached:false }] };
const decide = (plan, choice) => ({ key:plan.review[0].key, choice });
const clean = result => {
  assert.deepEqual(result.changes, []);
  assert.deepEqual(result.edits, []);
  assert.deepEqual(result.review, []);
};

test('Calendar imports and exports once, then the encrypted base converges', () => {
  const other = { ...original, time:'', title:'全天' };
  const result = calendarPlan(tasks(), null, snapshot(event(other)), {}, () => 'from-cal');
  assert.deepEqual(result.changes, [{ id:'from-cal', fields:other }]);
  assert.deepEqual(result.edits, [{ task:'t', previous:'', fields:original }]);
  const written = event(original, { id:'event-2', task:'t', external:'ext2' });
  const next = recordedLinks(result, { t:written });
  const both = tasks().set('from-cal', { state:'live', fields:other });
  const second = calendarPlan(both, next, snapshot(event(other), written));
  clean(second);
  assert.deepEqual(second.state, next);
  assert.throws(() => recordedLinks(result, {}), /staleEvent/);
});

test('Concurrent edits to different fields merge without dropping an all-day or location edit', () => {
  const local = { ...original, title:'拍照', location:'' };
  const remote = { ...original, time:'', day:'2027-02-02' };
  const merged = { ...local, time:'', day:remote.day };
  const result = calendarPlan(tasks(local), index, snapshot(event(remote)));
  assert.deepEqual(result.changes, [{ id:'t', fields:merged }]);
  assert.deepEqual(result.edits, [{ task:'t', previous:'e', fields:merged }]);
  assert.deepEqual(result.review, []);
  const next = recordedLinks(result, { t:event(merged) });
  clean(calendarPlan(tasks(merged), next, snapshot(event(merged))));
});

test('Competing edits need a current decision and merge non-conflicting fields', () => {
  const local = { ...original, day:'2027-01-25', location:'二楼' };
  const remote = { ...original, time:'08:10', title:'参观' };
  const pending = calendarPlan(tasks(local), index, snapshot(event(remote)));
  assert.equal(pending.review[0].kind, 'changed');
  assert.deepEqual(pending.edits, []);
  assert.deepEqual(pending.changes, []);
  // JSON keys coming back through a Swift dictionary have no defined order.
  const reordered = Object.fromEntries(Object.entries(remote).reverse());
  const choice = decide(pending, 'calendar');
  const calendar = calendarPlan(tasks(local), index, snapshot(event(reordered)), choice);
  assert.deepEqual(calendar.changes[0].fields, { ...remote, location:local.location });
  const surge = calendarPlan(tasks(local), index, snapshot(event(remote)), decide(pending, 'surge'));
  assert.deepEqual(surge.edits[0].fields, { ...local, title:remote.title });
  const stale = calendarPlan(tasks(local), index, snapshot(event(remote, { stamp:5 })), choice);
  assert.equal(stale.review.length, 1);
  assert.deepEqual(stale.edits, []);
});

test('Missing events cannot erase tasks, recreate them or clear their plan without a user decision', () => {
  const plan = calendarPlan(tasks(), index, snapshot());
  assert.equal(plan.review[0].kind, 'missingEvent');
  assert.deepEqual([plan.changes, plan.edits], [[], []]);
  for (const action of ['unschedule', 'trash']) {
    const next = calendarPlan(tasks(), index, snapshot(), decide(plan, action));
    assert.deepEqual(next.changes, [{ id:'t', action }]);
    assert.equal(next.state.links.length, 0);
  }
  const create = calendarPlan(tasks(), index, snapshot(), decide(plan, 'recreate'));
  assert.equal(create.edits[0].previous, '');
  clean(calendarPlan(tasks(), index, snapshot(event()), decide(plan, 'trash')));
});

test('A deleted or unscheduled task never deletes a calendar item silently or imports it again', () => {
  for (const local of [new Map(), tasks(null)]) {
    const pending = calendarPlan(local, index, snapshot(event()));
    assert.equal(pending.review[0].kind, 'removedTask');
    assert.deepEqual(pending.edits, []);
    assert.deepEqual(pending.changes, []);
    const remove = calendarPlan(local, index, snapshot(event()), decide(pending, 'remove'));
    assert.deepEqual(remove.edits, [{ task:'t', previous:'e', fields:null }]);
    const keep = calendarPlan(local, index, snapshot(event()), decide(pending, 'keep'));
    clean(keep);
    clean(calendarPlan(local, keep.state, snapshot(event())));
  }
  clean(calendarPlan(new Map(), index, snapshot()));
});

test('Completed and archived tasks remain linked and do not overwrite their events', () => {
  const remote = event({ ...original, time:'10:00' });
  const result = calendarPlan(tasks(original, 'paused'), index, snapshot(remote));
  clean(result);
  assert.deepEqual(result.state, index);
  assert.deepEqual(calendarPlan(tasks(), result.state, snapshot(remote)).changes[0].fields, remote.fields);
  clean(calendarPlan(tasks(original, 'paused'), null, snapshot()));
});

test('An external identifier recovers a refreshed EventKit ID and keeps the association beyond discovery dates', () => {
  const future = { ...original, day:'2034-11-11' };
  const moved = event(future, { id:'regenerated' });
  const result = calendarPlan(tasks(), index, snapshot(moved));
  assert.equal(result.state.links[0].event, 'regenerated');
  assert.deepEqual(result.changes, [{ id:'t', fields:future }]);
  clean(calendarPlan(tasks(future), result.state, snapshot(moved)));
  clean(calendarPlan(tasks(future), null, snapshot(moved)));
});

test('Skipped meetings, recurring events and out-of-scope calendars are protected from writes', () => {
  const blocked = event(null, { external:'', task:'' });
  const result = calendarPlan(tasks(), index, snapshot(blocked));
  clean(result);
  assert.equal(result.skipped, 1);
  const other = calendarPlan(tasks(), index, { ...snapshot(), calendar:'new' });
  assert.equal(other.edits[0].previous, '');
  assert.deepEqual(other.review, []);
  clean(calendarPlan(tasks(original, 'blocked'), index, snapshot(event())));
});

test('A link left by an interrupted export is re-associated only for an exact match', () => {
  const linked = event(original, { task:'t' });
  const result = calendarPlan(tasks(), null, snapshot(linked));
  clean(result);
  assert.deepEqual(result.state, index);
  const stale = calendarPlan(tasks(), null, snapshot(event({ ...original, title:'另一个活动' }, { task:'t' })));
  clean(stale);
  assert.equal(stale.state.links.length, 0);
  assert.equal(stale.skipped, 1);
  const duplicate = calendarPlan(tasks(), null, snapshot(linked, { ...linked, id:'duplicate' }));
  clean(duplicate);
  assert.equal(duplicate.state.links.length, 0);
});
