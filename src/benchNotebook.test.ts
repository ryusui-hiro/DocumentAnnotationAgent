import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { analyzeTrial } from './bench/measurements';
import {
  blank,
  channel,
  example,
  exportRows,
  origin,
  readBook,
  recording,
  sameMetric,
  scalar,
  snapshot,
  updateChannel,
  type Book,
} from './bench/notebook';

const csv = 'time_ms,current_mA\n0,120\n\n20,900\n40,\n';

async function annotated(note = 'Gripper touched the stop, "twice"\ncheck µ-switch'): Promise<Book> {
  const run = { ...(await recording('bench.csv', csv)), condition: '24 V supply' };
  const book = updateChannel(blank([run]), { key: 'current_mA', max: 800, gapMs: 40 });
  return {
    ...book,
    purpose: 'Check stall current',
    notes: [{ trial: 0, key: 'current_mA', start: 1, end: 2, note, label: 'issue' }],
  };
}

test('session roundtrip preserves the CSV, its hash and user annotations', async () => {
  const book = await annotated();
  assert.equal(book.runs[0].hash, createHash('sha256').update(csv).digest('hex'));

  const restored = await readBook(snapshot(book));
  assert.deepEqual(restored, book);
  // Physical line numbers survive the blank line, and an empty cell stays missing.
  assert.deepEqual(
    restored.runs[0].trial.samples.map((s) => s.line),
    [2, 4, 5],
  );
  assert.equal(restored.runs[0].trial.samples[2].values.current_mA, null);
});

test('seconds match milliseconds but not ordinal samples', async () => {
  const seconds = await recording('s.csv', 'time_s,current_mA\n0,1\n1.001,2');
  const millis = await recording('ms.csv', 'time_ms,current_mA\n0,1\n1001,2');
  const ordinal = await recording('n.csv', 'sample,current_mA\n0,1\n1,2');

  assert.equal(seconds.trial.samples[1].timeMs, 1001);
  assert.equal(sameMetric(seconds.trial, millis.trial, 'current_mA'), true);
  assert.equal(sameMetric(seconds.trial, ordinal.trial, 'current_mA'), false);
  assert.throws(() => blank([seconds, ordinal]), /No shared/);
});

test('a time gap splits a synthetic servo excursion', async () => {
  const book = await example('simulation');
  const { trial, csv: source } = book.runs[1];
  const { events, gaps } = analyzeTrial(trial, book.metric, channel(book));

  assert.equal(origin(source), 'simulation');
  assert.deepEqual(gaps, [11]);
  // The 800 mA sample is within the inclusive limit.
  assert.deepEqual(events, [
    { start: 3, end: 3, kind: 'high', peak: 920, peakIndex: 3 },
    { start: 10, end: 10, kind: 'high', peak: 810, peakIndex: 10 },
    { start: 11, end: 12, kind: 'high', peak: 850, peakIndex: 11 },
  ]);
});

test('mutated notebooks are rejected', async () => {
  const saved = snapshot(await annotated());

  const changedCsv = JSON.parse(saved);
  changedCsv.runs[0].csv = csv.replace('900', '700');
  await assert.rejects(readBook(JSON.stringify(changedCsv)), /CSV changed/);

  const danglingNote = JSON.parse(saved);
  danglingNote.notes[0].end = 3;
  await assert.rejects(readBook(JSON.stringify(danglingNote)), /Invalid notebook references/);
});

test('exported rows neutralize spreadsheet formulas', async () => {
  const book = await annotated('=1+1');
  book.runs[0].name = '=2+2';
  book.runs[0].condition = '=3+3';
  const output = exportRows(
    book,
    book.runs.map((r) => analyzeTrial(r.trial, book.metric, channel(book))),
  );

  for (const text of ['=1+1', '=2+2', '=3+3']) assert.ok(output.includes(text));
  assert.doesNotMatch(output, /(?:^|,)"?=/m);
});

test('only unambiguous datasheet scalars convert, exactly, to mA', () => {
  assert.equal(scalar('0.8 A', 'mA'), 800);
  assert.equal(scalar('1.001 A', 'mA'), 1001);
  assert.equal(scalar('800 mA', 'mA'), 800);

  for (const value of ['0.5–0.8 A', '0.5-0.8 A', '≤ 800 mA', '800 ± 5 mA', '800¹ mA', '10³ rpm', '800 mA max', '800', '5 V']) {
    assert.equal(scalar(value, 'mA'), undefined, value);
  }
});

test('real UCI normal and collision recordings compare on Fz', async () => {
  const book = await example('uci');
  const [normal, collision] = book.runs;
  const stats = book.runs.map((r) => analyzeTrial(r.trial, 'Fz'));

  assert.equal(book.metric, 'Fz');
  assert.ok(book.runs.every((r) => origin(r.csv) === 'uci'));
  assert.equal(sameMetric(normal.trial, collision.trial, 'Fz'), true);
  // The source does not specify a physical unit, so none may be invented.
  assert.equal(normal.trial.metrics.find((m) => m.key === 'Fz')?.unit, '');
  assert.deepEqual(
    stats.map(({ count, missing, min, max }) => ({ count, missing, min, max })),
    [
      { count: 15, missing: 0, min: 60, max: 64 },
      { count: 15, missing: 0, min: 48, max: 79 },
    ],
  );
  assert.match((await readBook(snapshot(book))).attribution ?? '', /CC BY 4\.0/);
});

test('chooses a common metric, carries missing counts, and will not save broken references', async () => {
  const a = await recording('a', 'time_ms,force_N,current_mA\n0,1,2');
  const b = await recording('b', 'time_ms,current_mA\n0,');
  const book = blank([a, b]);
  assert.equal(book.metric, 'current_mA');
  assert.throws(() => snapshot({ ...book, metric: 'force_N' }), /Invalid notebook/);
  const result = exportRows(
    book,
    book.runs.map((r) => analyzeTrial(r.trial, book.metric)),
  );
  assert.match(result, /valid_count/);
  assert.match(result.split('\r\n')[2], /,"0","1","","","",""$/);
});

test('comparison of a real log does not inherit example bounds', async () => {
  const { addComparison } = await import('./bench/notebook');
  const demo = await example('simulation');
  const actual = await recording('run.csv', 'time_ms,current_mA\n1,20');
  const pair = addComparison({ ...demo, runs: [demo.runs[0]] }, actual);
  assert.equal(channel(pair).max, undefined);
  assert.equal(pair.compare, false);
});

test('signal names remain plain text even when they shadow built-in object names', async () => {
  const { signal } = await import('./bench/summary');
  for (const key of ['__proto__', 'constructor', 'toString']) assert.equal(signal(key), key);
});
test('reference snapshots are distinct from bounds and omitted from AI facts if detached', async () => {
  const { convertedReference, referenceOf, matchesReference } = await import('./bench/notebook');
  const { summarize } = await import('./bench/summary');
  const book = await annotated();
  const source = {
    record: 'value',
    fieldStatus: 'found',
    documentId: 'doc',
    fileName: 'motor.pdf',
    sourceHash: 'id',
    pageNumber: 1,
    sourcePageNumber: 1,
    pageStatus: 'complete',
    field: 'Current',
    value: '0.20',
    note: 'No load',
    provider: 'test',
    model: 'test',
    blockId: 'b',
    x: 0.1,
    y: 0.1,
    width: 0.2,
    height: 0.1,
    reviewStatus: 'auto',
    error: null,
  } as const;
  const ref = referenceOf(source);
  assert.ok(ref);
  assert.equal(referenceOf({ ...source, reviewStatus: 'needs_review' }), undefined);
  assert.equal(matchesReference(ref, { ...source, note: 'Other model' }), false);
  const config = { ...channel(book), reference: ref };
  assert.equal(convertedReference(config, 'mA'), undefined);
  assert.equal(convertedReference({ ...config, headerUnit: 'A' }, 'mA'), 200);
  const linked = updateChannel(book, { ...config, headerUnit: 'A' });
  const saved = await readBook(snapshot(linked));
  assert.equal(channel(saved).max, 800);
  const stats = saved.runs.map((r) => analyzeTrial(r.trial, saved.metric, channel(saved)));
  assert.ok(summarize(saved, stats, true).some((i) => i.source.includes('motor.pdf')));
  assert.ok(!summarize(saved, stats, false).some((i) => i.source.includes('motor.pdf')));
});
