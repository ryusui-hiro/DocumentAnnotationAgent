import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { readRunFile, RunBook, writeRunFile, type RunRecord } from './runs/runs';
import { checkDrawings, createTabletopFake, parseTabletopSample } from './runs/tabletop';
import { basisOf, cardResults, editCard, mergeProposal, newStory, parseStoryDocument, parseStoryInput, planStory, proposeByRules, readDrawing, revise, ruleProvider, runApplies, storyInput, storyKind, storyVersions, withDrawing, type Boxes, type CardProblem, type ProposalRequest, type StoryDocument, type StoryInput, type StoryRun } from './storyboard/storyboard';

const svg = (name: string) => readFileSync(new URL(`../public/demos/storyboard-${name}.svg`, import.meta.url), 'utf8');
const parser = new DOMParser() as unknown as globalThis.DOMParser;
/** The browser measures parts; these fixtures only have plain rectangles and circles. */
function boxes(source: string): Boxes {
  const all = [...source.matchAll(/<(rect|circle) ([^>]*)>/gu)].map(([, tag, attributes]) => { const value = (name: string) => Number(new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'u').exec(attributes!)?.[1] ?? 0); const id = /id="([^"]*)"/u.exec(attributes!)![1]!; return [id, tag === 'rect' ? { x: value('x'), y: value('y'), width: value('width'), height: value('height') } : { x: value('cx') - value('r'), y: value('cy') - value('r'), width: 2 * value('r'), height: 2 * value('r') }] as const; });
  return Object.fromEntries(all);
}
const [observed, goal] = [boxes(svg('observation')), boxes(svg('goal'))]; const bounds = { x: 0, y: 0, width: 480, height: 300 };
const request = (document: StoryDocument): ProposalRequest => ({ basis: basisOf(document), lines: readDrawing(svg('instruction'), parser).lines, round: readDrawing(svg('observation'), parser).round, observed, goal });
async function example() {
  let document = newStory('WI-07');
  for (const role of ['instruction', 'observation', 'goal'] as const) document = await withDrawing(document, role, role, svg(role), new Date('2026-12-23T10:00:00Z'), 'obs-1');
  return mergeProposal(document, proposeByRules(request(document)))!;
}
const withHeight = (document: StoryDocument) => ({ ...document, parts: document.parts.map((part) => part.id === 'C-303' ? { ...part, height: { value: 15, source: 'person' as const } } : part) });
const plan = (document: StoryDocument, seen = observed) => planStory(document, seen, goal, bounds);
const problems = (document: StoryDocument, seen = observed) => Object.fromEntries(plan(document, seen).cards.map(({ card, problems: found }) => [card.id, found]));
const until = async (done: () => boolean) => { for (let index = 0; index < 2000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };
const book = () => new RunBook(createTabletopFake<StoryInput>(0));
const start = async (runs: ReturnType<typeof book>, document: StoryDocument, id: string, trouble?: StoryInput['trouble']) => { await runs.start(storyInput(document, plan(document), id, trouble), storyVersions(document), id); await until(() => ['passed', 'failed', 'error', 'cancelled'].includes(runs.get(id)!.status)); return runs.get(id) as StoryRun; };

test('the drawings and the instruction become four cards with their evidence, and unknowns stay unknown', async () => {
  const document = await example();
  assert.deepEqual(document.cards.map(({ id, evidence, done, after }) => [id, evidence?.elementId, done.kind, after]), [['place-A-101', 'step-1', 'position', []], ['place-B-202', 'step-2', 'position', ['place-A-101']], ['place-C-303', 'step-3', 'look', ['place-B-202']], ['fasten-A-101', 'step-4', 'position', ['place-C-303']]]);
  assert.deepEqual(document.parts.map(({ id, shape, height, mass }) => [id, shape, height.value, height.source, mass.value, mass.source]), [['A-101', 'box', 30, 'document', null, 'estimate'], ['B-202', 'cylinder', 40, 'document', 0.12, 'document'], ['C-303', 'box', null, 'unknown', null, 'estimate']]);
  assert.deepEqual([document.trayId, document.trayWall], ['tray', { value: 8, source: 'document' }]);
  const dry = plan(document);
  assert.deepEqual(problems(document), { 'place-A-101': [], 'place-B-202': [], 'place-C-303': ['no-height'], 'fasten-A-101': ['unsupported'] });
  assert.deepEqual([dry.omitted, dry.scene!.operations.map(({ objectId, place }) => [objectId, place.x, place.y])], [['C-303'], [['A-101', 325, -105], ['B-202', 405, -105]]]);
});

test('a part used twice, a missing part, a circular order and a missing completion condition are named', async () => {
  const document = withHeight(await example()); const has = (next: StoryDocument, id: string, problem: CardProblem, seen = observed) => assert.ok(problems(next, seen)[id]!.includes(problem), `${id}: ${problem}`);
  assert.deepEqual(problems(document)['place-C-303'], []);
  const twice = editCard(document, 'place-B-202', { partId: 'A-101' }); has(twice, 'place-A-101', 'duplicate'); has(twice, 'place-B-202', 'duplicate');
  const { 'B-202': _gone, ...without } = observed; has(document, 'place-B-202', 'not-found', without); has(document, 'place-C-303', 'waits', without);
  const circle = editCard(document, 'place-A-101', { after: ['place-C-303'] }); for (const id of ['place-A-101', 'place-B-202', 'place-C-303']) has(circle, id, 'cycle');
  assert.ok(!problems(circle)['fasten-A-101']!.includes('cycle'), 'only the cards in the circle');
  has(editCard(document, 'place-A-101', { done: { kind: 'none' } }), 'place-A-101', 'no-done');
  has(editCard(document, 'place-A-101', { after: ['ghost'] }), 'place-A-101', 'after-missing');
  has(editCard(document, 'place-B-202', { target: { kind: 'fixed', x: 325, y: 105, yaw: 0 } }), 'place-B-202', 'target-blocked');
  assert.equal(plan(circle).scene, null, 'nothing is left to run');
});

test('new candidates keep what a person changed and the evidence, and stale ones are not used', async () => {
  let document = await example();
  document = editCard(document, 'place-A-101', { done: { kind: 'position', tolerance: 1 } });
  document = editCard(document, 'place-B-202', { evidence: { source: document.sources.instruction, elementId: 'part-b', quote: 'chosen by hand' } });
  document = { ...withHeight(document), cards: [...document.cards.filter(({ id }) => id !== 'fasten-A-101'), { ...document.cards[0]!, id: 'mine', origin: 'person', edited: [] }], dismissed: ['fasten-A-101'] };
  const again = proposeByRules(request(document));
  const bare = { ...again, cards: again.cards.map((card) => ({ ...card, evidence: null, done: { kind: 'position' as const, tolerance: 9 } })), parts: again.parts.map((part) => ({ ...part, height: { value: null, source: 'unknown' as const } })) };
  const merged = mergeProposal(document, bare)!; const card = (id: string) => merged.cards.find((item) => item.id === id);
  assert.deepEqual(card('place-A-101')!.done, { kind: 'position', tolerance: 1 });
  assert.equal(card('place-A-101')!.evidence!.elementId, 'step-1', 'evidence survives a candidate without any');
  assert.equal(card('place-B-202')!.evidence!.quote, 'chosen by hand'); assert.deepEqual(card('place-B-202')!.done, { kind: 'position', tolerance: 9 });
  assert.ok(card('mine')); assert.equal(card('fasten-A-101'), undefined, 'a removed card does not come back');
  assert.deepEqual(merged.parts.map(({ height }) => height.value), [30, 40, 15]);
  // The candidates were asked for, then the observation or the scale changed.
  const late = ruleProvider(5).propose(request(document));
  const observedAgain = await withDrawing(document, 'observation', 'again', svg('observation'), new Date(), 'obs-2');
  assert.equal(mergeProposal(observedAgain, await late), null); assert.equal(mergeProposal({ ...document, calibration: 2 }, await late), null);
});

test('done, not possible and run-but-unconfirmed are three different results', async () => {
  const runs = book(); const document = withHeight(await example());
  const run = await start(runs, document, 'first');
  assert.deepEqual(cardResults(run).map(({ card, status, placement }) => [card.id, status, placement?.actual?.id ?? null, placement?.distance ?? null]), [['place-A-101', 'done', 'A-101', 0], ['place-B-202', 'done', 'B-202', 0], ['place-C-303', 'unconfirmed', 'C-303', 0], ['fasten-A-101', 'blocked', null, null]]);
  const crashed = await start(runs, document, 'crash', 'crash');
  assert.deepEqual(cardResults(crashed).map(({ status }) => status), ['unknown', 'unknown', 'unknown', 'blocked'], 'a broken run confirms nothing');
  const gaps = await start(runs, document, 'gaps', 'gaps');
  assert.equal(cardResults(gaps)[0]!.status, 'unconfirmed', 'a log with gaps confirms nothing');
  assert.ok(cardResults(await start(runs, document, 'repeats', 'repeats')).slice(0, 2).every(({ status }) => status === 'done'));
});

test('a run answers only for the plan, observation and scale it was made from, and each run has its own operations', async () => {
  const runs = book(); const document = withHeight(await example());
  const first = await start(runs, document, 'one'); const second = await start(runs, document, 'two');
  const ids = [first, second].flatMap((run) => run.manifest.input.scene.operations.map(({ operationId }) => operationId));
  assert.equal(new Set(ids).size, 6); assert.ok(ids[0]!.startsWith('one:'));
  await runs.start(storyInput(document, plan(document), 'one'), storyVersions(document), 'one');
  assert.equal(runs.records.length, 2, 'the same id is the same run');
  assert.equal(runApplies(first, document), true);
  const edited = revise(document, editCard(document, 'place-A-101', { start: 'Tray is empty' }), runs.records as StoryRun[]);
  assert.deepEqual([edited.plan, runApplies(first, edited), first.manifest.input.cards[0]!.start], [2, false, '']);
  assert.equal(revise(edited, editCard(edited, 'place-A-101', { start: 'x' }), runs.records as StoryRun[]).plan, 2, 'one revision per run, not per key press');
  assert.equal(runApplies(first, await withDrawing(document, 'observation', 'again', svg('observation'), new Date(), 'obs-2')), false);
  assert.equal(runApplies(first, { ...document, calibration: 2 }), false);
});

test('a saved storyboard comes back with its evidence, edits and runs, and a changed drawing is refused', async () => {
  const runs = book(); const document = editCard(withHeight(await example()), 'place-A-101', { open: 'Which side is up?' });
  const run = await start(runs, document, 'kept');
  const text = writeRunFile(storyKind, document, runs.records); const parse = { document: parseStoryDocument, input: parseStoryInput, sample: parseTabletopSample };
  const file = await readRunFile(text, storyKind, parse);
  assert.deepEqual([file.document, file.runs], [document, runs.records]);
  assert.deepEqual(cardResults(file.runs[0] as RunRecord<StoryInput, never>), cardResults(run));
  await checkDrawings(file.document.drawings, Object.values(file.document.sources));
  const key = document.sources.goal; const changed = { ...document.drawings, [key]: { name: 'goal', svg: `${document.drawings[key]!.svg} ` } };
  await assert.rejects(checkDrawings(changed, []), /changed after it was saved/); await assert.rejects(checkDrawings({}, [key]), /missing/);
  assert.throws(() => parseStoryDocument({ ...document, extra: 1 }), /Unknown field/);
});
