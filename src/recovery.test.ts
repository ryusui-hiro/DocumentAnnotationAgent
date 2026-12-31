import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createAutosave, type RecoveryCopy, type RecoveryState, type RecoveryStore } from './bench/recovery';

const copy = (version: string): RecoveryCopy => ({ version, savedAtMs: 100, bytes: 1, damaged: false });

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const unused = async (): Promise<never> => {
  throw new Error('unexpected store call');
};

function setup(t: TestContext, onReport?: (state: RecoveryState) => void, start: string | null = 'v0') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: {
    expected: string | null;
    content: string;
    ok(version: string): void;
    fail(error: unknown): void;
  }[] = [];
  const states: RecoveryState[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const store: RecoveryStore = {
    status: unused,
    read: unused,
    discard: unused,
    save: (expected, content) =>
      new Promise<RecoveryCopy>((resolve, reject) => {
        maxInFlight = Math.max(maxInFlight, ++inFlight);
        calls.push({
          expected,
          content,
          ok(version) {
            inFlight--;
            resolve({ version, savedAtMs: 1, bytes: content.length, damaged: false });
          },
          fail(error) {
            inFlight--;
            reject(error);
          },
        });
      }),
  };
  const queue = createAutosave(store, start, (state) => {
    states.push(state);
    onReport?.(state);
  });
  return {
    queue,
    calls,
    states,
    last: () => states.at(-1)?.kind,
    maxInFlight: () => maxInFlight,
    async tick(ms: number) {
      t.mock.timers.tick(ms);
      await settle();
    },
  };
}

test('continuous edits share one deadline and serialize only the newest capture', async (t) => {
  const h = setup(t, undefined, null);
  let serialized = 0;
  h.queue.changed(() => {
    serialized++;
    return 'A';
  });
  await h.tick(1999);
  h.queue.changed(() => {
    serialized++;
    return 'B';
  });
  assert.equal(serialized, 0);
  await h.tick(1);
  assert.equal(serialized, 1);
  assert.deepEqual(
    h.calls.map((c) => [c.expected, c.content]),
    [[null, 'B']],
  );
  h.calls[0].ok('v1');
  await settle();
  assert.equal(h.last(), 'saved');
  assert.equal(h.queue.current(), 'v1');
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);
});

test('a save slower than the delay does not stall later edits', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  await h.tick(2000);
  h.queue.changed(() => 'b');
  h.queue.changed(() => 'c');
  await h.tick(10_000);
  assert.equal(h.calls.length, 1);
  h.calls[0].ok('v1');
  await settle();
  assert.equal(h.last(), 'pending');
  assert.ok(!h.states.some((state) => state.kind === 'saved'));
  await h.tick(2000);
  assert.deepEqual([h.calls[1].expected, h.calls[1].content], ['v1', 'c']);
  h.calls[1].ok('v2');
  await settle();
  assert.equal(h.last(), 'saved');
  assert.equal(h.maxInFlight(), 1);
});

test('an edit is kept wherever it lands around settlement', async (t) => {
  for (const outcome of ['ok', 'fail'] as const) {
    for (let turns = 0; turns <= 8; turns++) {
      await t.test(`${outcome}, ${turns} microtasks later`, async (t) => {
        const h = setup(t);
        h.queue.changed(() => 'a');
        await h.tick(2000);
        if (outcome === 'ok') h.calls[0].ok('v1');
        else h.calls[0].fail('unavailable');
        for (let i = 0; i < turns; i++) await Promise.resolve();
        assert.equal(
          h.queue.changed(() => 'b'),
          true,
        );
        await settle();
        assert.notEqual(h.last(), 'saved');
        await h.tick(2000);
        assert.equal(h.calls.length, 2);
        assert.equal(h.calls[1].expected, outcome === 'ok' ? 'v1' : 'v0');
        assert.equal(h.calls[1].content, 'b');
        h.calls[1].ok('v2');
        await settle();
        assert.equal(h.last(), 'saved');
        assert.equal(h.maxInFlight(), 1);
      });
    }
  }
});

test('a failed save waits for an explicit retry', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  await h.tick(2000);
  h.calls[0].fail('unavailable');
  await settle();
  assert.equal(h.last(), 'failed');
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);

  const failed = h.queue.flush();
  await settle();
  h.calls[1].fail('unavailable');
  assert.equal(await failed, false);

  const retried = h.queue.flush();
  await settle();
  assert.deepEqual([h.calls[2].expected, h.calls[2].content], ['v0', 'a']);
  h.calls[2].ok('v1');
  assert.equal(await retried, true);
});

test('a capture error sends nothing and is never a store conflict', async (t) => {
  const h = setup(t);
  h.queue.changed(() => {
    throw 'conflict';
  });
  assert.equal(await h.queue.flush(), false);
  assert.equal(h.calls.length, 0);
  assert.equal(h.last(), 'failed');
  assert.equal(
    h.queue.changed(() => 'b'),
    true,
  );
  await h.tick(2000);
  assert.equal(h.calls[0].content, 'b');
  h.calls[0].ok('v1');
  await settle();
  assert.equal(h.last(), 'saved');
});

test('a conflict is terminal and drops queued work', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  await h.tick(2000);
  h.queue.changed(() => 'b');
  h.calls[0].fail('conflict');
  await settle();
  assert.deepEqual(h.states.at(-1), { kind: 'failed', error: 'conflict' });
  assert.equal(
    h.queue.changed(() => 'c'),
    false,
  );
  assert.equal(await h.queue.flush(), false);
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);
  assert.equal(await h.queue.stop(), 'v0');
});

test('explicit flush promotes a timed save and drains all racing edits before shutdown', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'A');
  await h.tick(2000);
  h.queue.changed(() => assert.fail('superseded edit serialized'));
  h.queue.changed(() => 'C');
  const flushed = h.queue.flush();
  assert.equal(h.queue.flush(), flushed);
  h.calls[0].ok('v1');
  await settle();
  assert.equal(h.queue.current(), 'v1');
  h.queue.changed(() => 'D');
  h.calls[1].ok('v2');
  await settle();
  assert.deepEqual(
    h.calls.map((c) => [c.expected, c.content]),
    [
      ['v0', 'A'],
      ['v1', 'C'],
      ['v2', 'D'],
    ],
  );
  assert.equal(
    h.states.some((s) => s.kind === 'saved'),
    false,
  );
  h.calls[2].ok('v3');
  assert.equal(await flushed, true);
  assert.equal(h.last(), 'saved');
  assert.equal(h.maxInFlight(), 1);
  assert.equal(await h.queue.stop(), 'v3');
});

test('stop waits for a sent save and silences reports', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  await h.tick(2000);
  h.queue.changed(() => 'dropped');
  const reports = h.states.length;
  let done = false;
  const stopped = h.queue.stop().then((version) => {
    done = true;
    return version;
  });
  await settle();
  assert.equal(done, false);
  h.calls[0].ok('v1');
  assert.equal(await stopped, 'v1');
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);
  assert.equal(h.states.length, reports);
});

test('stop before dispatch or during capture prevents the save', async (t) => {
  await t.test('before dispatch', async (t) => {
    const h = setup(t);
    h.queue.changed(() => 'a');
    const flushed = h.queue.flush();
    assert.equal(await h.queue.stop(), 'v0');
    assert.equal(await flushed, false);
    assert.equal(h.calls.length, 0);
  });
  await t.test('during capture', async (t) => {
    const h = setup(t);
    let stopped: Promise<string | null> | undefined;
    h.queue.changed(() => {
      stopped = h.queue.stop();
      return 'a';
    });
    assert.equal(await h.queue.flush(), false);
    assert.equal(await stopped, 'v0');
    assert.equal(h.calls.length, 0);
  });
});

test('re-entrant capture cannot overlap saves', async (t) => {
  const h = setup(t);
  let inner: Promise<boolean> | undefined;
  h.queue.changed(() => {
    h.queue.changed(() => 'b');
    inner = h.queue.flush();
    return 'a';
  });
  const outer = h.queue.flush();
  await settle();
  assert.equal(h.calls.length, 1);
  h.calls[0].ok('v1');
  assert.equal(inner, outer);
  await settle();
  assert.deepEqual([h.calls[1].expected, h.calls[1].content], ['v1', 'b']);
  h.calls[1].ok('v2');
  assert.equal(await outer, true);
  assert.equal(h.maxInFlight(), 1);
});

test('a throwing reporter does not cause another write', async (t) => {
  const h = setup(t, () => {
    throw new Error('display failed');
  });
  h.queue.changed(() => 'a');
  const flushed = h.queue.flush();
  await settle();
  h.calls[0].ok('v1');
  assert.equal(await flushed, true);
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);
  assert.equal(h.queue.current(), 'v1');
});

test('flush does not resurrect a stale failed edit, or retry the latest one without a request', async (t) => {
  const h = setup(t);
  h.queue.change(() => 'a');
  const result = h.queue.flush();
  await settle();
  h.queue.changed(() => 'b');
  h.calls[0].fail('unavailable');
  await settle();
  assert.deepEqual([h.calls[1].expected, h.calls[1].content], ['v0', 'b']);
  h.calls[1].fail('too_large');
  assert.equal(await result, false);
  assert.deepEqual(h.states.at(-1), { kind: 'failed', error: 'too_large' });
  await h.tick(600_000);
  assert.equal(h.calls.length, 2);
  assert.equal(h.queue.current(), 'v0');
});

test('native conflict wins over pending edits even during a graceful flush', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  const flush = h.queue.flush();
  await settle();
  h.queue.changed(() => 'b');
  h.calls[0].fail('conflict');
  assert.equal(await flush, false);
  assert.equal(
    h.queue.changed(() => 'c'),
    false,
  );
  assert.equal(await h.queue.stop(), 'v0');
  assert.equal(h.calls.length, 1);
});

test('an untrustworthy acknowledgement never marks a notebook saved', async () => {
  for (const bad of [copy('v0'), copy(''), { ...copy('other'), damaged: true }]) {
    const log: RecoveryState[] = [];
    const q = createAutosave({ save: async () => bad }, 'v0', (state) => log.push(state));
    q.changed(() => 'old');
    assert.equal(await q.flush(), false);
    assert.equal(
      q.changed(() => 'new'),
      false,
    );
    assert.equal(q.current(), 'v0');
    assert.deepEqual(log, [{ kind: 'pending' }, { kind: 'failed', error: 'conflict' }]);
  }
});

test('a second window cannot overwrite a copy created after it saw an empty slot', async () => {
  let current: string | null = null;
  let content = '';
  let attempts = 0;
  const store: Pick<RecoveryStore, 'save'> = {
    async save(expected, next) {
      attempts++;
      if (expected !== current) throw 'conflict';
      content = next;
      current = 'v' + attempts;
      return copy(current);
    },
  };
  const first = createAutosave(store, null, () => {});
  const second = createAutosave(store, null, () => {});
  first.changed(() => 'first');
  second.changed(() => 'second');
  assert.equal(await first.flush(), true);
  assert.equal(await second.flush(), false);
  assert.equal(
    second.changed(() => 'again'),
    false,
  );
  assert.equal(await second.stop(), null);
  assert.equal(content, 'first');
  assert.equal(attempts, 2);
});

test('a flush joining a failing timed write is not an implicit retry', async (t) => {
  const h = setup(t);
  h.queue.changed(() => 'a');
  await h.tick(2000);
  const joined = h.queue.flush();
  h.calls[0].fail('unavailable');
  assert.equal(await joined, false);
  await h.tick(600_000);
  assert.equal(h.calls.length, 1);
  assert.equal(h.last(), 'failed');
});

test('an edit and flush from the saved report join the same drain', async (t) => {
  let inner: Promise<boolean> | undefined;
  const h: ReturnType<typeof setup> = setup(t, (state) => {
    if (state.kind !== 'saved' || inner) return;
    h.queue.changed(() => 'b');
    inner = h.queue.flush();
  });

  h.queue.changed(() => 'a');
  const outer = h.queue.flush();
  await settle();
  h.calls[0].ok('v1');
  await settle();

  assert.equal(inner, outer);
  assert.equal(h.calls.length, 2);
  assert.deepEqual([h.calls[1].expected, h.calls[1].content], ['v1', 'b']);

  h.calls[1].ok('v2');
  assert.equal(await outer, true);
  assert.deepEqual(
    h.states.map((state) => state.kind),
    ['pending', 'saved', 'pending', 'saved'],
  );
  assert.equal(h.maxInFlight(), 1);
  await h.tick(600_000);
  assert.equal(h.calls.length, 2);
});

test('a native close waits for pending work only and reports failures or stalled storage', async () => {
  const { finishBeforeClose } = await import('./bench/recovery');
  const bad = { flush: async () => false };
  assert.equal(await finishBeforeClose(bad, 'pending'), false);
  assert.equal(await finishBeforeClose(bad, 'failed'), true);
  assert.equal(await finishBeforeClose({ flush: async () => true }, 'pending'), true);
  assert.equal(await finishBeforeClose({ flush: () => new Promise(() => {}) }, 'pending', 10), false);
});

test('losing a recovery copy while idle is detected without confusing a more recent local write', async () => {
  const { lostCopy } = await import('./bench/recovery');
  let current = 'existing';
  const queue = { current: () => current };
  const idle = () => 'saved' as const;
  assert.equal(await lostCopy(queue, idle, async () => null), true);
  assert.equal(await lostCopy(queue, idle, async () => copy('other')), true);
  assert.equal(await lostCopy(queue, idle, async () => copy('existing')), false);
  assert.equal(
    await lostCopy(queue, idle, async () => {
      current = 'new';
      return copy('other');
    }),
    false,
  );
  assert.equal(
    await lostCopy(
      queue,
      () => 'pending',
      async () => null,
    ),
    false,
  );
});
