import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { createListing, createTrace, traceFixtures } from '../scripts/create-trace-demo';
import { buildReport } from './trace/report';
import { anchorAt, describePc, filterRange, functionSpans, instructionRow, LatestQuery, momentAt, newView, operationAt, operationNear, parseListing, queryTrace, readTrace, readView, selectedMotion, selectElement, selectInstruction, selectOperation, strokes, summarize, symbolState, thin, traceLimits, writeView, type Trace, type TraceAnswer, type TraceQuery } from './trace/trace';

const parser = new DOMParser() as unknown as globalThis.DOMParser; const serializer = new XMLSerializer() as unknown as globalThis.XMLSerializer;
const load = (source: string, options?: Parameters<typeof readTrace>[1]) => readTrace(new Blob([source]), options);
const normal = await load(createTrace()); const stopped = await load(createTrace({ stopped: true }));
const old = await parseListing(JSON.stringify(createListing('fw-1.0'))); const current = await parseListing(JSON.stringify(createListing('fw-1.1'))); const stripped = await parseListing(JSON.stringify(createListing('fw-1.1', true)));
const query = (trace: Trace, patch: Partial<TraceQuery> = {}): TraceQuery => ({ run: trace.key, from: null, to: null, operationId: '', elementId: '', pcFrom: '', pcTo: '', offset: 0, limit: 50, ...patch });
/** Changes the log's lines after the header. */
const edit = (source: string, change: (lines: string[]) => string[], header: Record<string, unknown> = {}) => { const [first, ...lines] = source.trimEnd().split('\n'); const next = change(lines); return [JSON.stringify({ ...JSON.parse(first!), ...header }), ...next].join('\n'); };

test('the demo files are what the generator writes', () => {
  for (const [name, content] of Object.entries(traceFixtures())) assert.equal(readFileSync(new URL(`../public/demos/${name}`, import.meta.url), 'utf8'), content, name);
});

test('a place in the drawing leads to its operation and function, and an instruction leads back', () => {
  assert.deepEqual([normal.outcome, stopped.outcome, stopped.partial, stopped.reason], ['completed', 'stopped', '', 'fault_stop']);
  // The lower right of the circle, in drawing units.
  const hit = operationNear(stopped, { x: 148, y: 103 }, 8)!; assert.equal(hit.operationId, 'op-4');
  const view = selectOperation(stopped, newView(stopped), hit.operationId); assert.equal(view.elementId, 'circle');
  const answer = queryTrace(stopped, query(stopped, { operationId: 'op-4', from: view.from, to: view.to }));
  assert.ok(answer.total > 100); assert.ok(answer.rows.every((row) => row.op === 'op-4'));
  assert.equal(describePc(stopped, current, answer.rows[0]!.pc)!.fn, 'draw_step');
  const stop = filterRange(stopped, current, 'fault_stop')!; const faults = queryTrace(stopped, query(stopped, stop));
  const back = selectInstruction(stopped, newView(stopped), faults.rows[0]!.index);
  assert.deepEqual([back.elementId, back.operationId, back.time], ['circle', 'op-5', faults.rows[0]!.t]);
  assert.equal(momentAt(stopped, back.time).readings[0]!.reading!.value, null, 'the input at the stop is an empty reading');
  assert.equal(stopped.instructions[anchorAt(stopped, back.time)!]!.pc, faults.rows[0]!.pc);
  // Several operations on one shape stay several.
  assert.deepEqual([selectElement(normal, newView(normal), 'circle').operationId, selectElement(normal, newView(normal), 'frame').operationId], ['', 'op-2']);
  assert.equal(operationNear(stopped, { x: 120, y: 128 }, 8)!.time, null, 'planned, never reached');
  assert.equal(operationNear(stopped, { x: 120, y: 75 }, 8), null);
});

test('observed, inferred and unresolved times stay apart', () => {
  const links = stopped.instructions.map((_, at) => instructionRow(stopped, at));
  assert.equal(links[0]!.link, 'observed'); assert.equal(links[1]!.link, 'inferred');
  const tail = links.at(-1)!; assert.deepEqual([tail.link, tail.from, tail.op], ['unresolved', null, '']);
  const kept = { ...newView(stopped), time: 400 }; assert.deepEqual(selectInstruction(stopped, kept, tail.index), { ...kept, instruction: tail.index }, 'an instruction without a time moves nothing');
  const lost = stopped.gaps.find((gap) => gap.stream === 'instructions')!; assert.equal(lost.count, 60); assert.ok(lost.from! < lost.to!);
  assert.ok(functionSpans(stopped, current).every((span) => !(span.from <= lost.from! && span.to > lost.to!)), 'no function is drawn across the gap');
});

test('gaps, clock slips and a clock without a match are found', async () => {
  assert.deepEqual([normal.gaps, normal.slips], [[], []]);
  assert.equal(stopped.gaps.find((gap) => gap.stream === 'motion')!.count, 10);
  assert.deepEqual(stopped.slips.map((slip) => slip.byMs), [-120]);
  assert.equal(momentAt(stopped, stopped.slips[0]!.from + 60).certain, false);
  assert.equal(momentAt(stopped, 95 * 40).certain, false, 'inside the lost positions'); assert.equal(momentAt(stopped, 400).certain, true);
  assert.equal(strokes(stopped.motion.slice(0, 200)).filter((line) => line.some(({ n }) => n < 90) && line.some(({ n }) => n >= 100)).length, 0, 'no line is drawn across lost positions');
  const loose = await load(edit(createTrace(), (lines) => lines, { clocks: [{ id: 'mcu', offsetMs: 0, errorMs: 0 }, { id: 'camera', offsetMs: null, errorMs: 0 }] }));
  const moment = momentAt(loose, 8000); assert.equal(moment.picture, null); assert.equal(moment.untimed, loose.pictures.length);
  assert.ok(momentAt(normal, 8000).picture);
  const repeated = await load(edit(createTrace(), (lines) => [lines[0]!, ...lines.slice(0, -1), JSON.stringify({ ...JSON.parse(lines.at(-1)!), records: lines.length })]));
  assert.deepEqual([repeated.motion.length, repeated.partial], [normal.motion.length, ''], 'a repeated record counts once');
});

test('a listing of another build or without symbols names nothing', () => {
  assert.deepEqual([symbolState(normal, old), symbolState(stopped, old), symbolState(stopped, stripped), symbolState(stopped, undefined)], ['ok', 'mismatch', 'stripped', 'none']);
  const pc = '0x08001aa0'; assert.ok(old.instructions.has('0x08001a40') && current.instructions.has('0x08001a40'), 'the same address exists in both builds');
  assert.equal(describePc(stopped, old, '0x08001a40'), null); assert.equal(describePc(stopped, current, pc)!.fn, 'sensor_wait');
  assert.deepEqual([describePc(stopped, stripped, pc)!.fn, describePc(stopped, stripped, pc)!.text], ['', 'adds r4, #1']);
  assert.equal(filterRange(stopped, old, 'fault_stop'), null); assert.deepEqual(filterRange(stopped, old, '08001A40'), { pcFrom: '0x08001a40', pcTo: '' });
  assert.ok(functionSpans(stopped, old).every((span) => !span.name));
  assert.equal(old.madeUp, true);
});

test('a late answer to an earlier question never replaces the newest one', async () => {
  const waiting: Array<() => void> = []; const shown: TraceAnswer[] = []; const aborted: boolean[] = [];
  const latest = new LatestQuery((asked, signal) => new Promise((resolve) => { const at = waiting.length; signal.addEventListener('abort', () => { aborted[at] = true; }); waiting.push(() => resolve(queryTrace(asked.run === normal.key ? normal : stopped, asked))); }), (answer) => shown.push(answer));
  const sends = [latest.send(query(normal, { operationId: 'op-2' })), latest.send(query(normal, { operationId: 'op-4' })), latest.send(query(stopped, { operationId: 'op-4' }))];
  waiting[2]!(); waiting[0]!(); waiting[1]!(); await Promise.all(sends);
  assert.deepEqual(shown.map((answer) => [answer.query.run, answer.query.operationId]), [[stopped.key, 'op-4']]); assert.deepEqual(aborted, [true, true]);
  const last = latest.send(query(normal)); latest.stop(); waiting[3]!(); await last; assert.equal(shown.length, 1, 'a closed view shows nothing');
  // Two views of one log ask separately.
  const other: TraceAnswer[] = []; const second = new LatestQuery(async (asked) => queryTrace(normal, asked), (answer) => other.push(answer)); const first = new LatestQuery(async (asked) => queryTrace(normal, asked), (answer) => shown.push(answer));
  await Promise.all([first.send(query(normal, { operationId: 'op-2' })), second.send(query(normal, { operationId: 'op-7' }))]);
  assert.deepEqual([shown.at(-1)!.query.operationId, other[0]!.query.operationId], ['op-2', 'op-7']);
  const failed: string[] = []; const wrong = new LatestQuery(async (asked) => queryTrace(stopped, asked), () => assert.fail('another log answered'), (message) => failed.push(message)); await wrong.send(query(normal)); assert.equal(failed.length, 1);
});

test('two runs keep their own versions, also in a saved view', () => {
  const views = [{ trace: normal, view: selectOperation(normal, newView(normal, old.key), 'op-2'), listing: old }, { trace: stopped, view: selectOperation(stopped, newView(stopped, current.key), 'op-5'), listing: current }];
  assert.deepEqual(views.map(({ trace }) => trace.header.versions), [{ scene: 'scene-1', calibration: 'cal-3', firmware: 'fw-1.0' }, { scene: 'scene-1', calibration: 'cal-4', firmware: 'fw-1.1' }]);
  const [a, b] = views.map(({ trace }) => summarize(trace, selectOperation(trace, newView(trace), 'op-2')));
  assert.ok(Math.abs(a!.distance - 320) < 12, String(a!.distance)); assert.equal(a!.lost, 0); assert.equal(b!.lost, 10); assert.ok(b!.deviation! > a!.deviation!);
  const saved = readView(writeView(views));
  assert.deepEqual(saved.map((item) => [item.digest, item.listing!.digest, item.view]), views.map(({ trace, view, listing }) => [trace.digest, listing.key, view]));
  assert.ok(!writeView(views).includes('<svg'), 'the log itself is not copied');
  assert.throws(() => readView(writeView(views).replace(`"run": "${normal.key}"`, `"run": "${stopped.key}"`)), /another log/);
});

test('range, count and load limits hold, and a partial log is never a whole result', async () => {
  const all = queryTrace(normal, query(normal, { limit: 1e9 })); assert.equal(all.rows.length, traceLimits.rows); assert.equal(all.total, normal.instructions.length); assert.ok(!all.partial && !all.cut);
  const page = queryTrace(normal, query(normal, { offset: 190, limit: 20, find: normal.instructions.length - 1 })); assert.equal(page.rows[0]!.index, 190); assert.equal(page.position, all.total - 1);
  assert.equal(queryTrace(normal, query(normal, { from: 0, to: traceLimits.rangeMs + 1 })).cut, true);
  const source = createTrace({ repeat: 20 });
  const capped = await load(source, { limits: { records: 1000, characters: 1e9 } }); assert.deepEqual([capped.partial, capped.read, capped.outcome, capped.digest], ['limit', 1000, 'unknown', '']);
  assert.equal(queryTrace(capped, query(capped)).partial, true); assert.throws(() => writeView([{ trace: capped, view: newView(capped), listing: undefined }]), /partly read/);
  const abort = new AbortController(); const steps: number[] = [];
  const cancelled = await load(source, { signal: abort.signal, progress: (read) => { steps.push(read); if (steps.length === 2) abort.abort(); } });
  assert.deepEqual([cancelled.partial, cancelled.outcome], ['cancelled', 'unknown']); assert.ok(cancelled.read >= 9000 && cancelled.read < cancelled.header.records);
  const half = source.slice(0, source.length / 2); assert.equal((await load(half)).partial, 'cut');
  assert.equal((await load(edit(createTrace(), (lines) => lines.filter((_, at) => at !== 5)))).partial, 'cut', 'a missing line is noticed');
  await assert.rejects(load(edit(createTrace(), (lines) => ['{"k":', ...lines])), /damaged/); await assert.rejects(load('{"kind":"other"}'), /not a trace/); await assert.rejects(load(''), /not a trace/);
  assert.ok(thin(Array.from({ length: 100_000 }, (_, at) => at), 600).length <= 601); 
  const long = (await load(source)).motion; const drawn = strokes(long, 3000).flat(); assert.ok(drawn.length <= 3000, String(drawn.length));
  assert.ok([[10, 10], [110, 10], [110, 70], [10, 70]].every(([x, y]) => drawn.some((point) => Math.hypot(point.x - x!, point.y - y!) < 2)), 'a long log keeps its corners');
});

test('the report holds the drawing, the numbers, the versions and the sources that can’t be shown', () => {
  const at = queryTrace(stopped, query(stopped, filterRange(stopped, current, 'fault_stop')!)).rows[1]!.index;
  const html = buildReport([{ trace: normal, view: selectOperation(normal, newView(normal), 'op-4'), listing: old }, { trace: stopped, view: selectInstruction(stopped, newView(stopped), at), listing: current }], parser, serializer);
  assert.equal(html.match(/<svg/gu)!.length, 2); assert.match(html, /<polyline/);
  for (const part of [normal.digest, stopped.digest, 'cal-3', 'cal-4', 'fixture-10a4c7e2', 'fixture-11d95b03', 'Made-up disassembly', 'Sources not available', 'fault.c:4', 'Stopped early', '-120 ms', `/ ${selectedMotion(normal, selectOperation(normal, newView(normal), 'op-4')).length}`]) assert.ok(html.includes(part), part);
  assert.ok(!/<script|https?:\/\/(?!www\.w3\.org)/u.test(html));
  const mismatch = buildReport([{ trace: stopped, view: newView(stopped), listing: old }], parser, serializer); assert.match(mismatch, /Build ID mismatch/); assert.ok(!mismatch.includes('draw_step'));
});

test('text from a log can’t become markup in the report', async () => {
  const trace = await load(edit(createTrace(), (lines) => lines, { name: '<img src=x onerror=alert(1)>', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><script>alert(1)</script></svg>' }));
  const html = buildReport([{ trace, view: newView(trace), listing: undefined }], parser, serializer); assert.ok(!/<script|<img src=x/u.test(html));
  assert.equal(operationAt(trace, -1), '');
});
