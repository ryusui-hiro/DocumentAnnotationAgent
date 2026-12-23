import assert from 'node:assert/strict';
import test from 'node:test';
import { RunBook } from './runs/runs';
import { createBlenderRunner } from './runs/blenderRunner';
import { chooseRunner, comparePlacements, createTabletopFake, overlaps, parseTabletopInput, sceneProblems, simulateTabletop, toDrawing, toTable, type TabletopInput, type TabletopSample } from './runs/tabletop';

type Input = { scene: TabletopInput; trouble?: 'none' | 'crash' };
const object = (id: string, x: number, y = 0) => ({ id, shape: 'box' as const, width: 40, depth: 40, height: 30, mass: 0.1, friction: 0.5, x, y, yaw: 0 });
const scene = (patch: Partial<TabletopInput> = {}): TabletopInput => ({
  contract: 1, table: { x: 0, y: 0, width: 600, depth: 400 }, robot: { id: 'small', payload: 0.5, gripForce: 20, opening: 60, reach: 15, speed: 200, carryHeight: 60 },
  objects: [object('a', -200), object('b', -100)], obstacles: [], operations: [{ operationId: 'op-a', objectId: 'a', pick: { x: -200, y: 0 }, place: { x: 150, y: 0, yaw: 0 }, tolerance: 5, maxTurn: 10 }], samplesPerSecond: 10, ...patch,
});
const wall = { id: 'wall', x: 50, y: 0, width: 20, depth: 200, height: 100, yaw: 0 };
const results = (input: TabletopInput) => { const { samples, outcome } = simulateTabletop(input); return [outcome, ...comparePlacements(input, samples.map((data, seq) => ({ seq, data }))).map(({ result }) => result)]; };
const until = async (done: () => boolean) => { for (let index = 0; index < 1000; index += 1) { if (done()) return; await new Promise((resolve) => setTimeout(resolve, 3)); } throw new Error('Timed out.'); };

test('a placement is done, missed, dropped, mistaken or not run, each told apart by object id', () => {
  const [operation] = scene().operations;
  assert.deepEqual(results(scene()), ['passed', 'done']);
  assert.deepEqual(results(scene({ obstacles: [wall] })), ['failed', 'dropped']);
  assert.deepEqual(results(scene({ obstacles: [{ ...wall, height: 40 }] })), ['passed', 'done'], 'carried over a low wall');
  assert.deepEqual(results(scene({ operations: [{ ...operation!, pick: { x: -150, y: 0 } }] })), ['failed', 'missed']);
  assert.deepEqual(results(scene({ operations: [{ ...operation!, pick: { x: -98, y: 0 } }] })), ['failed', 'wrong-object']);
  assert.deepEqual(results(scene({ operations: [{ ...operation!, pick: { x: -192, y: 0 } }] })), ['failed', 'off-target'], 'an off-centre grasp stays off-centre');
  assert.deepEqual(results(scene({ obstacles: [wall], operations: [operation!, { ...operation!, operationId: 'op-b', objectId: 'b', pick: { x: -100, y: 0 }, place: { x: 220, y: 0, yaw: 0 } }] })), ['failed', 'dropped', 'not-run']);
  assert.equal(comparePlacements(scene(), [])[0]!.result, 'unknown', 'no observation is not a success');
});

test('a scene that can’t be set up says why, and is never started', async () => {
  const codes = (patch: Partial<TabletopInput>) => sceneProblems(scene(patch)).map(({ code }) => code);
  assert.deepEqual(codes({}), []);
  assert.deepEqual(codes({ objects: [object('a', -200), object('b', -180)] }), ['overlap']);
  assert.deepEqual(codes({ objects: [object('a', -200), object('b', 150)] }), ['target-blocked']);
  assert.deepEqual(codes({ objects: [{ ...object('a', -200), mass: 2, width: 80, depth: 80 }] }), ['too-heavy', 'too-wide']);
  assert.deepEqual(codes({ objects: [object('a', -290)] }), ['off-table']);
  assert.equal(overlaps({ x: 0, y: 0, width: 40, depth: 40, yaw: 0 }, { x: 40, y: 0, width: 40, depth: 40, yaw: 0 }), false, 'touching is allowed');
  assert.equal(overlaps({ x: 0, y: 0, width: 40, depth: 40, yaw: 0 }, { x: 44, y: 0, width: 40, depth: 40, yaw: 45 }), true);
  await assert.rejects(new RunBook(createTabletopFake<Input>(0)).start({ scene: scene({ objects: [object('a', -290)] }) }, {}), /off-table/);
});

test('only known fields with values in range are accepted', () => {
  assert.deepEqual(parseTabletopInput(JSON.parse(JSON.stringify(scene()))), scene());
  const [operation] = scene().operations;
  for (const [bad, message] of [
    [{ ...scene(), script: 'import os' }, /Unknown field in scene: script/], [{ ...scene(), contract: 2 }, /contract/], [scene({ samplesPerSecond: 1000 }), /sample rate/],
    [scene({ objects: [{ ...object('a', 0), mass: Number.NaN }] }), /mass/], [scene({ objects: [object('a', 0), object('a', 90)] }), /Repeated object id/],
    [scene({ operations: [operation!, operation!] }), /Repeated operation id/], [scene({ operations: [operation!, { ...operation!, operationId: 'again' }] }), /Repeated object/], [scene({ operations: [{ ...operation!, objectId: 'ghost' }] }), /operations/],
    [scene({ objects: Array.from({ length: 21 }, (_, index) => object(`o${index}`, index)) }), /objects/],
  ] as const) assert.throws(() => parseTabletopInput(bad), message);
  assert.deepEqual(toDrawing(toTable({ x: 12, y: 30 }, 0.5), 0.5), { x: 12, y: 30 });
});

/** A stand-in for the local API that can lose an answer. */
function api(loseFirstAnswer = false) {
  const runs = new Map<string, unknown[]>(); let lost = !loseFirstAnswer; const calls: string[] = []; const cancelled = new Set<string>();
  const send = async (path: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (path === '/api/simulation/runs') {
      const { runId, scene: input } = JSON.parse(String(init!.body)) as { runId: string; scene: TabletopInput };
      const known = runs.has(runId);
      if (!known) { const { samples, outcome, reason } = simulateTabletop(input); runs.set(runId, [...samples.map((data, seq) => ({ runId, seq, type: 'sample', data })), { runId, seq: samples.length, type: 'finished', outcome, reason }]); }
      if (!lost) { lost = true; throw new TypeError('network'); }
      return json({ known });
    }
    const [, runId, action] = /runs\/([^/]+)\/(\w+)/u.exec(path)!;
    if (!runs.has(runId!)) return json({ error: 'The simulator has no record of this run.' }, 404);
    if (action === 'cancel') { cancelled.add(runId!); return json({ accepted: true }); }
    return json({ events: runs.get(runId!)!.slice(Number(new URL(path, 'http://x').searchParams.get('from'))), finished: true });
  };
  return { send, calls, runs, cancelled };
}

test('a start whose answer was lost is sent again under the same id and runs once', async () => {
  const server = api(true); const book = new RunBook(createBlenderRunner<Input>('5.2.2', server.send, 0));
  await book.start({ scene: scene() }, {}, 'once');
  await until(() => book.get('once')?.status === 'passed');
  assert.equal(server.calls.filter((call) => call.startsWith('POST')).length, 2);
  assert.equal(server.runs.size, 1);
});

test('a refusal is an error, an unreachable or forgetful simulator is an unknown result', async () => {
  const refuse = new RunBook(createBlenderRunner<Input>('5.2.2', async () => new Response(JSON.stringify({ error: '4 simulations are already running.' }), { status: 429 }), 0));
  await refuse.start({ scene: scene() }, {}, 'busy'); await until(() => refuse.get('busy')?.status === 'error');
  assert.match(refuse.get('busy')!.reason, /already running/);
  const gone = new RunBook(createBlenderRunner<Input>('5.2.2', async () => { throw new TypeError('network'); }, 0));
  await gone.start({ scene: scene() }, {}, 'gone'); await until(() => gone.get('gone')?.status === 'disconnected');
  const server = api(); const later = new RunBook(createBlenderRunner<Input>('5.2.2', server.send, 0));
  later.restore([{ ...gone.get('gone')!, status: 'running' }]); later.reconnect('gone');
  await until(() => /no record/.test(later.get('gone')!.reason));
  assert.deepEqual([later.get('gone')!.status, server.runs.size], ['disconnected', 0], 'reconnecting never starts a run');
  await assert.rejects(new RunBook(createBlenderRunner<Input>('', server.send)).start({ scene: scene() }, {}), /not found/);
});

test('each run stays with the runner it was started on', async () => {
  const server = api(); const runner = chooseRunner<Input, TabletopSample>([createTabletopFake<Input>(0), createBlenderRunner<Input>('5.2.2', server.send, 0)]); const book = new RunBook(runner);
  await book.start({ scene: scene() }, {}, 'fake'); runner.use('blender-bullet'); await book.start({ scene: scene() }, {}, 'real');
  await until(() => book.records.every(({ status }) => status === 'passed'));
  assert.deepEqual(book.records.map(({ manifest }) => [manifest.runner.id, manifest.runner.kind]), [['fake-tabletop', 'fake'], ['blender-bullet', 'simulation']]);
  assert.deepEqual([...server.runs.keys()], ['real']);
});
