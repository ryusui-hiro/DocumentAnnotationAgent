import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { digest, readRunFile, RunBook, writeRunFile } from './runs/runs';
import { createTabletopFake, parseTabletopSample } from './runs/tabletop';
import { addVariant, buildScene, differences, evaluationKind, exampleEvaluation, failureOf, generateVariants, nextBatch, parseEvaluationDocument, parseEvaluationInput, reportOf, sameSpec, specOf, suggestNear, variantStates, versionsOf, type Boxes, type EvaluationDocument, type EvaluationInput, type EvaluationRun, type VariantState } from './evaluation/evaluation';

const svg = readFileSync(new URL('../public/demos/evaluation-desk.svg', import.meta.url), 'utf8');
const boxes: Boxes = Object.fromEntries([...svg.matchAll(/<rect ([^>]*)>/gu)].map(([, attributes]) => { const value = (name: string) => Number(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'u').exec(attributes!)?.[1] ?? 0); return [/id="([^"]*)"/u.exec(attributes!)![1]!, { x: value('x'), y: value('y'), width: value('width'), height: value('height') }]; }));
const bounds = { x: 0, y: 0, width: 480, height: 300 };
const example = () => generateVariants(exampleEvaluation('scene-1', svg), new Set());
const states = (document: EvaluationDocument, runs: readonly EvaluationRun[] = []) => variantStates(document, runs, boxes, bounds);
const until = async (done: () => boolean) => { for (let index = 0; index < 4000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };
const newBook = (options = {}) => new RunBook(createTabletopFake<EvaluationInput>(0), { parallel: 4, ...options });
const send = (book: ReturnType<typeof newBook>, state: VariantState, id: string, trouble?: EvaluationInput['trouble']) => book.start({ spec: state.spec, scene: state.scene!, ...(trouble ? { trouble } : {}) }, versionsOf(state.spec), id);
const list = (book: ReturnType<typeof newBook>) => book.records as readonly EvaluationRun[];
const settled = (book: ReturnType<typeof newBook>) => until(() => book.records.every(({ status }) => ['passed', 'failed', 'error', 'cancelled'].includes(status)));

test('twenty variants are made, run and counted, and invalid ones say why and never run', async () => {
  const document = example(); const before = states(document);
  assert.equal(before.length, 20); assert.deepEqual(reportOf(before).counts, { success: 0, unmet: 0, error: 0, invalid: 4, unfinished: 16 });
  assert.deepEqual(before.find(({ category }) => category === 'invalid')!.problems, [{ code: 'overlap', ids: ['cup-a', 'bin'] }]);
  const book = newBook(); for (const state of nextBatch(before, 20)) await send(book, state, state.variant.id);
  await settled(book); const after = states(document, list(book)); const report = reportOf(after);
  assert.equal(book.records.length, 16); assert.deepEqual(report.counts, { success: 5, unmet: 11, error: 0, invalid: 4, unfinished: 0 });
  assert.equal(report.total, Object.values(report.counts).reduce((sum, count) => sum + count, 0));
  assert.deepEqual([report.videoQuality, report.realRobot], [null, null], 'what was not measured has no value');
  const failures = Object.fromEntries(after.flatMap(({ variant, run }) => { const failure = run && failureOf(run); return failure ? [[`${variant.values['cup-a.dy']}/${variant.values['post-bottom.dy']}`, `${failure.result} ${failure.near}`.trim()]] : []; }));
  assert.deepEqual([failures['0/-20'], failures['-10/0'], failures['-15/0']], ['dropped post-bottom', 'off-target', 'missed']);
});

test('the conditions shown, saved and sent are the same, and the scene follows from them', async () => {
  const document = example(); const book = newBook(); const state = states(document)[6]!;
  await send(book, state, 'one'); await settled(book); const run = list(book)[0]!;
  assert.deepEqual(state.spec.changed, [{ key: 'cup-a.dy', value: -5 }, { key: 'post-bottom.dy', value: -20 }]);
  assert.deepEqual(run.manifest.input.spec, specOf(document, document.variants[6]!));
  assert.deepEqual(buildScene(run.manifest.input.spec, boxes, bounds).scene, run.manifest.input.scene);
  assert.equal(run.manifest.input.scene.obstacles.find(({ id }) => id === 'post-bottom')!.y, -(228 - 20));
  const file = await readRunFile(writeRunFile(evaluationKind, { ...document, report: reportOf(states(document, list(book))) }, book.records), evaluationKind, { document: parseEvaluationDocument, input: parseEvaluationInput, sample: parseTabletopSample });
  assert.deepEqual(file.document, document); assert.ok(sameSpec(file.runs[0]!.manifest.input.spec, specOf(file.document, file.document.variants[6]!)));
  assert.equal(file.runs[0]!.manifest.inputDigest, await digest({ spec: state.spec, scene: state.scene }));
  assert.equal(states(file.document, file.runs)[6]!.category, 'success', '1 mm of room is enough');
});

test('changing the scene or a fixed condition leaves past runs as they were and out of the new count', async () => {
  const document = example(); const book = newBook(); await send(book, states(document)[0]!, 'old');
  const edited = { ...document, fixed: { ...document.fixed, scene: 'scene-2', robot: 'point-gripper-high' }, drawings: { ...document.drawings, 'scene-2': { name: 'new', svg: '<svg/>' } } };
  await settled(book); const [old] = list(book);
  assert.equal(states(document, [old!])[0]!.category, 'success'); assert.equal(states(edited, [old!])[0]!.run, null);
  assert.deepEqual([old!.manifest.versions.scene, old!.manifest.input.spec.fixed.robot, old!.manifest.input.scene.robot.carryHeight], ['scene-1', 'point-gripper-low', 60]);
  assert.deepEqual(differences(old!.manifest.input.spec, specOf(edited, edited.variants[2]!)).map(({ key, values }) => [key, ...values]), [['scene', 'scene-1', 'scene-2'], ['robot', 'point-gripper-low', 'point-gripper-high'], ['post-bottom.dy', '0', '-20']]);
});

test('invalid, broken, unmet, successful and unfinished stay apart under late, repeated, lost and stopped messages', async () => {
  const document = example(); const book = newBook(); const all = states(document); const runnable = all.filter(({ scene }) => scene);
  const cases = ['repeats', 'crash', 'gaps', 'lost', 'none'] as const;
  for (const [index, trouble] of cases.entries()) await send(book, runnable[index]!, trouble, trouble);
  await until(() => book.records.every(({ status }) => ['passed', 'failed', 'error', 'disconnected'].includes(status)));
  const category = (index: number) => states(document, list(book)).find(({ variant }) => variant.id === runnable[index]!.variant.id)!.category;
  assert.deepEqual(cases.map((_, index) => category(index)), ['success', 'error', 'unfinished', 'unfinished', 'success']);
  for (const { manifest, samples } of list(book)) assert.ok(samples.every(({ data }) => data.objects.length === manifest.input.scene.objects.length));
  book.reconnect('lost'); await settled(book); assert.equal(category(3), 'unmet'); assert.equal(book.records.length, 5, 'reconnecting is not a new run');
  for (const state of runnable.slice(0, 5)) { const { run } = states(document, list(book)).find(({ variant }) => variant.id === state.variant.id)!; assert.deepEqual(run!.manifest.input.spec, state.spec); }
  await send(book, runnable[1]!, 'again'); await settled(book); assert.equal(category(1), 'success', 'a new run of the same conditions counts instead');
});

test('no more runs start than asked for, and stopping keeps what is finished', async () => {
  const document = example(); assert.equal(nextBatch(states(document), 5).length, 5);
  const big = { ...document, ranges: [...document.ranges, { partId: 'cup-b', field: 'dx' as const, from: 0, to: 50, steps: 6 }] };
  assert.throws(() => generateVariants(big, new Set()), /Up to 100 variants fit; this would make 120/);
  const slow = new RunBook(createTabletopFake<EvaluationInput>(1), { parallel: 1 });
  for (const state of nextBatch(states(document), 4)) await slow.start({ spec: state.spec, scene: state.scene! }, versionsOf(state.spec), state.variant.id);
  await until(() => slow.records[0]!.status === 'passed'); for (const { manifest } of slow.records) slow.cancel(manifest.runId);
  await until(() => slow.records.every(({ status }) => ['passed', 'cancelled'].includes(status)));
  const { counts } = reportOf(states(document, slow.records as readonly EvaluationRun[])); assert.deepEqual([counts.success, counts.unfinished, counts.invalid], [1, 15, 4]);
  assert.equal(nextBatch(states(document, slow.records as readonly EvaluationRun[]), 100).length, 15, 'the unfinished ones can be run again');
});

test('suggestions lie between a success and a failure and keep their basis', async () => {
  let document = example(); const book = newBook(); for (const state of nextBatch(states(document), 20)) await send(book, state, `run-${state.variant.id}`); await settled(book);
  const [first] = suggestNear(states(document, list(book)));
  assert.deepEqual([first!.key, first!.values, first!.between, first!.basis], ['cup-a.dy', { 'cup-a.dy': -7.5, 'post-bottom.dy': 0 }, ['V5', 'V9'], ['run-V5', 'run-V9']]);
  document = addVariant(document, first!.values, 'suggested', first!.basis); const state = states(document, list(book)).at(-1)!;
  assert.deepEqual([state.variant.id, state.category], ['V21', 'unfinished']); await send(book, state, 'near'); await settled(book);
  const after = states(document, list(book)); assert.equal(after.at(-1)!.category, 'success');
  assert.ok(!suggestNear(after, 20).some(({ values }) => values['cup-a.dy'] === -7.5 && values['post-bottom.dy'] === 0));
  assert.deepEqual(parseEvaluationDocument(JSON.parse(JSON.stringify(document))).variants.at(-1), { id: 'V21', values: first!.values, origin: 'suggested', basis: first!.basis });
});

test('a taught robot can take the wrong object, one that knows ids does not, and a seed repeats its noise', async () => {
  const document = addVariant(exampleEvaluation('scene-1', svg), { 'cup-a.dx': 60, 'cup-b.dy': -70 }, 'person'); const book = newBook();
  await send(book, states(document)[0]!, 'taught'); const byId = { ...document, fixed: { ...document.fixed, policy: 'by-id' as const } }; await send(book, states(byId)[0]!, 'by-id'); await settled(book);
  assert.deepEqual([failureOf(list(book)[0]!)!.result, failureOf(list(book)[0]!)!.graspedId, list(book)[1]!.status], ['wrong-object', 'cup-b', 'passed']);
  const noisy = (seed: number) => { const next = { ...document, fixed: { ...document.fixed, pickNoise: 5, seed } }; return states(next)[0]!.scene!.operations[0]!.pick; };
  assert.deepEqual(noisy(1), noisy(1)); assert.notDeepEqual(noisy(1), noisy(2)); assert.ok(Math.abs(noisy(3).x - 70) <= 5);
});
