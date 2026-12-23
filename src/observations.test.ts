import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DOMImplementation, DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { mountObservations } from './observations/embed';
import { allObservations, candidateLinks, createRobot, fileObservation, judge, linkTo, openRequest, parseObservationDocument, parseRequestInput, parseRequestSample, phaseOf, placeOf, readExample, readingOf, resultsOf, snapshotDocument, snapshotIntact, takeSnapshot, valueText, type Equipment, type Observation, type ObservationDocument, type ObservationSource, type RequestInput, type RequestSample, type RobotFault, type View } from './observations/observation';
import { readRunFile, RunBook, writeRunFile } from './runs/runs';
import { prepareSvg } from './widgets/svgDocument';

const parser = new DOMParser() as unknown as globalThis.DOMParser;
const until = async (done: () => boolean) => { for (let index = 0; index < 1000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 2)); } throw new Error('Timed out.'); };
const now = 1_800_000_000_000;
const gauge = (id: string): Equipment => ({ id, name: 'Outlet pressure', kind: 'pressure', unit: 'kPa', min: 200, max: 600, staleAfterSeconds: 60 });
const seen = (patch: Partial<Observation>): Observation => ({ id: 'o1', equipmentId: 'PI-101', requestId: null, drawing: 'd1', binding: '1', capturedAt: now - 10_000, receivedAt: now - 9_000, clock: 'synced', source: 'image', method: 'm', calibration: 'c', value: 400, unit: 'kPa', readable: true, image: null, ...patch });
const link = (equipmentId: string, elementId: string, revision = 1, confirmed = true) => ({ equipmentId, elementId, revision, confirmed, x: 0, y: 0 });
const view = (observations: Observation[], patch: Partial<View> = {}): View => ({ drawing: 'd1', equipment: [gauge('PI-101'), gauge('PI-102')], links: [link('PI-101', 'a'), link('PI-102', 'b')], observations, now, connected: null, ...patch });
const request = (requestId: string, fault: RobotFault = 'none', patch: Partial<RequestInput> = {}): RequestInput => ({ requestId, equipment: gauge('PI-101'), purpose: 'front', basis: null, fault, ...patch });
const versions = { drawing: 'd1', binding: '1' };
const svg = readFileSync(new URL('../public/demos/observation-plant.svg', import.meta.url), 'utf8');
const example = () => readExample(JSON.parse(readFileSync(new URL('../public/demos/observation-plant.json', import.meta.url), 'utf8')), svg, 'd1', now, (names) => names.en);

test('equipment with the same name is told apart by its ledger id', () => {
  const both = view([seen({}), seen({ id: 'o2', equipmentId: 'PI-102', value: 500 })]);
  assert.deepEqual(['PI-101', 'PI-102'].map((id) => readingOf(both, id).latest!.value), [400, 500]);
  const ids = ['gauge-pi-101', 'gauge-pi-1011', 'gauge-pi-102', 'PI-102-copy'];
  assert.deepEqual(candidateLinks(both.equipment, ids, []).map(({ equipmentId, elementId, confirmed }) => [equipmentId, elementId, confirmed]), [['PI-101', 'gauge-pi-101', false]], 'two possible parts are not guessed between');
  assert.deepEqual(readingOf(view([seen({})], { links: [link('PI-101', 'a', 1, false)] }), 'PI-101'), { flags: ['unconfirmed'], latest: null, previous: null });
  assert.deepEqual(linkTo(both.links, 'PI-101', 'c', 2).map(({ equipmentId, elementId, revision }) => [equipmentId, elementId, revision]), [['PI-102', 'b', 1], ['PI-101', 'c', 2]]);
});

test('missing, old, wrong-unit and unreadable values each keep their own reason and never read as 0 or normal', () => {
  const flags = (patch: Partial<Observation>) => readingOf(view([seen(patch)]), 'PI-101').flags;
  assert.deepEqual(flags({}), []);
  assert.deepEqual(flags({ value: null }), ['missing']);
  assert.deepEqual(flags({ value: 400, readable: false }), ['unreadable']);
  assert.deepEqual(flags({ unit: 'bar' }), ['unit']); assert.deepEqual(flags({ unit: '' }), ['unit'], 'no unit is not the right unit');
  assert.deepEqual([flags({ value: 100 }), flags({ value: 700 })], [['low'], ['high']]);
  assert.deepEqual(flags({ capturedAt: now - 61_000, receivedAt: now }), ['stale'], 'received just now, seen long ago');
  assert.deepEqual([flags({ clock: 'unknown' }), flags({ capturedAt: now + 60_000 })], [['clock'], ['clock']]);
  assert.deepEqual(flags({ image: { id: 'i', capturedAt: now - 500_000, data: 'data:image/png,' } }), ['image-time']);
  assert.deepEqual(readingOf(view([]), 'PI-101').flags, ['none']);
  assert.deepEqual(readingOf(view([seen({})], { connected: false }), 'PI-101').flags, ['disconnected']);
  assert.deepEqual([seen({ value: null }), seen({ readable: false }), seen({ unit: '' }), null].map(valueText), ['—', '—', '400 ?', '—']);
});

test('the newest capture wins whatever the order of arrival, and the previous one stays beside it', () => {
  const items = [seen({ id: 'c', capturedAt: now - 5_000, value: 420 }), seen({ id: 'a', capturedAt: now - 30_000, value: 300 }), seen({ id: 'b', capturedAt: now - 20_000, value: 350 }), seen({ id: 'c', value: 999 }), seen({ id: 'x', clock: 'unknown', receivedAt: now, value: 1 })];
  for (const order of [items, [...items.slice(1, 3), items[0]!, ...items.slice(3)]]) {
    const { latest, previous } = readingOf(view(order.reduce(fileObservation, [] as Observation[])), 'PI-101');
    assert.deepEqual([latest!.id, latest!.value, previous!.id], ['c', 420, 'b']);
  }
  const tie = [seen({ id: 'a', value: 400 }), seen({ id: 'b', value: 500 })];
  assert.deepEqual([readingOf(view(tie), 'PI-101').latest!.id, readingOf(view([...tie].reverse()), 'PI-101').latest!.id, readingOf(view(tie), 'PI-101').flags], ['b', 'b', ['conflict']]);
});

test('results for another drawing, another link or another request stay out of the current state', async () => {
  const late = [seen({ id: 'd', drawing: 'd0' }), seen({ id: 'l', binding: '0' }), seen({ id: 'u', equipmentId: 'PI-9' })];
  assert.deepEqual(late.map((item) => placeOf(view(late), item)), ['other-drawing', 'other-binding', 'unknown-equipment']);
  assert.deepEqual(readingOf(view(late), 'PI-101').flags, ['none']);
  const book = new RunBook(createRobot({ stepMs: 0, now: () => now }), { parallel: 4 });
  await book.start(request('wrong', 'other-equipment'), versions, 'wrong'); await book.start(request('older'), { ...versions, binding: '0' }, 'older');
  await until(() => book.records.every((run) => run.status === 'passed'));
  assert.deepEqual([phaseOf(book.get('wrong')!), phaseOf(book.get('older')!)], ['other-result', 'done']);
  const all = allObservations([seen({})], book.records);
  assert.deepEqual(all.map((item) => placeOf(view(all), item)), ['current', 'other-request', 'other-binding']);
  assert.equal(readingOf(view(all), 'PI-101').latest!.id, 'o1');
});

test('a request that never arrived, one that was accepted and one that was not carried out are told apart, and nothing is taken twice', async () => {
  const robot = createRobot({ stepMs: 0, now: () => now }); const book = new RunBook(robot, { parallel: 4 });
  for (const fault of ['not-received', 'cut', 'blocked'] as const) await book.start(request(fault, fault), versions, fault);
  await until(() => book.get('not-received')!.status === 'disconnected' && book.get('cut')!.status === 'disconnected' && book.get('blocked')!.status === 'failed');
  assert.deepEqual(['not-received', 'cut', 'blocked'].map((id) => phaseOf(book.get(id)!)), ['unconfirmed', 'waiting-lost', 'not-done']);
  assert.deepEqual(robot.started, ['cut', 'blocked']);
  assert.equal(openRequest(book.records, 'PI-101', 'front')!.manifest.runId, 'not-received', 'the same picture is not asked for again while one is open');
  assert.equal(openRequest(book.records, 'PI-101', 'closer'), undefined);
  book.reconnect('not-received');
  assert.equal(phaseOf(book.get('not-received')!), 'unconfirmed');
  book.resend('not-received'); book.resend('not-received'); book.resend('cut'); book.resend('blocked');
  await until(() => book.get('not-received')!.status === 'passed' && book.get('cut')!.status === 'passed');
  assert.deepEqual(robot.started, ['cut', 'blocked', 'not-received'], 'each request ran once, under its own id');
  assert.deepEqual(resultsOf(book.records).map((item) => item.requestId).sort(), ['cut', 'not-received']);
  assert.equal(readingOf(view(resultsOf(book.records)), 'PI-101').flags.length, 0);
});

test('the robot says what it can’t do, and the same angle repeats an unreadable picture', async () => {
  const robot = createRobot({ stepMs: 0, now: () => now, unreachable: ['PI-102'] }); const book = new RunBook(robot);
  assert.deepEqual([robot.refuses('PI-101', 'thermal'), robot.refuses('PI-102', 'front'), robot.refuses('PI-101', 'front')], ['purpose', 'place', null]);
  await assert.rejects(book.start(request('t', 'none', { purpose: 'thermal' }), versions, 't'), /can’t take/);
  await book.start(request('s', 'none', { purpose: 'same-angle', basis: { id: 'o1', readable: false } }), versions, 's');
  await until(() => book.get('s')!.status === 'passed');
  assert.deepEqual(readingOf(view(resultsOf(book.records)), 'PI-101').flags, ['unreadable']);
});

test('a snapshot keeps its values and pictures after newer data, a new link and a round trip through a file', async () => {
  const { document } = example();
  const picture = { id: 'i1', capturedAt: now - 10_000, data: 'data:image/png;base64,AA==' };
  const observations = [seen({ image: picture }), seen({ id: 'o0', capturedAt: now - 30_000, value: 390 })];
  const book = new RunBook(createRobot({ stepMs: 0, now: () => now })); await book.start(request('r'), versions, 'r'); await until(() => book.get('r')!.status === 'passed');
  const live = { ...document, drawing: 'd1', observations, now, connected: true };
  const snapshot = await takeSnapshot(live, svg, book.records, 'snap');
  const before = structuredClone(snapshot);
  const later: ObservationDocument = { ...document, links: linkTo(document.links, 'PI-101', 'elsewhere', 2), observations: [...observations, seen({ id: 'new', capturedAt: now, value: 1 })], snapshots: [snapshot] };
  assert.deepEqual(snapshot, before);
  const parse = { document: parseObservationDocument, input: parseRequestInput, sample: parseRequestSample };
  for (const text of [writeRunFile<ObservationDocument, RequestInput, RequestSample>('k', later, book.records), writeRunFile<ObservationDocument, RequestInput, RequestSample>('k', snapshotDocument('Shared', snapshot), [])]) {
    const saved = (await readRunFile(text, 'k', parse)).document.snapshots[0]!;
    assert.equal(await snapshotIntact(saved), true);
    const { latest, previous, flags } = readingOf(saved, 'PI-101');
    assert.deepEqual([latest!.value, latest!.image, previous!.value, flags, saved.requests.map(({ id, phase }) => [id, phase])], [400, picture, 390, [], [['r', 'done']]]);
    saved.observations[0]!.value = 401; assert.equal(await snapshotIntact(saved), false);
  }
  assert.throws(() => parseObservationDocument({ ...later, observations: [seen({ image: { ...picture, data: 'https://example.com/a.png' } })] }), /picture/);
});

test('the example shows every kind of doubt, and its parts exist in the drawing', async () => {
  const { document, source } = example();
  const { elements } = prepareSvg(svg, parser);
  assert.ok(document.links.every((item) => elements.has(item.elementId)));
  let observations: Observation[] = []; const stop = source({ next: (item) => { observations = fileObservation(observations, item); }, lost: () => {} });
  await until(() => observations.length === 14); stop();
  const state = { ...document, observations, now, connected: true };
  assert.deepEqual(Object.fromEntries(document.equipment.map(({ id }) => [id, readingOf(state, id).flags])), { 'PI-101': [], 'PI-102': ['unreadable'], 'TI-301': ['unit'], 'LG-201': ['stale'], 'LG-202': ['high'], 'FI-401': ['missing'], 'PI-103': ['clock'], 'TI-302': ['unconfirmed'] });
  const { latest, previous } = readingOf(state, 'PI-101');
  assert.deepEqual([latest, previous].map((item) => [item!.id, item!.image!.id, item!.capturedAt === item!.image!.capturedAt]), [['obs-101-2', 'obs-101-2-img', true], ['obs-101-1', 'obs-101-1-img', true]]);
  assert.deepEqual(judge(document.equipment[2]!, previous!), ['unit']);
});

test('two embedded drawings keep their own data and ids, notice old values, and stop when removed', () => {
  const { document } = example(); let time = now; let next = 1; const jobs = new Map<number, { at: number; run: () => void }>();
  const add = (run: () => void, ms: number) => { jobs.set(next, { at: time + ms, run }); return next++; }; const remove = (handle: unknown) => { jobs.delete(handle as number); };
  const clock = { now: () => time, requestFrame: (run: () => void) => add(run, 1), cancelFrame: remove, setTimer: add, clearTimer: remove };
  const advance = (ms: number) => { const end = time + ms; for (;;) { const due = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; jobs.delete(due[0]); time = due[1].at; due[1].run(); } time = end; };
  const mount = () => {
    let sink: Parameters<ObservationSource>[0]; let stopped = 0; const host = new DOMImplementation().createDocument(null, 'host').documentElement as unknown as Element;
    const mounted = mountObservations(host, document, (value) => { sink = value; return () => { stopped += 1; }; }, { parser, serializer: new XMLSerializer() as unknown as globalThis.XMLSerializer, clock, words: { stale: 'Old' } });
    return { host, mounted, send: (item: Observation) => sink.next(item), lose: () => sink.lost(), stopped: () => stopped, text: () => (host.textContent ?? '').replace(/\s+/gu, ' ') };
  };
  const one = mount(); const two = mount();
  one.send(seen({ value: 412 })); two.send(seen({ value: 0, unit: 'bar' })); advance(100);
  assert.match(one.text(), /PI-101 412 kPaNormal/); assert.match(two.text(), /PI-101 0 barWrong unit/); assert.match(one.text(), /PI-102 —Not observed/);
  const ids = (host: Element) => [...String(host).matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]);
  assert.ok(ids(one.host).length > 0); assert.equal(ids(one.host).some((id) => ids(two.host).includes(id)), false);
  two.send(seen({ id: 'made-up', capturedAt: now - 5_000, fake: true })); advance(100); assert.match(two.text(), /400 kPaMade-up · Normal/); two.send(seen({ id: 'bar', capturedAt: now - 1_000, receivedAt: now, unit: 'bar' }));
  one.lose(); advance(100); assert.match(one.text(), /412 kPaFeed lost/); assert.doesNotMatch(two.text(), /Feed lost/);
  one.mounted.destroy(); one.mounted.destroy();
  assert.deepEqual([one.stopped(), two.stopped(), one.host.childNodes.length], [1, 0, 0]);
  one.send(seen({ id: 'late' })); advance(3_700_000);
  assert.match(two.text(), /Wrong unit · Old/, 'time alone makes a value old'); two.mounted.destroy(); assert.equal(jobs.size, 0);
});
