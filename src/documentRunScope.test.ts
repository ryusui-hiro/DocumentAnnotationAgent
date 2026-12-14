import assert from 'node:assert/strict';
import test from 'node:test';
import { createDocumentRunScope } from './documentRunScope';

test('switching documents synchronously invalidates late analysis and approval effects', async () => {
  const scope = createDocumentRunScope<{ id: string }>();
  const a = { id: 'A' }, b = { id: 'B' };
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const events: string[] = [];
  scope.open(a);
  const isCurrentA = scope.capture(a);
  const oldRun = (async () => {
    try {
      await wait;
      if (isCurrentA()) events.push('old result');
    } finally {
      if (isCurrentA()) events.push('clear busy');
    }
  })();
  scope.invalidate();
  assert.equal(isCurrentA(), false, 'start of a pending switch invalidates immediately');
  scope.open(b);
  const isCurrentB = scope.capture(b);
  if (isCurrentA()) events.push('old stream');
  release();
  await oldRun;
  assert.equal(isCurrentB(), true);
  assert.deepEqual(events, []);
});

test('reopening even the same object does not revive a prior run or a stale render closure', () => {
  const scope = createDocumentRunScope<{ id: string }>();
  const a = { id: 'A' }, b = { id: 'B' };
  scope.open(a);
  const beforeSwitch = scope.capture(a);
  scope.open(b);
  assert.equal(scope.capture(a)(), false);
  scope.open(a);
  assert.equal(beforeSwitch(), false);
  const fresh = scope.capture(a);
  assert.equal(scope.open(a), false);
  assert.equal(fresh(), true);
});

test('a newer analysis in the same document owns the continuation and cleanup', () => {
  const scope = createDocumentRunScope<{ id: string }>();
  const active = { id: 'A' };
  scope.open(active);
  const first = scope.begin(active);
  assert.equal(first(), true);
  const wrong = scope.begin({ id: 'B' });
  assert.equal(wrong(), false);
  assert.equal(first(), true, 'a call from a stale document does not cancel the current run');
  const next = scope.begin(active);
  assert.equal(first(), false);
  assert.equal(next(), true);
});
