import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { digest, isFinished, readRunFile, RunBook, writeRunFile, type RunListener } from './runs/runs';
import { createFakePlotter } from './plotter/fakePlotter';
import { addLine, attemptId, continueJob, drawnLines, isJobComplete, jobProgress, jobsOf, largestOffset, parsePlotInput, parsePlotSample, parsePlotterDocument, planChanges, planLines, pointAlong, splitStrokes, toPlotter, type Calibration, type Fault, type Plan, type PlanRequest, type PlotRun, type PlotSample, type PlotterAdapter, type PlotterDocument, type Point } from './plotter/plotter';

const until = async (done: () => boolean) => { for (let index = 0; index < 2000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };
const lineFrom = (a: Point, b: Point): Point[] => Array.from({ length: 41 }, (_, at) => ({ x: a.x + (b.x - a.x) * at / 40, y: a.y + (b.y - a.y) * at / 40 }));
const calibration: Calibration = { version: 1, mmPerUnit: 0.5, x: 10, y: 10 };
const steps: PlanRequest['steps'] = ['wall', 'roof', 'door'].map((elementId, at) => ({ id: `op-${at + 1}`, elementId, kind: 'draw', speed: 40, by: 'machine', points: lineFrom({ x: 0, y: at * 20 }, { x: 80, y: at * 20 }) }));
const request = (patch: Partial<PlanRequest> = {}): PlanRequest => ({ drawing: 'd1', steps, calibration, surface: 'flat', ...patch });
const planned = async (adapter: PlotterAdapter, patch: Partial<PlanRequest> = {}) => { const answer = await adapter.plan(request(patch)); assert.ok(answer.plan, JSON.stringify(answer.problems)); return answer.plan; };
const setup = async (fault: Fault = 'none', stepMs = 0) => { const adapter = createFakePlotter(stepMs); const book = new RunBook(adapter, { parallel: 1, silenceMs: 500 }); const plan = await planned(adapter); const input = { jobId: 'job', attempt: 1, plan, from: {}, fault }; await book.start(input, { drawing: 'd1' }, attemptId('job', 1)); return { adapter, book, plan, input, run: () => book.get('job/1') as PlotRun, attempts: () => jobsOf(book.records)[0]!.attempts }; };
const states = (attempts: readonly PlotRun[]) => [...jobProgress(attempts).values()].map((item) => item.state);
/** Every millimetre of a job once, and none twice. */
const inkedOnce = (adapter: ReturnType<typeof createFakePlotter>, plan: Plan) => { for (const { id, length } of plan.operations) { let at = 0; for (const part of adapter.inked.filter((item) => item.op === id)) { assert.equal(part.from, at, `${id} was drawn twice or skipped`); at = part.to; } assert.ok(Math.abs(at - length) < 1e-6, id); } };

test('plan, progress and result share one operation id for each line', async () => {
  const { adapter, book, plan, attempts } = await setup();
  await until(() => book.records[0]!.samples.some(({ data }) => data.op === 'op-2')); assert.deepEqual(states(attempts()), ['completed', 'running', 'planned']); assert.equal(isJobComplete(attempts()), false);
  await until(() => isFinished(book.records[0]!)); assert.deepEqual(states(attempts()), ['completed', 'completed', 'completed']); assert.equal(isJobComplete(attempts()), true); inkedOnce(adapter, plan);
  assert.deepEqual([...new Set(drawnLines(attempts()[0]!).map((line) => line.op))], plan.operations.map((item) => item.id)); assert.deepEqual(plan.operations.map((item) => item.elementId), ['wall', 'roof', 'door']);
  const offset = largestOffset(attempts())!; assert.ok(offset > 0.05 && offset < 0.2);
});

test('without a scale nothing has millimetres, and no plan is made', async () => {
  const unset = { ...calibration, mmPerUnit: 0 }; assert.equal(toPlotter({ x: 20, y: 20 }, unset), null);
  assert.deepEqual(await createFakePlotter(0).plan(request({ calibration: unset })), { plan: null, problems: [{ code: 'no-scale', operationId: '' }] });
  assert.deepEqual(toPlotter({ x: 20, y: 20 }, calibration), { x: 20, y: 20 }); assert.deepEqual((await planned(createFakePlotter(0))).operations[0]!.strokes[0]!.at(-1), { x: 50, y: 10 });
});

test('stopping, continuing and repeated commands draw every stretch once and keep the ids', async () => {
  const { adapter, book, plan, input, attempts } = await setup('none', 1);
  await book.start({ ...input, plan: { ...plan, id: 'other' } }, {}, attemptId('job', 1)); assert.equal(book.records.length, 1, 'the same attempt is not started twice');
  await until(() => book.records[0]!.samples.some(({ data }) => data.op === 'op-2')); book.cancel('job/1'); await until(() => book.records[0]!.status === 'cancelled');
  assert.deepEqual(states(attempts()), ['completed', 'partial', 'planned']); const before = adapter.inked.length;
  const next = await continueJob(adapter, attempts()); assert.ok(next && next !== 'running'); assert.deepEqual([next.plan.id, next.attempt, next.from['op-1']!.done], [plan.id, 2, true]);
  await Promise.all([book.start(next, {}, attemptId('job', next.attempt)), book.start(next, {}, attemptId('job', next.attempt)).catch(() => undefined)]);
  await until(() => book.get('job/2')?.status === 'passed'); assert.equal(book.records.length, 2);
  assert.ok(adapter.inked.length > before); inkedOnce(adapter, plan); assert.equal(isJobComplete(attempts()), true);
  // Even a command that claims nothing was drawn is checked against the machine's own record.
  const inked = adapter.inked.length; await book.start({ ...input, attempt: 3 }, {}, 'job/3'); await until(() => book.get('job/3')?.status === 'passed'); assert.equal(adapter.inked.length, inked);
});

test('a lost connection leaves the rest unknown, and reconnecting finds the same run', async () => {
  const { adapter, book, plan, attempts, run } = await setup('lost');
  await until(() => run().status === 'disconnected'); assert.deepEqual(states(attempts()), ['completed', 'unknown', 'unknown'].map((state, at) => run().samples.some(({ data }) => data.op === `op-${at + 1}` && data.done) ? 'completed' : state) as never); assert.equal(isJobComplete(attempts()), false);
  await until(() => adapter.inked.reduce((sum, item) => sum + item.to - item.from, 0) >= plan.length - 1e-6); assert.equal(run().status, 'disconnected', 'the machine finished, but nobody has said so here');
  book.reconnect('job/1'); await until(() => run().status === 'passed'); assert.equal(isJobComplete(attempts()), true); assert.equal(book.records.length, 1); inkedOnce(adapter, plan);
});

test('a machine that forgot the job is not sent the rest on a guess', async () => {
  const { adapter, book, attempts, run } = await setup('restart');
  await until(() => run().status === 'disconnected'); book.reconnect('job/1'); assert.equal(run().status, 'disconnected');
  const before = adapter.inked.length; assert.equal(await continueJob(adapter, attempts()), null); assert.equal(adapter.inked.length, before); assert.ok(states(attempts()).includes('unknown'));
  const lost = await setup('lost', 3); await until(() => lost.run().status === 'disconnected'); assert.equal(await continueJob(lost.adapter, lost.attempts()), 'running', 'still drawing: reconnect, do not send again'); lost.book.dispose();
});

test('repeats, old reports and reports of another run change nothing', async () => {
  const clean = await setup(); const noisy = await setup('repeat'); await until(() => clean.run().status === 'passed' && noisy.run().status === 'passed');
  assert.deepEqual(noisy.run().samples, clean.run().samples); assert.deepEqual(states(noisy.attempts()), states(clean.attempts()));
});

test('missing reports and a jam are never shown as complete', async () => {
  const gaps = await setup('missing'); await until(() => isFinished(gaps.run())); assert.equal(gaps.run().missing.length, 6); assert.equal(isJobComplete(gaps.attempts()), false);
  assert.ok(drawnLines(gaps.run()).length > gaps.plan.operations.length, 'the line is broken where reports are missing');
  gaps.book.reconnect('job/1'); await until(() => !gaps.run().missing.length); assert.equal(isJobComplete(gaps.attempts()), true, 'the missing reports arrived');
  const jam = await setup('jam'); await until(() => isFinished(jam.run())); assert.deepEqual(states(jam.attempts()), ['completed', 'failed', 'planned']); assert.equal(isJobComplete(jam.attempts()), false);
  const next = await continueJob(jam.adapter, jam.attempts()); assert.ok(next && next !== 'running'); await jam.book.start(next, {}, attemptId('job', 2)); await until(() => jam.book.get('job/2')?.status === 'passed'); inkedOnce(jam.adapter, jam.plan); assert.equal(isJobComplete(jam.attempts()), true);
  // An ending without the machine's word on an operation leaves that operation unknown.
  const run = jam.run(); const silent: PlotRun = { ...run, status: 'passed', samples: run.samples.map((item) => ({ ...item, data: { ...item.data, done: false } })) }; assert.deepEqual(states([silent]), ['unknown', 'unknown', 'unknown']);
});

test('unsupported work, places out of reach and a failing planner give reasons and no plan', async () => {
  const adapter = createFakePlotter(0); const codes = async (patch: Partial<PlanRequest>) => { const answer = await adapter.plan(request(patch)); assert.equal(answer.plan, null); return answer.problems.map(({ code, operationId }) => `${code}:${operationId}`); };
  assert.deepEqual(await codes({ steps: [steps[0]!, { ...steps[1]!, kind: 'photo' }] }), ['unsupported-kind:op-2']); assert.deepEqual(await codes({ surface: 'curved' }), ['unsupported-surface:']);
  assert.deepEqual(await codes({ calibration: { ...calibration, x: 170 } }), ['out-of-range:op-1', 'out-of-range:op-2', 'out-of-range:op-3']); assert.deepEqual(await codes({ steps: [{ ...steps[0]!, speed: 900 }] }), ['bad-speed:op-1']);
  assert.deepEqual(await codes({ steps: [steps[0]!, { ...steps[1]!, points: null }] }), ['no-shape:op-2']); assert.deepEqual(await codes({ fault: 'plan' }), ['planner-failed:']); assert.deepEqual(await codes({ steps: steps.map((step) => ({ ...step, by: 'person' })) }), ['no-steps:']);
  const plan = await planned(adapter); const book = new RunBook(adapter); await assert.rejects(book.start({ jobId: 'x', attempt: 1, from: {}, fault: 'none', plan: { ...plan, surface: 'curved' } }, {}, 'x/1'), /unsupported-surface/); assert.equal(book.records.length, 0);
});

test('an edited drawing is compared with the old plan, and a run keeps what it started with', async () => {
  const { plan, run } = await setup('none', 1); const original = structuredClone(plan);
  const edited = [steps[1]!, steps[0]!, { ...steps[2]!, points: lineFrom({ x: 0, y: 40 }, { x: 80, y: 60 }) }, { ...steps[0]!, id: 'op-4', elementId: 'sun' }, { ...steps[0]!, id: 'op-5', elementId: 'hand-1', by: 'person' as const }];
  const changes = planChanges(plan, edited, calibration, 'flat'); assert.deepEqual([...changes.steps], [['op-2', 'moved'], ['op-1', 'moved'], ['op-3', 'changed'], ['op-4', 'added'], ['op-5', 'person']]); assert.equal(changes.any, true);
  assert.deepEqual(planChanges(plan, edited.slice(0, 2), calibration, 'flat').removed.map((item) => item.elementId), ['door']); assert.equal(planChanges(plan, steps, { ...calibration, mmPerUnit: 0.6 }, 'flat').calibration, true);
  assert.equal(planChanges(plan, steps.map((step) => ({ ...step, points: step.points!.map(({ x, y }) => ({ x: x + 1e-4, y })) })), calibration, 'flat').any, false, 'rounding is not an edit');
  plan.operations[0]!.strokes[0]![0]!.x = 999; await until(() => isFinished(run())); assert.deepEqual(run().manifest.input.plan, original); assert.equal(await digest(run().manifest.input), run().manifest.inputDigest);
  const added = addLine('<svg xmlns="http://www.w3.org/2000/svg"><path id="hand-1"/></svg>\n', [{ x: 1, y: 2 }, { x: 3, y: 4 }]); assert.equal(added.elementId, 'hand-2'); assert.match(added.svg, /points="1\.00,2\.00 3\.00,4\.00"[^>]*\/><\/svg>\n$/);
});

test('separate subpaths lift the pen, and straight runs need few points', () => {
  const strokes = splitStrokes([...lineFrom({ x: 0, y: 0 }, { x: 40, y: 0 }), ...lineFrom({ x: 90, y: 0 }, { x: 90, y: 40 })]); assert.deepEqual(strokes, [[{ x: 0, y: 0 }, { x: 40, y: 0 }], [{ x: 90, y: 0 }, { x: 90, y: 40 }]]);
  assert.deepEqual(pointAlong(strokes, 50), { x: 90, y: 10 }); assert.deepEqual(splitStrokes([]), []);
});

test('a runtime behind a JSON channel fits the adapter, and the page holds no driver', async () => {
  // Stands for a process or service: only text crosses the channel.
  const inner = createFakePlotter(0); const { port1, port2 } = new MessageChannel(); const listeners = new Map<string, RunListener<PlotSample>>(); const answers = new Map<number, (value: never) => void>(); let calls = 0;
  port2.onmessage = async ({ data }) => { const { call, name, args } = JSON.parse(data as string); const key = name === 'start' ? args[0].runId : args[0]; const listener: RunListener<PlotSample> = { event: (event) => port2.postMessage(JSON.stringify({ key, event })), closed: (reason) => port2.postMessage(JSON.stringify({ key, reason })) }; if (name === 'start') inner.start(args[0], listener); else if (name === 'attach') inner.attach(args[0], args[1], listener); else if (name === 'cancel') inner.cancel(args[0]); else port2.postMessage(JSON.stringify({ call, value: await (name === 'plan' ? inner.plan(args[0]) : inner.job(args[0])) })); };
  port1.onmessage = ({ data }) => { const message = JSON.parse(data as string); if (message.call !== undefined) answers.get(message.call)!(message.value as never); else if (message.event) listeners.get(message.key)?.event(message.event); else listeners.get(message.key)?.closed(message.reason); };
  const send = (name: string, ...args: unknown[]) => port1.postMessage(JSON.stringify({ call: calls += 1, name, args })); const ask = <T,>(name: string, ...args: unknown[]) => new Promise<T>((resolve) => { send(name, ...args); answers.set(calls, resolve as never); });
  const remote: PlotterAdapter = { id: 'remote', version: '7', kind: 'simulation', capabilities: inner.capabilities, plan: (item) => ask('plan', item), job: (id) => ask('job', id), cancel: (id) => send('cancel', id), start: (manifest, listener) => { listeners.set(manifest.runId, listener); send('start', manifest); return () => listeners.delete(manifest.runId); }, attach: (id, from, listener) => { listeners.set(id, listener); send('attach', id, from); return () => listeners.delete(id); } };
  try {
    const book = new RunBook(remote); const plan = await planned(remote); await book.start({ jobId: 'r', attempt: 1, plan, from: {}, fault: 'lost' }, {}, 'r/1'); await until(() => book.records[0]!.status === 'disconnected'); book.reconnect('r/1'); await until(() => book.records[0]!.status === 'passed');
    assert.equal(isJobComplete(jobsOf(book.records as PlotRun[])[0]!.attempts), true); assert.equal(book.records[0]!.manifest.runner.kind, 'simulation');
  } finally { port1.close(); port2.close(); }
  const folder = new URL('./plotter/', import.meta.url); const allowed = /^(react|lucide-react|\.\.?\/.*)$/u;
  for (const name of readdirSync(folder).filter((item) => /\.tsx?$/u.test(item))) { const source = readFileSync(new URL(name, folder), 'utf8'); for (const [, from] of source.matchAll(/from '([^']+)'/gu)) assert.match(from!, allowed, name); assert.doesNotMatch(source, /navigator\.(serial|usb|bluetooth|hid)|WebSocket|@tauri/u, name); }
});

test('the recorded demo can be drawn again with the same reports', async () => {
  const path = new URL('../public/demos/plotter-house.run.json', import.meta.url); assert.ok(existsSync(path));
  const parse = { document: parsePlotterDocument, input: parsePlotInput, sample: parsePlotSample };
  const file = await readRunFile<PlotterDocument, PlotRun['manifest']['input'], PlotSample>(readFileSync(path, 'utf8'), 'astra-plotter', parse);
  assert.equal(file.document.svg, readFileSync(new URL('../public/demos/plotter-house.svg', import.meta.url), 'utf8')); const recorded = file.runs[0]!; assert.deepEqual([recorded.manifest.runner.kind, recorded.manifest.runner.id], ['fake', 'fake-pen-plotter']); assert.match(recorded.manifest.versions.environment!, /Chrome/); assert.equal(isJobComplete(file.runs), true);
  const book = new RunBook(createFakePlotter(0)); await book.start(recorded.manifest.input, recorded.manifest.versions, recorded.manifest.runId); await until(() => isFinished(book.records[0]!)); assert.deepEqual(book.records[0]!.samples, recorded.samples);
  const again = await readRunFile(writeRunFile('astra-plotter', file.document, book.records), 'astra-plotter', parse); assert.deepEqual(again.document, file.document);
  assert.ok((await planLines({ drawing: 'x', steps, calibration, surface: 'flat' }, createFakePlotter(0).capabilities)).plan);
});
