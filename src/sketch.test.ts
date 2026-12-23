import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { digest } from './runs/runs';
import { createSketchExecutor, executionState, fakePolicy, runFigures, type ExecutorEvent, type SketchRun } from './sketch/executor';
import { runKey, SketchHost, Submitter, type PlanRequest, type RunRequest } from './sketch/host';
import { createFakePlanner, fakeCapabilities, readRecording } from './sketch/scenes';
import { currentOf, inspectionTarget, mismatches, parsePatchRequest, parseTarget, planInput, policyActions, poseOf, referenceOf, replay, resolve, revisionChanges, toImage, toScreen, viewMatrix, type Capabilities, type Fault, type Observation, type PatchOp, type PatchRequest, type Purpose, type SketchSession } from './sketch/sketch';
import { contentHash, readSketchFile, writeSketchFile, writeSketchSvg } from './sketch/sketchFile';

const recording = async (name: string) => JSON.parse(await readFile(new URL(`../public/demos/sketch-${name}.json`, import.meta.url), 'utf8')) as unknown;
const scene = async (name: 'cup' | 'inspection', id = name as string) => (await readRecording(await recording(name), 'en', id)).session;
const cartesian = fakeCapabilities('cartesian-intent', 'arm', { propose: true });
const native = fakeCapabilities('policy-native-action', 'arm');
const until = async (done: () => boolean) => { for (let index = 0; index < 3000; index += 1) { if (done()) return; await new Promise((resolve_) => setTimeout(resolve_, 1)); } throw new Error('Timed out.'); };
const seen = (session: SketchSession, id = 'obs-0042') => session.observations.find((item) => item.id === id)!;
const goalAt = (x: number, y: number): PatchOp => ({ op: 'update', primitive: { id: 'goal-point', kind: 'point', role: 'goal', xy: [x, y] } });
let counter = 0;
const patchFor = (session: SketchSession, patch: PatchOp[], change: Partial<PatchRequest> = {}): PatchRequest => {
  const sketch = session.sketches[0]!; const now = currentOf(sketch); counter += 1;
  return { schemaVersion: '0.1', type: 'sketch.patch.request', eventId: `e${counter}`, requestId: `r${counter}`, sessionId: session.id, taskId: session.taskId, stepId: session.stepId, sketchId: sketch.sketchId, referenceObservationId: now.reference.id, basePlanRevision: sketch.current, observation: now.reference, displayAssetRevision: 1, viewportRevision: 0, patch, provenance: { kind: 'human-edit' }, ...change };
};
const setup = (fault: Fault = 'none', silenceMs = 3000, planMs = 2) => { const executor = createSketchExecutor({ stepMs: 1, policy: fakePolicy }); const host = new SketchHost({ runner: executor, planner: createFakePlanner((names, values = {}) => names.en.replace(/\{(\w+)\}/gu, (_, key: string) => values[key]!), planMs), silenceMs }); const capabilities: Capabilities = { ...cartesian, fault }; return { executor, host, capabilities }; };
const runRequest = async (host: SketchHost, id: string, purpose: Purpose = 'execute'): Promise<RunRequest> => { const { session, sketchId, capabilities, observation, runs } = host.workspace(id)!; const sketch = session.sketches.find((item) => item.sketchId === sketchId)!; const inputDigest = await digest(planInput(session, sketch, capabilities, observation, purpose)); return { type: 'run.request', requestId: 'q', sessionId: id, sketchId, planRevision: sketch.current, purpose, inputDigest, idempotencyKey: runKey(inputDigest, runs) }; };
const stateOf = (host: SketchHost, id: string, runId: string) => { const { runs, session } = host.workspace(id)!; const run = runs.find((item) => item.manifest.runId === runId)!; return executionState(run, session.events.some((event) => event.type === 'run.cancel-requested' && event.runId === runId)); };
const states = (host: SketchHost, id: string) => host.workspace(id)!.session.events.flatMap((event) => event.type === 'run.state' ? [event.state] : []);
const cancel = (host: SketchHost, id: string, runId: string) => host.onCancelRequest({ type: 'run.cancel.request', requestId: 'c', sessionId: id, runId });
const propose = (session: SketchSession): PlanRequest => ({ type: 'plan.request', kind: 'propose', requestId: 'ask', sessionId: session.id, sketchId: 'sketch-a', basePlanRevision: session.sketches[0]!.current, observation: currentOf(session.sketches[0]!).reference });

test('the envelope from the issue is read as it is, and unreadable ones are refused', () => {
  const example = { schemaVersion: '0.1', type: 'sketch.patch.request', eventId: 'event-017', requestId: 'request-009', sessionId: 'robot-demo-a', taskId: 'place-cup', stepId: 'step-02', sketchId: 'sketch-02', referenceObservationId: 'obs-0042', basePlanRevision: 3,
    observation: { id: 'obs-0042', contentHash: 'sha256:06ada57c26aa5cf429e9f2c0a99e3e4a42daecd45fc4c955d7c1399ab4227ae8', cameraId: 'base-camera', capturedAt: '2026-12-12T01:02:03.000Z', calibrationRevision: 3 }, displayAssetRevision: 8, viewportRevision: 1,
    patch: [{ op: 'add', primitive: { id: 'target-box', kind: 'box', xyxy: [120, 180, 220, 290] } }, { op: 'add', primitive: { id: 'goal-point', kind: 'point', xy: [430, 260] } }, { op: 'add-relation', relation: { id: 'move-01', kind: 'move-to', from: 'target-box', to: 'goal-point' } }], provenance: { kind: 'human-edit' } };
  assert.deepEqual(parsePatchRequest(example), example);
  for (const bad of [{ schemaVersion: '9' }, { patch: [{ op: 'explode' }] }, { patch: [{ op: 'add', primitive: { id: 'b', kind: 'box', xyxy: [5, 5, 1, 9] } }] }, { observation: { ...example.observation, contentHash: 'none' } }]) assert.throws(() => parsePatchRequest({ ...example, ...bad }), /unreadable/);
  assert.deepEqual(parsePatchRequest({ ...example, patch: [{ op: 'add', primitive: { id: 's', kind: 'spline', points: [] } }] }).patch, [{ op: 'add', primitive: { id: 's', kind: 'unknown', name: 'spline' } }], 'a shape from a newer version keeps its name');
});

test('a patch is applied only to the session, plan, image and version it was made for; others are kept as old proposals', async () => {
  const { host } = setup(); const session = await scene('cup'); host.open(session, cartesian); const plan = () => host.workspace('cup')!.session;
  const reference = currentOf(session.sketches[0]!).reference; const good = patchFor(session, [goalAt(440, 400)]);
  const wrong: Array<[string, Partial<PatchRequest>]> = [['sketch', { sketchId: 'other' }], ['revision', { basePlanRevision: 9 }], ['image', { referenceObservationId: 'obs-0041' }], ['image', { observation: { ...reference, contentHash: `sha256:${'0'.repeat(64)}` } }], ['image', { observation: { ...reference, calibrationRevision: 9 } }], ['task', { taskId: 'other' }], ['session', { sessionId: 'other' }]];
  for (const [reason, change] of wrong) assert.deepEqual(mismatches(session, { ...good, ...change }), [reason]);
  host.onPatchRequest(good); host.onPatchRequest(good);
  assert.equal(plan().sketches[0]!.current, 2, 'the same event twice is one edit');
  host.onPatchRequest(patchFor(session, [goalAt(1, 1)]));
  assert.deepEqual([plan().sketches[0]!.current, plan().proposals.length, mismatches(plan(), plan().proposals[0]!.request)], [2, 1, ['revision']]);
  host.onPatchRequest(patchFor(session, [goalAt(2, 2)], { sessionId: 'closed-session' }));
  assert.equal(plan().events.length, 3, 'another session’s patch leaves no trace here');
});

test('undo and redo return to the same version, a new edit gets a new number, and the log replays every version', async () => {
  const { host } = setup(); host.open(await scene('cup'), cartesian); const plan = () => host.workspace('cup')!.session; const history = (move: 'undo' | 'redo') => host.onPatchRequest({ type: 'sketch.history.request', requestId: 'h', sessionId: 'cup', sketchId: 'sketch-a', move });
  host.onPatchRequest(patchFor(plan(), [goalAt(440, 400)])); host.onPatchRequest(patchFor(plan(), [{ op: 'remove', id: 'target-box' }]));
  assert.deepEqual([currentOf(plan().sketches[0]!).relations.length, plan().sketches[0]!.current], [0, 3], 'the arrow goes with its box');
  history('undo'); history('undo'); history('undo');
  assert.deepEqual([plan().sketches[0]!.current, plan().sketches[0]!.redo], [1, [3, 2]]);
  history('redo'); assert.equal(plan().sketches[0]!.current, 2);
  host.onPatchRequest(patchFor(plan(), [goalAt(400, 300)]));
  const sketch = plan().sketches[0]!;
  assert.deepEqual([sketch.current, currentOf(sketch).parent, sketch.redo], [4, 2, []]);
  assert.deepEqual(revisionChanges(sketch.revisions[0]!, sketch.revisions[1]!), [{ id: 'goal-point', change: 'changed' }]);
  assert.deepEqual(replay(plan()).sketches, plan().sketches);
  assert.deepEqual(plan().events.map((_, index) => replay(plan(), index + 1).sketches[0]!.current), [1, 2, 3, 2, 1, 1, 2, 4]);
});

test('proposals stay beside the plan, never overwrite a person’s edit, and can become plan B on the same image', async () => {
  const { host } = setup(); host.open(await scene('cup'), cartesian); const plan = () => host.workspace('cup')!.session; const before = plan().sketches;
  host.onPlanRequest(propose(plan())); await until(() => plan().events.some((event) => event.type === 'plan.ended'));
  assert.equal(plan().sketches, before, 'an answer alone changes no plan');
  const [grasp, mat] = plan().proposals.map((item) => item.request);
  assert.deepEqual([mismatches(plan(), grasp!), mismatches(plan(), mat!)], [[], ['human-edit']]);
  host.onPatchRequest(mat!); assert.equal(plan().sketches[0]!.current, 1);
  host.onPatchRequest(grasp!);
  assert.deepEqual(currentOf(plan().sketches[0]!).primitives.map(({ by }) => by), ['human-edit', 'human-edit', 'model']);
  assert.deepEqual(mismatches(plan(), mat!), ['revision'], 'it was made for the version before');
  host.onPlanRequest({ type: 'plan.request', kind: 'branch', requestId: 'b', sessionId: 'cup', sketchId: 'sketch-a', basePlanRevision: 2, proposalId: mat!.requestId });
  const [a, b] = plan().sketches; assert.deepEqual([b!.name, b!.current, host.workspace('cup')!.sketchId === b!.sketchId], ['B', 1, true]);
  assert.deepEqual(currentOf(a!).reference, currentOf(b!).reference);
  for (const sketchId of [a!.sketchId, b!.sketchId]) { host.onPlanRequest({ type: 'plan.request', kind: 'select', requestId: 's', sessionId: 'cup', sketchId, basePlanRevision: 1 }); await host.onSimulationRequest(await runRequest(host, 'cup', 'simulate')); }
  await until(() => host.workspace('cup')!.runs.every((run) => ['passed', 'failed'].includes(run.status)));
  const [one, two] = host.workspace('cup')!.runs as readonly SketchRun[];
  assert.deepEqual([one!.status, runFigures(one!).violations, two!.status, runFigures(two!).violations, runFigures(two!).unit], ['failed', ['Plant'], 'passed', [], 'm']);
});

test('an answer, a stream or a result for session A never shows up in session B, and A’s run goes on', async () => {
  const { host, executor } = setup('none', 3000, 500); const [a, b] = [await scene('cup', 'A'), await scene('cup', 'B')];
  host.open(a, cartesian); host.onPlanRequest(propose(a));
  const request = await runRequest(host, 'A'); await host.onExecuteRequest(request); await until(() => stateOf(host, 'A', request.idempotencyKey) === 'running');
  host.open(b, cartesian); const seenBefore = host.workspace('A')!.runs[0]!.samples.length;
  const late = patchFor(a, [{ op: 'add', primitive: { id: 'late', kind: 'point', xy: [1, 1] } }], { provenance: { kind: 'model' } }); host.receiveProposal(late, null);
  await until(() => executor.logOf(request.idempotencyKey).some((event) => event.type === 'finished'));
  assert.deepEqual([host.snapshot()!.session.id, host.snapshot()!.runs.length, host.snapshot()!.session.proposals.length, host.snapshot()!.session.events.length], ['B', 0, 0, 1]);
  assert.equal(host.workspace('A')!.runs[0]!.samples.length, seenBefore, 'nobody listens to A while B is open');
  assert.deepEqual(host.workspace('A')!.session.events.filter((event) => event.type === 'plan.ended').map((event) => event.outcome), ['aborted']);
  host.switchTo('A');
  assert.deepEqual([stateOf(host, 'A', request.idempotencyKey), executor.started.length], ['failed', 1], 'opened again, it asks about the same run');
});

test('a result belongs to a plan only while image, calibration, layout and plan are the ones it ran with', async () => {
  const session = await scene('cup'); const sketch = session.sketches[0]!; const latest = seen(session); const of = (value: SketchSession, image: Observation | null = latest, capabilities = cartesian) => digest(planInput(value, value.sketches[0]!, capabilities, image, 'execute')); const before = await of(session);
  assert.equal(await of(structuredClone(session)), before);
  const swapped = { ...latest, contentHash: `sha256:${'1'.repeat(64)}` }; const replaced = { ...session, observations: [...session.observations, swapped] };
  assert.notEqual(await of(replaced), before, 'same camera and id, other picture');
  assert.ok(resolve(replaced, sketch, cartesian, latest).some(({ code }) => code === 'image-changed'));
  const calibrated = { ...latest, calibrationRevision: 4 }; assert.notEqual(await of(session, calibrated), before);
  assert.ok(resolve(session, sketch, cartesian, calibrated).some(({ code }) => code === 'calibration-changed'));
  const { host } = setup(); host.open(session, cartesian); host.onPatchRequest(patchFor(session, [goalAt(431, 260)])); assert.notEqual(await of(host.workspace('cup')!.session), before);
  host.onPatchRequest({ type: 'sketch.history.request', requestId: 'h', sessionId: 'cup', sketchId: 'sketch-a', move: 'undo' }); assert.equal(await of(host.workspace('cup')!.session), before, 'undone: the same plan again');
  host.receiveObservation('cup', { ...latest, id: 'obs-new', contentHash: `sha256:${'2'.repeat(64)}`, capturedAt: '2026-12-12T01:02:04.000Z' });
  assert.deepEqual([await of(host.workspace('cup')!.session, host.workspace('cup')!.observation), resolve(host.workspace('cup')!.session, sketch, cartesian, host.workspace('cup')!.observation)], [before, []], 'a new frame alone makes nothing old');
  host.layOut('cup', [40, 40, 640, 480]); const laid = host.workspace('cup')!.session;
  assert.notEqual(await of(laid), before); assert.deepEqual(resolve(laid, laid.sketches[0]!, cartesian, latest), [{ code: 'display-changed' }]);
  host.onPatchRequest(patchFor(laid, [{ op: 'confirm-display', displayAssetRevision: 2 }])); assert.deepEqual(resolve(host.workspace('cup')!.session, host.workspace('cup')!.session.sketches[0]!, cartesian, latest), []);
  assert.deepEqual(resolve(session, sketch, cartesian, seen(session, 'obs-0045')).map(({ code }) => code), ['calibration-changed', 'image-old'], 'the recording’s own clock');
});

test('image pixels survive zoom, crop, letterbox, mirror and rotation together', () => {
  for (const crop of [[0, 0, 640, 480], [64, 96, 640, 480]] as const) for (const [width, height] of [[900, 500], [343, 247], [1372.5, 987.25]] as const) for (const mirror of [false, true]) for (const turns of [0, 1, 2, 3]) {
    const matrix = viewMatrix([...crop], { width, height, mirror, turns });
    for (const point of [[120, 180], [430.5, 260.2], [640, 480]] as const) { const back = toImage(matrix, toScreen(matrix, [...point])); assert.ok(Math.hypot(back[0] - point[0], back[1] - point[1]) < 1e-9); }
    const corners = [[crop[0], crop[1]], [crop[2], crop[3]]].map((point) => toScreen(matrix, point as [number, number]));
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    assert.ok(Math.abs(Math.min(...xs) + Math.max(...xs) - width) < 1e-9 && Math.abs(Math.min(...ys) + Math.max(...ys) - height) < 1e-9, 'even margins');
    assert.ok(Math.min(...xs) > -1e-9 && Math.min(...ys) > -1e-9);
  }
  const plain = viewMatrix([0, 0, 640, 480], { width: 1280, height: 1000, mirror: false, turns: 0 }); assert.deepEqual(toScreen(plain, [0, 0]), [0, 20]);
  assert.deepEqual(toScreen(viewMatrix([0, 0, 640, 480], { width: 640, height: 480, mirror: true, turns: 0 }), [10, 20]), [630, 20]);
  assert.deepEqual(toScreen(viewMatrix([0, 0, 640, 480], { width: 480, height: 640, mirror: false, turns: 1 }), [10, 20]), [460, 10], 'clockwise');
});

test('each way of running names what it lacks, and the plan does not get past it', async () => {
  const session = await scene('cup'); const sketch = session.sketches[0]!; const codes = (value: SketchSession, capabilities: Capabilities) => resolve(value, value.sketches[0]!, capabilities, null).map(({ code }) => code);
  assert.deepEqual([codes(session, cartesian), codes(session, native)], [[], []]);
  const bare = { ...session, observations: session.observations.map(({ depth: _d, intrinsics: _i, extrinsic: _e, frame: _f, ...item }) => item) };
  assert.deepEqual(codes(bare, cartesian), ['depth', 'intrinsics', 'extrinsic', 'frame']); assert.deepEqual(codes(bare, native), [], 'the policy needs none of these');
  const { state: _state, ...stateless } = seen(session); assert.deepEqual(codes({ ...session, observations: [stateless] }, native), ['state']); assert.deepEqual(codes({ ...session, observations: [stateless] }, cartesian), []);
  const hole = structuredClone(session); seen(hole).depth!.metres.fill(0); assert.deepEqual([codes(hole, cartesian), poseOf(seen(hole), [10, 10])], [['depth'], null], 'an unmeasured depth is not guessed');
  const mismatch = fakeCapabilities('policy-native-action', 'arm', { actionMismatch: true }); assert.deepEqual(resolve(session, sketch, mismatch, null), [{ code: 'action-shape', detail: '16×7 ≠ 10×7' }]);
  assert.deepEqual(codes(session, { ...native, accepts: { ...native.accepts!, units: 'mm', robot: 'x' } }), ['profile-mismatch']);
  const { host, executor } = setup(); host.open(session, cartesian); host.onPatchRequest(patchFor(session, [parsePatchRequest({ ...patchFor(session, []), patch: [{ op: 'add', primitive: { id: 's', kind: 'spline' } }] }).patch[0]!]));
  assert.deepEqual(resolve(host.workspace('cup')!.session, host.workspace('cup')!.session.sketches[0]!, cartesian, null), [{ code: 'unknown-primitive', detail: 'spline' }]);
  await host.onExecuteRequest(await runRequest(host, 'cup')); host.open(await scene('cup', 'm'), mismatch); await host.onExecuteRequest(await runRequest(host, 'm'));
  assert.deepEqual([host.workspace('cup')!.error?.code, host.workspace('m')!.error?.code, executor.started.length], ['not-ready', 'not-ready', 0]);
  assert.ok(executor.check!(planInput(session, sketch, mismatch, null, 'execute')).length, 'the executor checks for itself too');
});

test('the zero action of a reasoning policy is never sent and changes no state', async () => {
  const zero = Array.from({ length: 10 }, () => Array(7).fill(0) as number[]);
  assert.deepEqual(policyActions({ isAction: false, action: zero }, [10, 7]), []); assert.equal(policyActions({ isAction: true, action: zero }, [10, 7]).length, 10); assert.throws(() => policyActions({ isAction: true, action: zero }, [16, 7]), /action-shape/);
  const { host, executor } = setup(); const session = await scene('cup'); host.open(session, native); host.onPatchRequest(patchFor(session, [goalAt(440, 400)]));
  const request = await runRequest(host, 'cup'); await host.onExecuteRequest(request); await until(() => stateOf(host, 'cup', request.idempotencyKey) === 'completed');
  const data = executor.logOf(request.idempotencyKey).flatMap((event) => event.type === 'sample' ? [event.data] : []); const kinds = data.map((item) => item.type === 'mode' ? item.mode : item.type);
  assert.deepEqual(kinds.slice(0, 4), ['ack', 'reasoning', 'action', 'chunk'], 'nothing moves between reasoning and the first real action'); assert.equal(data.filter((item) => item.type === 'action').length, 20);
  assert.deepEqual(states(host, 'cup'), ['submitted', 'running', 'completed'], 'the mode of the model is not a state of the run');
  const run = (samples: ExecutorEvent[]) => executionState({ status: 'running', reason: '', samples: samples.map((item, seq) => ({ seq, data: item })) } as unknown as SketchRun, false); assert.equal(run([{ at: 0, type: 'ack' }, { at: 1, type: 'mode', mode: 'reasoning' }]), 'running');
});

const started = async (fault: Fault, silenceMs?: number) => { const all = setup(fault, silenceMs); const session = await scene('cup'); all.host.open(session, all.capabilities); all.host.onPatchRequest(patchFor(session, [goalAt(440, 400)])); const request = await runRequest(all.host, 'cup'); await all.host.onExecuteRequest(request); return { ...all, request, id: request.idempotencyKey, state: () => stateOf(all.host, 'cup', request.idempotencyKey) }; };

test('the same request twice is one run, and its key with another body is a conflict', async () => {
  const { host, executor, capabilities } = setup(); const session = await scene('cup'); host.open(session, capabilities); host.onPatchRequest(patchFor(session, [goalAt(440, 400)]));
  const request = await runRequest(host, 'cup'); await Promise.all([host.onExecuteRequest(request), host.onExecuteRequest(request)]); await host.onExecuteRequest(request);
  assert.deepEqual([executor.started.length, host.workspace('cup')!.error, host.workspace('cup')!.session.events.filter((event) => event.type === 'run.submitted').length], [1, null, 1]);
  await host.onExecuteRequest({ ...request, inputDigest: 'other' }); assert.equal(host.workspace('cup')!.error?.code, 'key-conflict');
  const now = host.workspace('cup')!.session; const input = planInput(now, now.sketches[0]!, capabilities, null, 'execute'); const { book } = new Submitter((host as unknown as { held: Map<string, { submitter: Submitter }> }).held.get('cup')!.submitter.book); const submitter = new Submitter(book);
  assert.deepEqual([(await submitter.submit(request.idempotencyKey, book.get(request.idempotencyKey)!.manifest.input)).duplicate], [true]); await assert.rejects(submitter.submit(request.idempotencyKey, { ...input, planRevision: 99 }), /key-conflict/);
  const both = await Promise.allSettled([submitter.submit('new', input), submitter.submit('new', { ...input, planRevision: 99 })]); assert.deepEqual(both.map((item) => item.status), ['fulfilled', 'rejected'], 'also while the first is still being sent');
  await until(() => executionState(book.get(request.idempotencyKey)!, false) === 'completed'); assert.notEqual((await runRequest(host, 'cup')).idempotencyKey, request.idempotencyKey, 'after the end, running again is a new run');
});

test('stop: requested, accepted at a chunk boundary, then stopped, and never stopped before the executor says so', async () => {
  const { host, executor, id, state } = await started('none'); await until(() => state() === 'running'); await until(() => executor.logOf(id).some((event) => event.type === 'sample' && event.data.type === 'action'));
  cancel(host, 'cup', id); assert.equal(state(), 'cancel-requested'); await until(() => state() === 'stopped');
  assert.deepEqual(states(host, 'cup').slice(-4), ['running', 'cancel-requested', 'stopping', 'stopped']);
  const log = executor.logOf(id); const actions = log.filter((event) => event.type === 'sample' && event.data.type === 'action').length; assert.equal(actions % 5, 0, 'the chunk it was in was finished'); assert.ok(actions < 20);
});

test('a stop before the acknowledgement, a stop that loses to the result, and a refusal', async () => {
  const late = await started('late-ack'); assert.equal(late.state(), 'submitted'); cancel(late.host, 'cup', late.id); assert.equal(late.state(), 'cancel-requested'); await until(() => late.state() === 'stopped'); assert.ok(!late.executor.logOf(late.id).some((event) => event.type === 'sample' && event.data.type === 'action'));
  const slow = await started('late-ack'); await until(() => slow.state() === 'running');
  const race = await started('cancel-race'); await until(() => race.state() === 'running'); cancel(race.host, 'cup', race.id); await until(() => race.executor.logOf(race.id).filter((event) => event.type === 'finished').length === 2);
  await new Promise((done) => setTimeout(done, 5)); assert.equal(race.state(), 'completed', 'the late answer to the stop does not replace the result');
  const refused = await started('rejected'); await until(() => refused.state() === 'rejected');
});

test('a lost connection, silence, missing and repeated events: unknown stays unknown until the executor answers', async () => {
  const lost = await started('lost'); await until(() => lost.state() === 'outcome-unknown'); await lost.host.onExecuteRequest(lost.request); await until(() => lost.state() === 'completed'); assert.equal(lost.executor.started.length, 1, 'asking again starts nothing');
  const cut = await started('lost'); await until(() => cut.state() === 'outcome-unknown'); cancel(cut.host, 'cup', cut.id); assert.notEqual(cut.state(), 'stopped');
  const silent = await started('silent', 30); await until(() => silent.state() === 'outcome-unknown'); cancel(silent.host, 'cup', silent.id); await until(() => silent.state() === 'outcome-unknown'); assert.ok(!states(silent.host, 'cup').includes('stopped'), 'no confirmation, no “stopped”');
  const partial = await started('partial'); await until(() => partial.state() === 'completed'); const run = () => partial.host.workspace('cup')!.runs[0]!; assert.deepEqual(run().missing, [4, 5]); await partial.host.onExecuteRequest(partial.request); assert.deepEqual([run().missing, partial.executor.started.length], [[], 1]);
  const twice = await started('duplicate'); await until(() => twice.state() === 'completed'); assert.equal(twice.host.workspace('cup')!.runs[0]!.samples.length, twice.executor.logOf(twice.id).length - 1);
});

test('closing the page’s side stops listening, not the run; a saved unfinished run opens as unknown', async () => {
  const { host, executor, id } = await started('none'); await until(() => stateOf(host, 'cup', id) === 'running');
  const { session, runs } = host.workspace('cup')!; const text = writeSketchFile(session, runs); host.dispose(); const heard = host.workspace('cup')!.runs[0]!.samples.length;
  await until(() => executor.logOf(id).some((event) => event.type === 'finished')); assert.equal(host.workspace('cup')!.runs[0]!.samples.length, heard); host.resume(); assert.equal(stateOf(host, 'cup', id), 'completed');
  const elsewhere = setup(); const saved = await readSketchFile(text); elsewhere.host.open(saved.session, cartesian, saved.runs); assert.deepEqual([stateOf(elsewhere.host, 'cup', id), elsewhere.executor.started.length], ['outcome-unknown', 0]);
});

test('JSON and SVG open elsewhere with the same image, plan and results; altered ones are refused', async () => {
  const { host, id, state } = await started('none'); await until(() => state() === 'completed'); const { session, runs, capabilities, observation } = host.workspace('cup')!; const text = writeSketchFile(session, runs);
  const manifest = (JSON.parse(text) as { document: { manifest: Array<{ id: string; image: string }> } }).document.manifest; assert.deepEqual(manifest.map((item) => item.image), ['included', 'included', 'missing', 'included', 'included']);
  const saved = await readSketchFile(text); assert.deepEqual([saved.session, saved.runs], [session, runs]);
  assert.equal(await digest(planInput(saved.session, saved.session.sketches[0]!, capabilities, observation, 'execute')), saved.runs.find((run) => run.manifest.runId === id)!.manifest.inputDigest, 'the result still belongs to the plan');
  const edit = (change: (document: { observations: Observation[]; sketches: SketchSession['sketches']; events: unknown[] }) => void) => { const file = JSON.parse(text) as { document: Parameters<typeof change>[0] }; change(file.document); return JSON.stringify(file); };
  await assert.rejects(readSketchFile(edit(({ observations }) => { observations[1]!.image = observations[0]!.image; })), /image-differs: obs-0042/);
  await assert.rejects(readSketchFile(edit(({ sketches }) => { sketches[0]!.current = 1; })), /plan-differs/); await assert.rejects(readSketchFile(edit(({ events }) => { events.pop(); events.push({ type: 'nonsense' }); })), /unreadable/);
  await assert.rejects(readSketchFile('<svg/>'), /not-a-sketch/);
  const svg = writeSketchSvg(session, session.sketches[0]!, () => 'カップ <b>'); assert.match(svg, /カップ &#60;b&#62;/); assert.ok(!svg.includes('<b>'));
  const opened = (await readSketchFile(svg)).session; assert.deepEqual([opened.observations, currentOf(opened.sketches[0]!).revision, currentOf(opened.sketches[0]!).primitives], [[seen(session)], 2, currentOf(session.sketches[0]!).primitives]);
  await assert.rejects(readSketchFile(svg.replace(/(href="data:image\/svg\+xml;base64,)[^"]+/u, `$1${btoa('<svg/>')}`)), /image-differs/);
  const without = (await readSketchFile(svg.replace(/<image [^>]+>/u, ''))).session; assert.deepEqual(resolve(without, without.sketches[0]!, cartesian, null), [{ code: 'image-missing', detail: 'obs-0042' }], 'a missing picture is named');
});

test('the recordings match their hashes, one names its missing image, and the inspection scene hands over one target and no action', async () => {
  for (const name of ['cup', 'inspection'] as const) for (const item of (await scene(name)).observations) if (item.image) assert.equal(await contentHash(item.image), item.contentHash);
  assert.deepEqual((await scene('cup')).observations.filter((item) => !item.image).map((item) => item.id), ['obs-0043']);
  const { host, executor } = setup(); const session = await scene('inspection'); const capabilities = fakeCapabilities('handoff', 'arm'); host.open(session, capabilities); const send = () => host.onExportRequest({ type: 'export.request', requestId: 'x', sessionId: 'inspection', sketchId: 'sketch-a', planRevision: host.workspace('inspection')!.session.sketches[0]!.current, format: 'target' });
  send(); assert.equal(host.workspace('inspection')!.error?.code, 'not-ready');
  const valve = seen(session, 'obs-0102').regions[1]!; host.onPatchRequest(patchFor(session, [{ op: 'add', primitive: { id: 'pick', kind: 'box', role: 'inspect', xyxy: valve.xyxy } }])); send();
  const target = host.workspace('inspection')!.received!; assert.deepEqual([target.target, target.observation, target.planRevision], [{ id: 'pick', name: 'Valve', kind: 'box', xyxy: valve.xyxy }, referenceOf(seen(session, 'obs-0102')), 2]); assert.deepEqual(parseTarget(structuredClone(target)), target);
  await host.onExecuteRequest(await runRequest(host, 'inspection')); assert.deepEqual([executor.started.length, host.workspace('inspection')!.error?.code], [0, 'not-allowed']);
  assert.throws(() => inspectionTarget(session, session.sketches[0]!), /no-target/);
});
