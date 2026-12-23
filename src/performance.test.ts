import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { blobSource, cellOf, changeOf, compareConditions, comparisonHtml, exceeds, parseComparison, parseHeader, parseUnit, ReportShelf, statsOf, unitFor, urlSource, writeReport, type ByteSource, type ComparisonDocument, type Conditions, type Entry, type ReportHeader, type WorkUnit } from './performance/performance';
import { digest, readRunFile, writeRunFile } from './runs/runs';
import { prepareSvg } from './widgets/svgDocument';

type Header = Omit<ReportHeader, 'units'>; type Unit = Parameters<typeof writeReport>[1][number];
const conditions: Conditions = { cpu: 'm7', isa: 'v7', compiler: 'clang 19', flags: '-O2', build: 'release', runtime: 'bare', numeric: 'f32', repetitions: 3, tolerance: 0.1, errorUnit: 'u' };
const header = (patch: Partial<Header> = {}, own: Partial<Conditions> = {}): Header => ({ kind: 'astra-performance-report', version: 1, name: 'r', fake: true, method: 'hardware', timeUnit: 'ns', implementation: { name: 'i', revision: '1' }, conditions: { ...conditions, ...own }, input: { name: 'a.svg', digest: 'in-1' }, source: { tool: 't', reference: 'raw.csv', digest: 'raw-1' }, ...patch });
const unit = (id: string, patch: Partial<Unit> = {}): Unit => ({ id, label: id, kernel: 'k', elementIds: [id], mapping: 'element', mappingMethod: 'timer', times: [100, 110, 300], failures: 0, codeBytes: 40, error: { max: 0.05, mean: 0.01 }, outputDigest: 'o', fn: 'f', code: [], analysis: { tool: 'mca', cpu: 'm7', cycles: 12 }, ...patch });
const shelfWith = async (...reports: Array<[Header, Unit[]]>) => {
  const shelf = new ReportShelf(); const keys: string[] = [];
  for (const [head, units] of reports) { const key = (await shelf.open(blobSource(new Blob([await writeReport(head, units)]))))!; keys.push(key); await shelf.load(key, units.map(({ id }) => id)); }
  return { shelf, keys, entries: keys.map((key) => shelf.get(key)!) };
};
const ref = (entry: Entry, id: string) => entry.header.units.find((item) => item.id === id);

test('the same input can be compared, and other inputs, methods and processors are named as the reason they can’t', async () => {
  const { entries } = await shelfWith([header(), [unit('p')]], [header({ name: 'b' }, { flags: '-Os', compiler: 'gcc 14', build: 'debug' }), [unit('p', { times: [50, 55, 60] })]],
    [header({ input: { name: 'a.svg', digest: 'in-2' } }), [unit('p')]], [header({ method: 'virtual' }), [unit('p')]], [header({}, { cpu: 'm4' }), [unit('p')]], [header({}, { cpu: '' }), [unit('p')]]);
  const [a, b, ...others] = entries as [Entry, Entry, ...Entry[]];
  assert.deepEqual(compareConditions(a, b), { blocks: [], differences: ['compiler', 'flags', 'build'] });
  const change = changeOf(a, b, ref(a, 'p'), ref(b, 'p')); assert.ok('median' in change); assert.deepEqual([change.median, change.worst, change.overlap], [-0.5, -0.8, false]);
  assert.deepEqual(others.map((other) => compareConditions(a, other).blocks), [['input'], ['method'], ['cpu'], ['cpu']]);
  assert.deepEqual(compareConditions(others[3]!, others[3]!).blocks, ['same-report', 'cpu'], 'an unknown processor matches nothing, not even another unknown');
  for (const other of others) assert.deepEqual(changeOf(a, other, ref(a, 'p'), ref(other, 'p')), { reason: 'conditions' });
  assert.deepEqual(cellOf(others[0]!, ref(others[0]!, 'p'), 'time', 'in-1'), { reason: 'other-input' }, 'another drawing is not coloured');
  assert.equal(new Set(entries.map(({ key }) => key)).size, 6, 'reports with the same name stay apart by their conditions');
});

test('gaps and predictions are never numbers for a measured time', async () => {
  const { entries } = await shelfWith([header(), [unit('ok'), unit('none', { times: null, error: null, analysis: null }), unit('failed', { times: null, failures: 3, error: null }), unit('model', { analysis: { tool: 'mca', cpu: 'm7', cycles: null } }), unit('other', { analysis: { tool: 'mca', cpu: 'm4', cycles: 5 } })]],
    [header({ method: 'static' }), [unit('ok', { times: null, error: null })]]);
  const [timed, predicted] = entries as [Entry, Entry];
  const cell = (entry: Entry, id: string, layer: 'time' | 'error' | 'prediction') => cellOf(entry, ref(entry, id), layer, 'in-1');
  assert.deepEqual(['ok', 'none', 'failed', 'absent'].map((id) => cell(timed, id, 'time')), [{ value: 110 }, { reason: 'missing' }, { reason: 'failed' }, { reason: 'unmeasured' }]);
  assert.deepEqual(['ok', 'none', 'failed'].map((id) => cell(timed, id, 'error')), [{ value: 0.05 }, { reason: 'missing' }, { reason: 'failed' }]);
  assert.deepEqual(['ok', 'none', 'model', 'other'].map((id) => cell(timed, id, 'prediction')), [{ value: 12 }, { reason: 'missing' }, { reason: 'unsupported' }, { reason: 'other-cpu' }]);
  assert.deepEqual([cell(predicted, 'ok', 'time'), cell(predicted, 'ok', 'prediction')], [{ reason: 'not-timed' }, { value: 12 }]);
  assert.deepEqual(changeOf(timed, timed, ref(timed, 'ok'), ref(timed, 'ok')), { reason: 'conditions' });
  assert.throws(() => parseUnit(unit('x'), 'static'), /can’t hold measured times/); assert.throws(() => parseUnit(unit('x', { times: [0] }), 'hardware'), /not a measurement/);
  assert.throws(() => parseHeader({ ...header(), units: [], timeUnit: 'ms' }), /use ns/);
  assert.equal(statsOf([]), null); assert.deepEqual(statsOf([5, 1, 100, 3]), { count: 4, min: 1, median: 4, worst: 100 });
});

test('a faster candidate over its tolerance is flagged, and a batch is not split between its elements', async () => {
  const batch = { elementIds: ['x', 'y'], mapping: 'batch' as const };
  const { entries } = await shelfWith([header(), [unit('p'), unit('g', batch)]], [header({ name: 'b' }), [unit('p', { times: [10, 11, 12], error: { max: 0.3, mean: 0.1 } }), unit('g', { ...batch, elementIds: ['x'] })]]);
  const [a, b] = entries as [Entry, Entry];
  const change = changeOf(a, b, ref(a, 'p'), ref(b, 'p')); assert.ok('median' in change && change.median < 0);
  assert.deepEqual([exceeds(a, a.units.p), exceeds(b, b.units.p), exceeds(b, undefined)], [false, true, false]);
  assert.equal(unitFor(a, 'k', 'y')!.id, 'g'); assert.equal(unitFor(a, 'other', 'y'), undefined);
  assert.deepEqual(changeOf(a, b, ref(a, 'g'), ref(b, 'g')), { reason: 'granularity' });
  await assert.rejects(shelfWith([header(), [unit('p'), unit('q', { elementIds: ['p'] })]]), /Two units claim p/);
});

test('a large report is read in ranges, and late, foreign or damaged answers change nothing else', async () => {
  const units = Array.from({ length: 5000 }, (_, index) => unit(`u${index}`, { label: '曲線', times: Array.from({ length: 30 }, (_, run) => 100 + index + run) }));
  const file = new TextEncoder().encode(await writeReport(header(), units)); const reads: Array<[number, number]> = []; const gates: Array<() => void> = []; let hold = false;
  const source: ByteSource = async (from, to) => { reads.push([from, to]); if (hold) await new Promise<void>((resolve) => { gates.push(resolve); }); return file.slice(from, to); };
  const shelf = new ReportShelf(); const key = (await shelf.open(source))!;
  const before = reads.length; await shelf.load(key, ['u10', 'u11', 'u4000']);
  assert.deepEqual([reads.length - before, Object.keys(shelf.get(key)!.units)], [2, ['u10', 'u11', 'u4000']], 'neighbours share one request');
  assert.ok(reads.slice(before).reduce((sum, [from, to]) => sum + to - from, 0) < file.length / 500);
  await shelf.load(key, ['u10']); assert.equal(reads.length - before, 2, 'nothing is read twice');
  hold = true; const slow = shelf.load(key, ['u1']); const quick = shelf.load(key, ['u2']); await new Promise((resolve) => setTimeout(resolve, 5));
  gates[1]!(); await quick; assert.deepEqual([shelf.get(key)!.units.u2!.times![0], shelf.get(key)!.units.u1], [102, undefined]);
  assert.deepEqual(cellOf(shelf.get(key)!, ref(shelf.get(key)!, 'u1'), 'time', 'in-1'), { reason: 'not-loaded' });
  gates[0]!(); await slow; assert.equal(shelf.get(key)!.units.u1!.times![0], 101, 'answers in the wrong order land on their own unit');
  const late = shelf.load(key, ['u3']); await new Promise((resolve) => setTimeout(resolve, 5)); shelf.clear(); hold = false; const next = (await shelf.open(source))!; gates[2]!(); await late;
  assert.deepEqual(shelf.get(next)!.units, {}, 'an answer for a closed report is dropped');
  const bad = file.slice(); const spot = shelf.get(next)!.header.units[7]!; bad[file.indexOf(10) + 1 + spot.offset + 60]! ^= 1;
  const broken = new ReportShelf(); let down = true; const again = (await broken.open(async (from, to) => { if (from > 0 && down) throw new Error('offline'); return bad.slice(from, to); }))!;
  await broken.load(again, ['u6', 'u7']); assert.deepEqual(broken.get(again)!.failed, { u6: 'unreachable', u7: 'unreachable' });
  down = false; await broken.load(again, ['u6', 'u7']); assert.deepEqual([Object.keys(broken.get(again)!.units), broken.get(again)!.failed], [['u6'], { u7: 'damaged' }]);
});

test('a server that ignores ranges, or sends the wrong one, does not shift the data', async () => {
  const file = new TextEncoder().encode('0123456789'); const reply = (status: number, body: Uint8Array | null, headers = {}) => (async () => new Response(body as BodyInit | null, { status, headers })) as typeof fetch;
  const read = async (get: typeof fetch) => new TextDecoder().decode(await urlSource('u', get)(2, 5));
  assert.deepEqual([await read(reply(200, file)), await read(reply(206, file.slice(2, 5), { 'content-range': 'bytes 2-4/10' })), await read(reply(416, null))], ['234', '234', '']);
  await assert.rejects(read(reply(206, file.slice(0, 3), { 'content-range': 'bytes 0-2/10' })), /another range/); await assert.rejects(read(reply(404, null)), /404/);
});

test('a saved comparison reopens with the same conditions, raw times and versions, and the shared page escapes them', async () => {
  const { shelf, keys, entries } = await shelfWith([header(), [unit('p')]], [header({ name: 'b' }), [unit('p', { times: [1, 2, 3] })]]);
  const saved: ComparisonDocument = { name: 'n', svg: '<svg/>', reports: await Promise.all(keys.map((key) => shelf.textOf(key))), keys, kernel: 'k', elementId: 'p' };
  const parse = { document: parseComparison, input: () => null, sample: () => null };
  const { document } = await readRunFile<ComparisonDocument, null, null>(writeRunFile('c', saved, []), 'c', parse); assert.deepEqual(document, saved);
  const again = new ReportShelf();
  for (const [index, report] of document.reports.entries()) { assert.equal(await again.open(blobSource(new Blob([report]))), keys[index]); await again.load(keys[index]!, ['p']); assert.deepEqual(again.get(keys[index]!), entries[index]); }
  const edited = new ReportShelf(); const key = (await edited.open(blobSource(new Blob([document.reports[1]!.replace('[1,2,3]', '[1,2,2]')]))))!; await edited.load(key, ['p']);
  assert.deepEqual(edited.get(key)!.failed, { p: 'damaged' }, 'an edited time is refused');
  assert.notEqual(await edited.open(blobSource(new Blob([document.reports[0]!.replace('-O2', '-O3')]))), keys[0]);
  const page = comparisonHtml('<script>', '<svg/>', [{ title: 'T', rows: [['h'], ['<img src=x>']] }]); assert.ok(!page.includes('<script>') && !page.includes('<img'));
});

test('the example reports match the drawing and hold each case the screen has to show', async () => {
  const folder = new URL('../public/demos/', import.meta.url); const svg = readFileSync(new URL('performance-part.svg', folder), 'utf8'); const input = await digest(svg);
  const { elements } = prepareSvg(svg, new DOMParser() as unknown as globalThis.DOMParser); const shelf = new ReportShelf(); const found: Record<string, Entry> = {};
  for (const name of ['baseline', 'fixed-point', 'size', 'emulated', 'older-drawing', 'prediction']) { const key = (await shelf.open(blobSource(new Blob([readFileSync(new URL(`performance-${name}.perf.jsonl`, folder))]))))!; await shelf.load(key, shelf.get(key)!.header.units.map(({ id }) => id)); found[name] = shelf.get(key)!; assert.deepEqual(found[name].failed, {}); assert.equal(found[name].header.fake, true); }
  assert.ok(found.baseline!.header.units.every((item) => item.elementIds.every((id) => elements.has(id))));
  assert.equal(found.baseline!.header.input.digest, input);
  const base = found.baseline!; const blocks = Object.fromEntries(Object.entries(found).map(([name, entry]) => [name, compareConditions(base, entry).blocks]));
  assert.deepEqual(blocks, { baseline: ['same-report'], 'fixed-point': [], size: [], emulated: ['method'], 'older-drawing': ['input'], prediction: ['method'] });
  const fixed = found['fixed-point']!; const units: Record<string, WorkUnit> = fixed.units;
  assert.equal(exceeds(fixed, units['flatten/dense-curve']), true); assert.deepEqual(cellOf(fixed, ref(fixed, 'flatten/bore'), 'time', input), { reason: 'failed' });
  assert.deepEqual(cellOf(fixed, unitFor(fixed, 'flatten', 'bracket'), 'time', input), { reason: 'unmeasured' });
});
