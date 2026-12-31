import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { poseGap, poseSchema } from './bench/poseArchive';
import { metricsCsv } from './bench/poseMeasurements';
import type { ExtractionRow } from './extractionFields';
import { grasp, servo, uciCredit } from './bench/samples';
import { analyzeTrial } from './bench/measurements';
import {
  blank,
  addComparison,
  restoreSelection,
  channel,
  example,
  exportRows,
  origin,
  readBook,
  recording,
  sameMetric,
  rangeOf,
  scalar,
  referenceOf,
  matchesReference,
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
  const [header, , rowB] = result.slice(1).split('\r\n');
  assert.ok(
    header.endsWith(
      '"valid_count","missing_count","reference_x","reference_y","reference_width","reference_height","reference_verification"',
    ),
  );
  assert.match(rowB, /,"0","1","","","","",""$/);
});

test('comparison of a real log does not inherit example bounds', async () => {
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
  const { convertedReference } = await import('./bench/notebook');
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
  assert.equal(matchesReference(ref, { ...source, sourcePageNumber: 99 }), false);
  assert.equal(matchesReference(ref, { ...source, fileName: 'wrong-version.pdf' }), false);
  assert.ok(matchesReference(ref, { ...source, documentId: 'reopened' }));
  assert.equal(referenceOf({ ...source, sourceHash: '' }), undefined);
  assert.equal(referenceOf({ ...source, sourcePageNumber: 0 }), undefined);
  assert.equal(referenceOf({ ...source, width: 0 }), undefined);
  assert.equal(referenceOf({ ...source, x: 0.99 }), undefined);
  const config = { ...channel(book), reference: ref };
  assert.equal(convertedReference(config, 'mA'), undefined);
  assert.equal(convertedReference({ ...config, headerUnit: 'A' }, 'mA'), 200);
  const linked = updateChannel(book, { ...config, headerUnit: 'A' });
  const saved = await readBook(snapshot(linked));
  assert.equal(channel(saved).max, 800);
  const stats = saved.runs.map((r) => analyzeTrial(r.trial, saved.metric, channel(saved)));
  const rowValue = (verified: boolean, column: string) => {
    const [head, data] = exportRows(saved, stats, verified).slice(1).split('\r\n');
    return data.split(',')[head.split(',').indexOf('"' + column + '"')];
  };
  assert.equal(rowValue(true, 'reference_in_signal_unit'), '"200"');
  assert.equal(rowValue(false, 'reference_in_signal_unit'), '""');
  assert.equal(rowValue(false, 'reference_verification'), '"saved_only"');
  assert.equal(rowValue(true, 'reference_verification'), '"matched"');
  assert.ok(summarize(saved, stats, true).some((i) => i.source.includes('motor.pdf')));
  assert.ok(!summarize(saved, stats, false).some((i) => i.source.includes('motor.pdf')));
});

const sheetRow: ExtractionRow = {
  record: 'value',
  fieldStatus: 'found',
  documentId: 'doc',
  fileName: 'motor.pdf',
  sourceHash: 'id',
  pageNumber: 1,
  sourcePageNumber: 7,
  pageStatus: 'complete',
  field: 'Current',
  value: '0.20',
  note: null,
  provider: 'test',
  model: 'test',
  blockId: 'b',
  x: 0.1,
  y: 0.1,
  width: 0.2,
  height: 0.1,
  reviewStatus: 'auto',
  error: null,
};
const analyze = (book: Book) => book.runs.map((r) => analyzeTrial(r.trial, book.metric, channel(book)));
const table = (text: string) => {
  const [head, ...body] = text
    .slice(1)
    .split('\r\n')
    .map((l) => l.slice(1, -1).split('","'));
  return body.map((cells) => Object.fromEntries(head.map((h, i) => [h, cells[i]])));
};

test('a page remap or file change detaches a reference; legacy missing notes are still matched', () => {
  const ref = referenceOf(sheetRow)!;
  assert.equal(matchesReference(ref, sheetRow), true);
  assert.equal(matchesReference(ref, { ...sheetRow, sourcePageNumber: 8 }), false);
  assert.equal(matchesReference(ref, { ...sheetRow, sourceHash: 'edited' }), false);
  assert.equal(matchesReference(ref, { ...sheetRow, fileName: 'renamed.pdf' }), false);
  const { note: _note, ...legacy } = ref;
  assert.equal(matchesReference(legacy, sheetRow), true);
  assert.equal(matchesReference(legacy, { ...sheetRow, note: 'No load' }), false);
});

test('detached exports keep evidence but omit the conversion', async () => {
  const base = await annotated('x');
  const book = updateChannel(base, { ...channel(base), reference: referenceOf(sheetRow), headerUnit: 'A' });
  const live = table(exportRows(book, analyze(book), true));
  const detached = table(exportRows(book, analyze(book)));
  assert.ok(live.every((r) => r.reference_in_signal_unit === '200'));
  for (const r of detached) {
    assert.equal(r.reference_in_signal_unit, '');
    assert.deepEqual([r.value, r.page, r.source_sha256, r.header_unit], ['0.20', '7', 'id', 'A']);
  }
});

test('an orphaned header unit is dropped without rejecting an old notebook', async () => {
  const base = await annotated();
  const raw = JSON.parse(snapshot(base));
  raw.settings[0].headerUnit = 'A';
  const restored = await readBook(JSON.stringify(raw));
  assert.equal('headerUnit' in channel(restored), false);
  assert.equal(channel(restored).max, 800);
  const updated = updateChannel(base, { ...channel(base), headerUnit: 'A' });
  assert.equal('headerUnit' in channel(updated), false);
});

test('a long reference is not repeated for every event', async () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `${i},${i % 2 ? 900 : 0}`);
  const run = await recording('long.csv', 'time_ms,current_mA\n' + lines.join('\n'));
  const reference = referenceOf({ ...sheetRow, value: 'x'.repeat(18_000) });
  assert.ok(reference);
  const book = updateChannel(blank([run]), { key: 'current_mA', min: 100, max: 800, reference });
  const output = exportRows(book, analyze(book), true);
  const rows = table(output);
  assert.equal(rows.length, 2001);
  assert.equal(rows[0].value.length, 18_000);
  assert.ok(rows.slice(1).every((r) => r.value === '' && r.source_sha256 === 'id' && r.page === '7'));
  assert.ok(output.length < 2_000_000);
});

test('references survive a roundtrip for arbitrary signal names', async () => {
  for (const key of ['__proto__', 'constructor', '=cmd [mA]']) {
    const run = await recording('names.csv', `time_ms,${key}\n0,900`);
    const saved = await readBook(snapshot(updateChannel(blank([run]), { key, reference: referenceOf(sheetRow) })));
    assert.equal(saved.metric, key);
    assert.equal(matchesReference(channel(saved).reference!, sheetRow), true);
  }
});

test('scalar and manual bounds keep precision, support degree signs and reject underflow', () => {
  assert.equal(scalar('1.234567890123456 A', 'mA'), 1234.567890123456);
  assert.equal(scalar('3.5°', '°'), 3.5);
  assert.equal(scalar('3.5 deg', '°'), 3.5);
  assert.equal(scalar('0.' + '0'.repeat(400) + '1 V', 'mV'), undefined);
  assert.equal(rangeOf({ min: '1e-500', max: '', gapMs: '' }), null);
  assert.deepEqual(rangeOf({ min: '0e3', max: '', gapMs: '1e-3' }), { min: 0, max: undefined, gapMs: 0.001 });
});

test('equivalent torque and rpm spellings convert without scaling', () => {
  for (const [value, unit, expected] of [
    ['1.2 Nm', 'Nm', 1.2],
    ['1.2 N·m', 'Nm', 1.2],
    ['1.2 Nm', 'N·m', 1.2],
    ['1500 RPM', 'rpm', 1500],
    ['1500 rpm', 'RPM', 1500],
  ] as const) {
    assert.equal(scalar(value, unit), expected, `${value} -> ${unit}`);
  }
  assert.equal(scalar('1.2 N', 'Nm'), undefined);
  assert.equal(scalar('1.2 Nm', 'mNm'), undefined);
  assert.equal(scalar('1-2 Nm', 'Nm'), undefined);
});

test('a saved row in A is restored by its physical CSV line', async () => {
  const a = await recording('a.csv', csv);
  const b = await recording('b.csv', 'time_ms,current_mA\n0,950\n20,100');
  const book = blank([a, b]);
  // Line 4 follows a blank line; line 5 has a missing value.
  for (const [line, index] of [
    [4, 1],
    [5, 2],
  ]) {
    const restored = await readBook(snapshot(book, { trial: 0, line }));
    assert.deepEqual(restored.selection, { trial: 0, line });
    assert.deepEqual(restoreSelection(restored, restored.selection), { trial: 0, index });
  }
});

test('v1 notebooks without a selection remain unchanged', async () => {
  const book = await annotated();
  const legacy = snapshot(book);
  assert.equal('selection' in JSON.parse(legacy), false);
  const restored = await readBook(legacy);
  assert.equal('selection' in restored, false);
  assert.deepEqual(restored, book);
  assert.equal(snapshot(restored), legacy);
});

test('an unusable selection is reported without rejecting the notebook', async () => {
  const book = await annotated();
  const invalid = [
    null,
    'A',
    {},
    { trial: 0 },
    { trial: 2, line: 4 },
    { trial: 1, line: 4 }, // No B recording.
    { trial: 0, line: 1 }, // Header.
    { trial: 0, line: 3 }, // Blank line.
    { trial: 0, line: 99 },
    { trial: 0, line: -1 },
    { trial: 0, line: 4.5 },
    { trial: 0, line: '4' },
  ];
  for (const selection of invalid) {
    const raw = { ...JSON.parse(snapshot(book)), selection };
    const { selection: result, ...rest } = await readBook(JSON.stringify(raw));
    assert.equal(result, null, JSON.stringify(selection));
    assert.equal(restoreSelection(book, result), undefined);
    assert.deepEqual(rest, book);
  }
});

test('a selection requires the current metric in the selected trial', async () => {
  const book = await annotated();
  assert.equal(restoreSelection({ ...book, metric: 'rpm' }, { trial: 0, line: 4 }), undefined);
});

test('stale selections are not carried into comparisons or later saves', async () => {
  const opened = await readBook(snapshot(await annotated(), { trial: 0, line: 4 }));
  const pair = addComparison(opened, await recording('b.csv', csv));
  assert.equal('selection' in pair, false);
  // Only the explicit argument is saved, and only if it resolves.
  assert.equal('selection' in JSON.parse(snapshot(opened)), false);
  assert.equal('selection' in JSON.parse(snapshot(opened, { trial: 1, line: 4 })), false);
});

test('saving a selection preserves editable pose metadata', async () => {
  const points = [
    { x: 0.25, y: 0.5 },
    { x: 0.5, y: 0.5 },
    { x: 0.5, y: 0.25 },
  ];
  const pose = poseSchema.parse({
    version: 1,
    video: { fileName: 'arm.mp4', size: 10, algorithm: 'sha256-blocks-4MiB', hash: 'a'.repeat(64) },
    width: 640,
    height: 480,
    duration: 2,
    joint: 'gripper',
    target: 90,
    tolerance: 5,
    rows: [
      { t: 0, points, source: 'manual' },
      { t: 0.3, points: points.slice(0, 1), source: 'manual' }, // Unfinished edit.
    ],
    review: null,
  });
  const source = metricsCsv(pose.rows, pose.width, pose.height, pose.target, poseGap);
  const run = { ...(await recording('pose.csv', source)), pose };
  const book = { ...blank([run]), metric: 'angle_deg' };
  const line = run.trial.samples[1].line;
  const restored = await readBook(snapshot(book, { trial: 0, line }));
  assert.deepEqual(restored.runs[0].pose, pose);
  assert.deepEqual(restoreSelection(restored, restored.selection), { trial: 0, index: 1 });
});

const resaved = (text: string) => '\uFEFF' + text.replace(/\n/g, '\r\n') + '\r\n';

test('re-saved examples keep their origin and raw hash', async () => {
  for (const [samples, kind] of [
    [servo, 'simulation'],
    [grasp, 'uci'],
  ] as const) {
    for (const text of samples) {
      const variants = [text, '\uFEFF' + text, text.replace(/\n/g, '\r\n'), text + '\n', text.replace(/\n/g, '\r'), resaved(text)];
      for (const variant of variants) {
        assert.equal(origin(variant), kind);
        const run = await recording('renamed.csv', variant);
        assert.equal(run.csv, variant);
        assert.equal(run.hash, createHash('sha256').update(variant).digest('hex'));
      }
    }
  }
});

test('other edits to an example are treated as a file', () => {
  for (const text of [...servo, ...grasp]) {
    for (const edited of [
      text + '\n\n',
      '\n' + text,
      text + ' ',
      text.replace(/\d$/, '7'),
      text.slice(0, text.lastIndexOf('\n')),
      text + '\n'.repeat(1_000_000),
    ]) {
      assert.equal(origin(edited), 'file');
    }
  }
});

test('a re-saved simulation does not pass its bounds to a real log', async () => {
  const demo = await example('simulation');
  const a = await recording('export.csv', resaved(servo[0]));
  const actual = await recording('run.csv', 'time_ms,current_mA\n1,20');
  assert.deepEqual(addComparison({ ...demo, runs: [a] }, actual).settings, []);
  // Two copies from the same source may still share the practice settings.
  const b = await recording('b.csv', servo[1]);
  assert.deepEqual(addComparison({ ...demo, runs: [a] }, b).settings, demo.settings);
});

test('loading v1 notebooks repairs missing and stale UCI credits', async () => {
  const uci = await recording('export.csv', resaved(grasp[0]));
  const missing = JSON.parse(snapshot(blank([uci])));
  delete missing.attribution;
  assert.equal((await readBook(JSON.stringify(missing))).attribution, uciCredit);

  const stale = JSON.parse(snapshot(await annotated()));
  stale.attribution = uciCredit;
  assert.equal('attribution' in (await readBook(JSON.stringify(stale))), false);

  stale.attribution = 'Lab log, CC0';
  assert.equal((await readBook(JSON.stringify(stale))).attribution, 'Lab log, CC0');
});
