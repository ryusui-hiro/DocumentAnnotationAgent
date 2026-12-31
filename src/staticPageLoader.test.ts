import assert from 'node:assert/strict';
import test from 'node:test';
import { createPageLoader, nextPreviewPage, verifyPreviewLayout } from './staticPageLoader';

const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test('a single page becomes available before the rest of a large PDF is rendered', async () => {
  const started: number[] = [];
  const release = new Map<number, (value: string) => void>();
  const loader = createPageLoader({ pageCount: 120, maxBytes: 10_000, size: (value: string) => value.length,
    render: page => { started.push(page); return new Promise(resolve => release.set(page, resolve)); } });
  assert.deepEqual(started, []);
  const first = loader.get(1), next = loader.get(120), same = loader.get(1);
  await tick(); assert.deepEqual(started, [1]);
  release.get(1)!('first');
  assert.equal(await first, 'first'); assert.equal(await same, 'first');
  assert.equal(await loader.get(1), 'first');
  await tick(); assert.deepEqual(started, [1, 120]);
  release.get(120)!('last');
  assert.equal(await next, 'last');
  assert.deepEqual(started, [1, 120], 'unrequested pages were not rendered');
});

test('one failed page retains other results and cumulative preview bytes stay bounded', async () => {
  const loader = createPageLoader({ pageCount: 4, maxBytes: 6, size: (value: string) => value.length,
    render: async page => { if (page === 2) throw new Error('render failed'); return page === 4 ? 'x' : 'abc'; } });
  assert.equal(await loader.get(1), 'abc');
  await assert.rejects(loader.get(2), /render failed/);
  assert.equal(await loader.get(3), 'abc');
  await assert.rejects(loader.get(4), /memory limit/);
  assert.equal(await loader.get(1), 'abc');
  await assert.rejects(loader.get(0), /Page not found/);
  await assert.rejects(loader.get(5), /Page not found/);
});

test('aborting a caller does not cancel another caller sharing the same page', async () => {
  let release!: (value: string) => void;
  let signal!: AbortSignal;
  const loader = createPageLoader({ pageCount: 2, maxBytes: 100, size: (value: string) => value.length,
    render: (_page, active) => { signal = active; return new Promise(resolve => { release = resolve; }); } });
  const controller = new AbortController();
  const a = loader.get(1, controller.signal), b = loader.get(1);
  await tick(); controller.abort();
  await assert.rejects(a, { name: 'AbortError' }); assert.equal(signal.aborted, false);
  release('kept'); assert.equal(await b, 'kept');
});

test('switching documents cancels outstanding requests and a later request can retry', async () => {
  const started: number[] = [];
  const loader = createPageLoader({ pageCount: 3, maxBytes: 100, size: (value: string) => value.length, render: (page, signal) => {
    started.push(page);
    if (page !== 1) return Promise.resolve('ready');
    return new Promise<string>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  } });
  const controller = new AbortController();
  const a = loader.get(1, controller.signal), b = loader.get(2, controller.signal);
  await tick(); controller.abort();
  await Promise.all([assert.rejects(a, { name: 'AbortError' }), assert.rejects(b, { name: 'AbortError' })]);
  assert.equal(await loader.get(2), 'ready'); assert.deepEqual(started, [1, 2]);
});

test('moving to a distant page reprioritizes the next request, without renumbering pages', () => {
  const pending = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(nextPreviewPage(pending, 9), 9);
  assert.equal(nextPreviewPage(pending, 9), 8);
  assert.equal(nextPreviewPage(pending, 9), 10);
  assert.equal(nextPreviewPage(pending, 3), 3);
  assert.deepEqual(pending, [2, 4, 5, 6, 7]);
});

test('explicitly releasing ready previews restores capacity without touching another document', async () => {
  const renders: number[] = [];
  const loader = createPageLoader({ pageCount: 3, maxBytes: 6, size: (v: string) => v.length,
    render: async page => { renders.push(page); return 'abc'; } });
  let otherRenders = 0;
  const other = createPageLoader({ pageCount: 1, maxBytes: 3, size: (v: string) => v.length, render: async () => { otherRenders++; return 'xyz'; } });
  assert.equal(await other.get(1), 'xyz');
  await loader.get(1); await loader.get(2);
  await assert.rejects(loader.get(3), { code: 'PREVIEW_CAPACITY' });
  await loader.clearReady();
  assert.equal(await loader.get(3), 'abc');
  assert.equal(await loader.get(1), 'abc');
  await assert.rejects(loader.get(2), { code: 'PREVIEW_CAPACITY' });
  await loader.clearReady();
  assert.equal(await loader.get(2), 'abc');
  assert.equal(await other.get(1), 'xyz'); assert.equal(otherRenders, 1);
  assert.deepEqual(renders, [1,2,3,3,1,2,2]);
});

test('release waits for an existing shared render without cancelling a live consumer', async () => {
  let release!: (value: string) => void;
  const loader = createPageLoader({ pageCount: 2, maxBytes: 3, size: (v: string) => v.length,
    render: page => page === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve('xyz') });
  const abort = new AbortController();
  const a = loader.get(1, abort.signal), b = loader.get(1);
  await tick(); abort.abort(); await assert.rejects(a, { name: 'AbortError' });
  let cleared = false; const reset = loader.clearReady().then(() => { cleared = true; });
  await tick(); assert.equal(cleared, false);
  const next = loader.get(2);
  release('abc'); assert.equal(await b, 'abc'); await reset;
  assert.equal(await next, 'xyz');
  assert.equal(cleared, true);
});

test('a changed regenerated page cannot replace its verified layout', async () => {
  const verified = 'known-hash';
  verifyPreviewLayout(undefined, verified);
  verifyPreviewLayout(verified, verified);
  assert.throws(() => verifyPreviewLayout(verified, 'different'), { code: 'PREVIEW_LAYOUT_CHANGED', status: 409 });
  let mismatch = false;
  const loader = createPageLoader({ pageCount: 1, maxBytes: 5, size: (v: string) => v.length,
    render: async () => { verifyPreviewLayout(verified, mismatch ? 'different' : verified); return 'abc'; } });
  assert.equal(await loader.get(1), 'abc');
  await loader.clearReady(); mismatch = true;
  await assert.rejects(loader.get(1), { code: 'PREVIEW_LAYOUT_CHANGED' });
  mismatch = false; assert.equal(await loader.get(1), 'abc', 'the rejected preview was not cached');
});
