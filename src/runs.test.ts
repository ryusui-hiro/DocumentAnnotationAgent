import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeRunner, digest, isPartial, newRecord, readRunFile, receive, RunBook, writeRunFile, type FakeFaults, type RunEvent, type RunRecord } from './runs/runs';

type Input = { steps: number; faults?: FakeFaults };
const runner = () => createFakeRunner<Input, number>({
  id: 'fake', version: '1', check: (input) => input.steps < 0 ? ['Steps can’t be negative.'] : [],
  simulate: (input) => ({ samples: Array.from({ length: input.steps }, (_, index) => index), outcome: 'passed' }), faults: (input) => input.faults ?? {},
});
const until = async (done: () => boolean) => { for (let index = 0; index < 500; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };
const values = (record?: RunRecord<Input, number>) => record?.samples.map((item) => item.data);

test('events are filed by run and sequence: repeats, other runs and late news after the end change nothing', () => {
  const record = newRecord<Input, number>({ runId: 'a', runner: { id: 'fake', version: '1', kind: 'fake' }, versions: {}, input: { steps: 3 }, inputDigest: '', createdAt: '' });
  const sample = (seq: number, runId = 'a'): RunEvent<number> => ({ runId, seq, type: 'sample', data: seq });
  assert.equal(receive(record, sample(0, 'b')), record);
  const one = receive(record, sample(0));
  assert.equal(receive(one, sample(0)), one);
  const gap = receive(one, sample(2));
  assert.deepEqual(gap.missing, [1]);
  const done = receive(gap, { runId: 'a', seq: 3, type: 'finished', outcome: 'passed' });
  assert.equal(isPartial(done), true, 'a finished run with a gap is partial');
  assert.equal(receive(done, sample(9)), done);
  assert.equal(receive(done, { runId: 'a', seq: 3, type: 'finished', outcome: 'failed' }), done);
  const filled = receive(done, sample(1));
  assert.deepEqual([filled.status, values(filled), isPartial(filled)], ['passed', [0, 1, 2], false]);
});

test('starting the same run twice runs it once, and editing the input later does not reach it', async () => {
  const fake = runner(); const book = new RunBook(fake);
  const input = { steps: 3 };
  await book.start(input, { scene: 's1' }, 'same');
  input.steps = 99;
  await book.start(input, { scene: 's2' }, 'same');
  await until(() => book.get('same')?.status === 'passed');
  assert.deepEqual(fake.started, ['same']);
  assert.deepEqual([book.records.length, book.get('same')!.manifest.input.steps, book.get('same')!.manifest.versions.scene, values(book.get('same'))], [1, 3, 's1', [0, 1, 2]]);
  await assert.rejects(book.start({ steps: -1 }, {}), /negative/);
});

test('a lost connection is an unknown result, and reconnecting continues the same run without repeats', async () => {
  const fake = runner(); const book = new RunBook(fake);
  await book.start({ steps: 5, faults: { loseAfter: 2, duplicate: true } }, {}, 'lost');
  await until(() => book.get('lost')?.status === 'disconnected');
  assert.deepEqual(values(book.get('lost')), [0, 1]);
  book.reconnect('lost');
  await until(() => book.get('lost')?.status === 'passed');
  assert.deepEqual([fake.started, values(book.get('lost'))], [['lost'], [0, 1, 2, 3, 4]]);
  const other = new RunBook(runner());
  other.restore([{ ...book.get('lost')!, status: 'running' }]);
  other.reconnect('lost');
  assert.equal(other.get('lost')!.status, 'disconnected', 'a runner that never saw the run does not start it');
});

test('sending again keeps the id: a runner that has the run reattaches, and one that never got it starts it', async () => {
  const fake = runner(); const book = new RunBook(fake);
  await book.start({ steps: 4, faults: { loseAfter: 1 } }, {}, 'again');
  await until(() => book.get('again')?.status === 'disconnected');
  book.resend('again'); book.resend('again');
  await until(() => book.get('again')?.status === 'passed');
  book.resend('again');
  assert.deepEqual([fake.started, values(book.get('again')), book.records.length], [['again'], [0, 1, 2, 3], 1]);
  const fresh = runner(); const other = new RunBook(fresh);
  other.restore([{ ...book.get('again')!, status: 'sent', samples: [], nextSeq: 0 }]);
  other.resend('again');
  await until(() => fresh.started.length > 0);
  assert.deepEqual(fresh.started, ['again']);
  other.dispose();
});

test('silence, stopping and the queue: only the runner confirms a stop, and finished runs stay', async () => {
  const silent = new RunBook(runner(), { silenceMs: 30 });
  await silent.start({ steps: 1, faults: { silent: true } }, {}, 'quiet');
  await until(() => silent.get('quiet')?.status === 'disconnected');
  const slow = createFakeRunner<Input, number>({ id: 'slow', version: '1', stepMs: 5, simulate: (input) => ({ samples: Array.from({ length: input.steps }, (_, index) => index), outcome: 'passed' }) });
  const book = new RunBook(slow, { parallel: 1 });
  await book.start({ steps: 1 }, {}, 'first'); await book.start({ steps: 200 }, {}, 'second'); await book.start({ steps: 1 }, {}, 'third');
  assert.equal(book.get('second')!.status, 'queued');
  book.cancel('third');
  assert.equal(book.get('third')!.status, 'cancelled');
  await until(() => book.get('second')?.status === 'running');
  book.cancel('second');
  assert.equal(book.get('second')!.status, 'cancelling');
  await until(() => book.get('second')?.status === 'cancelled');
  assert.deepEqual([book.get('first')!.status, slow.started], ['passed', ['first', 'second']]);
  book.dispose();
});

test('a saved file reopens with the same runs, and a run changed after the fact is refused', async () => {
  const book = new RunBook(runner());
  await book.start({ steps: 2 }, { scene: 's1' }, 'kept');
  await until(() => book.get('kept')?.status === 'passed');
  const text = writeRunFile('astra-test', { name: 'Doc' }, book.records);
  const parse = { document: (value: unknown) => value, input: (value: unknown) => value as Input, sample: Number };
  assert.deepEqual((await readRunFile(text, 'astra-test', parse)).runs, book.records);
  await assert.rejects(readRunFile(text.replace('"steps":2', '"steps":3'), 'astra-test', parse), /changed after it ran/);
  await assert.rejects(readRunFile(text, 'other', parse), /not a other file/);
  assert.equal(await digest({ a: 1, b: { c: 2, d: 3 } }), await digest({ b: { d: 3, c: 2 }, a: 1 }));
});

test('a runner that answers later can still fill the gaps of a finished run', async () => {
  const log = [0, 1, 2].map((data) => ({ runId: 'gap', seq: data, type: 'sample' as const, data })); const end = { runId: 'gap', seq: 3, type: 'finished' as const, outcome: 'passed' as const }; let closed = 0;
  const book = new RunBook<number, number>({ id: 'late', version: '1', kind: 'fake', cancel: () => undefined, start: (_, listener) => { for (const event of [log[0]!, log[2]!, end]) listener.event(event); return () => undefined; }, attach: (_, from, listener) => { let open = true; setTimeout(() => { if (open) for (const event of log.slice(from)) listener.event(event); }, 5); return () => { open = false; closed += 1; }; } });
  await book.start(1, {}, 'gap'); assert.deepEqual([book.get('gap')!.status, book.get('gap')!.missing], ['passed', [1]]);
  book.reconnect('gap'); await until(() => !book.get('gap')!.missing.length); assert.deepEqual([book.get('gap')!.samples.map(({ data }) => data), closed], [[0, 1, 2], 1]);
});
