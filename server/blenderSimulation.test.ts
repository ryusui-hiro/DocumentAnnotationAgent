import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { BlenderSimulation, findBlender, simulationLimits } from './blenderSimulation';
import { buildScene, exampleEvaluation, generateVariants, specOf } from '../src/evaluation/evaluation';
import { comparePlacements, simulateTabletop, type TabletopInput, type TabletopSample } from '../src/runs/tabletop';

// A temporary folder of its own: another run of these tests on this computer must not count as something left behind.
const temporary = await mkdtemp(join(tmpdir(), 'astra-test-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = temporary;
after(() => rm(temporary, { recursive: true, force: true }));
const blender = await findBlender();
const skip = blender ? false : 'Blender is not installed here, so the physics is not checked.';
const object = (id: string, x: number, y = 0) => ({ id, shape: 'box' as const, width: 40, depth: 40, height: 30, mass: 0.1, friction: 0.5, x, y, yaw: 0 });
const operation = (objectId: string, from: number, to: number, y = 0) => ({ operationId: `op-${objectId}`, objectId, pick: { x: from, y: 0 }, place: { x: to, y, yaw: 0 }, tolerance: 5, maxTurn: 10 });
const scene = (patch: Partial<TabletopInput> = {}): TabletopInput => ({
  contract: 1, table: { x: 0, y: 0, width: 600, depth: 400 }, robot: { id: 'small', payload: 0.5, gripForce: 20, opening: 60, reach: 15, speed: 200, carryHeight: 60 },
  objects: [object('a', -200), object('b', -100)], obstacles: [], operations: [operation('a', -200, 150)], samplesPerSecond: 10, ...patch,
});
const wall = { id: 'wall', x: 50, y: 0, width: 20, depth: 200, height: 100, yaw: 0 };
async function finish(simulation: BlenderSimulation, runId: string, from = 0) {
  const events = [];
  for (let next = from; ;) { const page = await simulation.events(runId, next); assert.ok(page); events.push(...page.events); next += page.events.length; if (page.finished && !page.events.length) return events; }
}
const samplesOf = (events: Awaited<ReturnType<typeof finish>>) => events.flatMap((event) => event.type === 'sample' ? [{ seq: event.seq, data: event.data }] : []);
const folders = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('astra-simulation-'));

/** A program that stands in for Blender, so limits and failures are checked where Blender is missing too. */
async function standIn(body: string, limits = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'astra-stand-in-')); const path = join(directory, 'blender.mjs');
  await writeFile(path, `#!${process.execPath}\nimport { appendFileSync, readFileSync } from 'node:fs';\nconst [source, target] = process.argv.slice(process.argv.indexOf('--') + 1);\nconst send = (value) => appendFileSync(target, (typeof value === 'string' ? value : JSON.stringify(value)) + '\\n');\n${body}\n`); await chmod(path, 0o755);
  const simulation = new BlenderSimulation(async () => ({ path, version: '0.0.1' }), { ...simulationLimits, waitMs: 50, ...limits });
  return { simulation, clean: async () => { simulation.close(); await rm(directory, { recursive: true, force: true }); } };
}
const sample: TabletopSample = simulateTabletop(scene()).samples[0]!;
const last = async (body: string, limits = {}, act?: (simulation: BlenderSimulation) => void) => { const { simulation, clean } = await standIn(body, limits); try { await simulation.start('run', '0.0.1', scene()); act?.(simulation); return { events: await finish(simulation, 'run'), simulation }; } finally { await clean(); } };
const forever = `send(${JSON.stringify(sample)}); setInterval(() => {}, 1000);`;

test('a run is started once per id, resumes from a sequence number and refuses other input under its id', async () => {
  const { simulation, clean } = await standIn(`for (const line of ${JSON.stringify(simulateTabletop(scene()).samples)}) send(line);`, { active: 1 });
  try {
    assert.deepEqual(await simulation.start('one', '0.0.1', scene()), { known: false });
    assert.deepEqual(await simulation.start('one', '0.0.1', scene()), { known: true });
    await assert.rejects(simulation.start('one', '0.0.1', scene({ samplesPerSecond: 5 })), { status: 409 });
    await assert.rejects(simulation.start('two', '0.0.1', scene()), { status: 429 });
    const events = await finish(simulation, 'one');
    assert.deepEqual([events.at(-1), events.every(({ seq }, index) => seq === index)], [{ runId: 'one', seq: events.length - 1, type: 'finished', outcome: 'passed', reason: '1 placed' }, true]);
    assert.deepEqual(await finish(simulation, 'one', 10), events.slice(10));
    assert.equal(await simulation.events('nobody', 0), null);
    await assert.rejects(simulation.start('three', '0.0.2', scene()), { status: 409 });
    await assert.rejects(simulation.start('three', '0.0.1', { ...scene(), code: 'x' }), { status: 400 });
    await assert.rejects(simulation.start('three', '0.0.1', scene({ objects: [object('a', -290)] })), { status: 422 });
  } finally { await clean(); }
});

test('a crash, unreadable output, the time limit, the output limit and a stop each end the run, and no files stay', async () => {
  const before = await folders();
  const outcome = async (...parts: Parameters<typeof last>) => { const event = (await last(...parts)).events.at(-1)!; assert.equal(event.type, 'finished'); return event.type === 'finished' ? [event.outcome, event.reason] : []; };
  assert.deepEqual(await outcome(`send(${JSON.stringify(sample)}); process.exit(3);`), ['error', 'Blender ended with code 3.']);
  assert.deepEqual(await outcome(`send('not json'); setInterval(() => {}, 1000);`), ['error', 'The simulator sent something unreadable.']);
  assert.deepEqual(await outcome(`send(${JSON.stringify({ ...sample, event: 'won' })}); setInterval(() => {}, 1000);`), ['error', 'The simulator sent something unreadable.']);
  assert.deepEqual(await outcome(`send(${JSON.stringify(sample)});`), ['error', 'The simulation ended without its final observation.']);
  assert.deepEqual(await outcome(forever, { runMs: 400 }), ['error', 'Stopped after 0.4 seconds.']);
  assert.deepEqual(await outcome(`for (let i = 0; i < 200; i += 1) send(${JSON.stringify(sample)}); setInterval(() => {}, 1000);`, { outputBytes: 5000 }), ['error', 'The simulation sent too much.']);
  assert.deepEqual(await outcome(forever, {}, (simulation) => simulation.cancel('run')), ['cancelled', undefined]);
  assert.deepEqual((await folders()).filter((name) => !before.includes(name)), []);
});

test('Blender is optional and can be turned off', async () => {
  assert.equal(await findBlender({ BLENDER_BIN: '/nowhere/blender', PATH: '' }), null);
  assert.equal(await findBlender({ ...process.env, SIMULATION_DISABLED: 'true' }), null);
  const simulation = new BlenderSimulation(async () => null);
  assert.deepEqual(await simulation.status(), { available: false, id: 'blender-bullet', version: '' });
  await assert.rejects(simulation.start('x', '1', scene()), { status: 503 }); simulation.close();
});

test('the Bullet physics decides where things end up, and repeats itself', { skip }, async (context) => {
  const simulation = new BlenderSimulation(async () => blender);
  const run = async (id: string, input: TabletopInput) => { await simulation.start(id, blender!.version, input); const samples = samplesOf(await finish(simulation, id)); return { samples, placements: comparePlacements(input, samples) }; };
  try {
    const plain = await run('plain', scene());
    assert.equal(plain.placements[0]!.result, 'done'); assert.ok(plain.placements[0]!.distance! < 2);
    assert.deepEqual((await run('plain-again', scene())).samples, plain.samples);
    const blocked = await run('blocked', scene({ obstacles: [wall] }));
    assert.equal(blocked.placements[0]!.result, 'dropped');
    assert.ok(blocked.placements[0]!.actual!.x < 50, 'the wall stopped it');
    assert.equal((await run('low', scene({ obstacles: [{ ...wall, height: 40 }] }))).placements[0]!.result, 'done');
    // Released half over a low block, only physics can say how far it tips and slides.
    const edge = await run('edge', scene({ objects: [object('a', -200)], obstacles: [{ ...wall, x: 180, width: 30, height: 20 }], operations: [{ ...operation('a', -192, 140), pick: { x: -208, y: 0 } }] }));
    assert.notEqual(edge.placements[0]!.result, 'done');
    const mistaken = await run('mistaken', scene({ operations: [{ ...operation('a', -98, 150) }] }));
    assert.deepEqual([mistaken.placements[0]!.result, mistaken.placements[0]!.graspedId], ['wrong-object', 'b']);
    const turned = await run('turned', scene({ objects: [{ ...object('a', -200), depth: 20, shape: 'box' }], operations: [{ ...operation('a', -200, 150), place: { x: 150, y: 40, yaw: 90 } }] }));
    assert.equal(turned.placements[0]!.result, 'done'); assert.ok(Math.abs(turned.placements[0]!.actual!.yaw - 90) < 2);
    const weak = await run('weak', scene({ robot: { ...scene().robot, gripForce: 0.5 } }));
    assert.equal(weak.placements[0]!.result, 'dropped', 'too little force to lift 0.98 N');
    const heavy = await run('cylinder', scene({ objects: [{ ...object('a', -200), shape: 'cylinder' }] }));
    assert.equal(heavy.placements[0]!.result, 'done');
    context.diagnostic(`Blender ${blender!.version}: placed ${plain.placements[0]!.distance} mm off; blocked at x = ${blocked.placements[0]!.actual!.x} mm; half over a block: ${JSON.stringify(edge.placements[0])}`);
  } finally { simulation.close(); }
});

test('the evaluation example keeps the contract in Blender: same ids, ordered events, one result for every variant', { skip }, async () => {
  const simulation = new BlenderSimulation(async () => blender); const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
  const boxes = { slot: box(345, 125, 50, 50), bin: box(40, 60, 60, 52), 'post-top': box(215, 30, 20, 84), 'post-bottom': box(215, 186, 20, 84), 'cup-a': box(50, 130, 40, 40), 'cup-b': box(50, 200, 40, 40) };
  const document = generateVariants(exampleEvaluation('scene', ''), new Set()); const results: Record<string, string> = {};
  try {
    for (const variant of document.variants) {
      const { scene: input, problems } = buildScene(specOf(document, variant), boxes, box(0, 0, 480, 300));
      if (!input) { results[variant.id] = problems[0]!.code; await assert.rejects(simulation.start(variant.id, blender!.version, { ...scene(), objects: [object('a', 0), object('b', 10)] }), { status: 422 }); continue; }
      await simulation.start(variant.id, blender!.version, input); const events = await finish(simulation, variant.id);
      assert.ok(events.every((event, index) => event.runId === variant.id && event.seq === index)); assert.ok(samplesOf(events).every(({ data }) => data.objects.map(({ id }) => id).join() === 'cup-a,cup-b'));
      results[variant.id] = comparePlacements(input, samplesOf(events))[0]!.result;
    }
  } finally { simulation.close(); }
  assert.deepEqual(Object.values(results), ['done', 'done', 'dropped', 'dropped', 'done', 'done', 'done', 'dropped', 'off-target', 'off-target', 'off-target', 'dropped', 'missed', 'missed', 'missed', 'missed', 'overlap', 'overlap', 'overlap', 'overlap']);
});

test('the API answers only this computer and reaches the simulator', async () => {
  const port = await new Promise<number>((resolve) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port: free } = probe.address() as { port: number }; probe.close(() => resolve(free)); }); });
  const data = await mkdtemp(join(tmpdir(), 'astra-simulation-api-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), CODEX_APP_SERVER_DISABLED: 'true', SIMULATION_DISABLED: blender ? 'false' : 'true', ANNOTATION_STUDIO_DATA_DIR: data }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/api/simulation`; const before = await folders();
  try {
    let status: Response | undefined;
    for (let attempt = 0; attempt < 200 && !status; attempt += 1) { status = await fetch(base).catch(() => undefined); if (!status) await new Promise((resolve) => setTimeout(resolve, 100)); }
    assert.deepEqual(await status!.json(), { available: Boolean(blender), id: 'blender-bullet', version: blender?.version ?? '' });
    assert.equal((await fetch(base, { headers: { Origin: 'https://elsewhere.example' } })).status, 403);
    const post = (body: unknown) => fetch(`${base}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await post({ runId: '../x', version: '1', scene: scene() })).status, 400);
    assert.equal((await post({ runId: 'x', version: blender?.version ?? '1', scene: { ...scene(), python: 'import os' } })).status, 400);
    assert.equal((await fetch(`${base}/runs/x/events`)).status, 404);
    const started = await post({ runId: 'x', version: blender?.version ?? '1', scene: scene() });
    assert.equal(started.status, blender ? 200 : 503);
    if (blender) { const page = await (await fetch(`${base}/runs/x/events?from=0`)).json() as { events: unknown[] }; assert.ok(page.events.length); assert.equal((await fetch(`${base}/runs/x/cancel`, { method: 'POST' })).status, 200); await post({ runId: 'y', version: blender.version, scene: scene() }); await (await fetch(`${base}/runs/y/events?from=0`)).json(); }
    const gone = new Promise((resolve) => child.once('exit', resolve)); child.kill('SIGTERM'); await gone;
    assert.deepEqual((await folders()).filter((name) => !before.includes(name)), [], 'ending the server in the middle of a run leaves nothing');
  } finally { child.kill('SIGKILL'); await rm(data, { recursive: true, force: true }); }
});
