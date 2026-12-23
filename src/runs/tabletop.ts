import { createFakeRunner, digest, type FakeFaults, type FakeResult, type Outcome, type Runner } from './runs';

/**
 * A pick-and-place task on a table, as plain numbers: millimetres, kilograms and degrees, x to the right, y away from
 * the viewer, z up, turns counter-clockwise. The fake here and the Blender adapter take the same input and answer with
 * the same samples. The gripper is a holding force at one point, not a model of a real robot.
 */
export type TabletopObject = { id: string; shape: 'box' | 'cylinder'; width: number; depth: number; height: number; mass: number; friction: number; x: number; y: number; yaw: number };
export type TabletopObstacle = { id: string; x: number; y: number; width: number; depth: number; height: number; yaw: number };
export type TabletopRobot = { id: string; payload: number; gripForce: number; opening: number; reach: number; speed: number; carryHeight: number };
export type TabletopOperation = {
  /** Unique per run, so a repeated message can never repeat the movement. */
  operationId: string;
  objectId: string;
  /** Where the gripper closes. It takes the nearest object within reach, which may be the wrong one. */
  pick: { x: number; y: number };
  place: { x: number; y: number; yaw: number };
  tolerance: number; maxTurn: number;
};
export type TabletopInput = { contract: 1; table: { x: number; y: number; width: number; depth: number }; robot: TabletopRobot; objects: TabletopObject[]; obstacles: TabletopObstacle[]; operations: TabletopOperation[]; samplesPerSecond: number };
export type Pose = { id: string; x: number; y: number; z: number; yaw: number; tilt: number };
export const tabletopEvents = ['pose', 'grasped', 'missed', 'dropped', 'released', 'off-target', 'end'] as const;
export type TabletopSample = { t: number; event: (typeof tabletopEvents)[number]; operationId: string; objectId: string; gripper: { x: number; y: number; z: number }; objects: Pose[] };
export type TabletopSamples = ReadonlyArray<{ seq: number; data: TabletopSample }>;

export const tabletopLimits = { objects: 20, obstacles: 60, operations: 10, samples: 5000, seconds: 120 } as const;
export const settleSeconds = 0.5;
const maxTilt = 15;

/** The one conversion between a drawing (y down, clockwise turns) and the table (y up, counter-clockwise turns). */
export const toTable = (point: { x: number; y: number }, mmPerUnit: number) => ({ x: round(point.x * mmPerUnit), y: round(-point.y * mmPerUnit) });
export const toDrawing = (point: { x: number; y: number }, mmPerUnit: number) => ({ x: point.x / mmPerUnit, y: -point.y / mmPerUnit });
export const flipTurn = (degrees: number) => degrees === 0 ? 0 : -degrees;
export const round = (value: number) => Math.round(value * 1000) / 1000 || 0;

type Footprint = { x: number; y: number; width: number; depth: number; yaw: number };
const corners = ({ x, y, width, depth, yaw }: Footprint) => { const [c, s] = [Math.cos(yaw * Math.PI / 180), Math.sin(yaw * Math.PI / 180)]; return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: x + a! * width / 2 * c - b! * depth / 2 * s, y: y + a! * width / 2 * s + b! * depth / 2 * c })); };
/** Whether two turned rectangles share more than a touching edge. */
export function overlaps(a: Footprint, b: Footprint, slack = 0.5): boolean {
  const [first, second] = [corners(a), corners(b)];
  return [a.yaw, a.yaw + 90, b.yaw, b.yaw + 90].every((angle) => {
    const [c, s] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)];
    const along = (points: Array<{ x: number; y: number }>) => points.map((point) => point.x * c + point.y * s);
    const [one, two] = [along(first), along(second)];
    return Math.min(Math.max(...one), Math.max(...two)) - Math.max(Math.min(...one), Math.min(...two)) > slack;
  });
}

export type SceneProblem = { code: 'overlap' | 'off-table' | 'target-blocked' | 'too-heavy' | 'too-wide' | 'too-long'; ids: string[] };
/** Why this scene can't be set up or its targets can't be reached at all. A scene with problems is never run. */
export function sceneProblems(input: TabletopInput): SceneProblem[] {
  const problems: SceneProblem[] = [];
  const { table, robot, objects, obstacles, operations } = input;
  const inside = (item: Footprint) => corners(item).every(({ x, y }) => Math.abs(x - table.x) <= table.width / 2 && Math.abs(y - table.y) <= table.depth / 2);
  const solids = [...objects, ...obstacles];
  objects.forEach((item, index) => {
    if (!inside(item)) problems.push({ code: 'off-table', ids: [item.id] });
    for (const other of [...objects.slice(index + 1), ...obstacles]) if (overlaps(item, other)) problems.push({ code: 'overlap', ids: [item.id, other.id] });
  });
  const placed: Array<Footprint & { id: string }> = [];
  operations.forEach((operation, index) => {
    const item = objects.find(({ id }) => id === operation.objectId)!;
    if (item.mass > robot.payload) problems.push({ code: 'too-heavy', ids: [item.id] });
    if (Math.min(item.width, item.depth) > robot.opening) problems.push({ code: 'too-wide', ids: [item.id] });
    const target = { ...item, ...operation.place };
    if (!inside(target)) problems.push({ code: 'off-table', ids: [item.id] });
    const moved = new Set(operations.slice(0, index + 1).map(({ objectId }) => objectId));
    const blocker = [...solids.filter(({ id }) => !moved.has(id)), ...placed].find((other) => overlaps(target, other));
    if (blocker) problems.push({ code: 'target-blocked', ids: [item.id, blocker.id] });
    placed.push(target);
  });
  if (duration(input) > tabletopLimits.seconds || duration(input) * input.samplesPerSecond > tabletopLimits.samples - 100) problems.push({ code: 'too-long', ids: [] });
  return problems;
}
const seconds = (distance: number, robot: TabletopRobot) => Math.max(0.2, distance / robot.speed);
const duration = ({ robot, operations }: TabletopInput) => operations.reduce((total, { pick, place }) => total + 3 * seconds(robot.carryHeight, robot) + seconds(Math.hypot(place.x - pick.x, place.y - pick.y), robot) + 1 + settleSeconds, 1);

export type PlacementResult = 'done' | 'off-target' | 'missed' | 'dropped' | 'wrong-object' | 'not-run' | 'unknown';
export type Placement = { operationId: string; objectId: string; graspedId: string; planned: { x: number; y: number; yaw: number }; actual: Pose | null; distance: number | null; turn: number | null; result: PlacementResult; at: { x: number; y: number; t: number } | null };
const turnBetween = (a: number, b: number) => Math.abs(((a - b + 180) % 360 + 360) % 360 - 180);
/** Planned against observed, by object id. Without the final observation nothing counts as done. */
export function comparePlacements(input: TabletopInput, samples: TabletopSamples): Placement[] {
  const last = samples.find(({ data }) => data.event === 'end')?.data;
  return input.operations.map(({ operationId, objectId, pick, place, tolerance, maxTurn }) => {
    const find = (event: TabletopSample['event']) => samples.find(({ data }) => data.operationId === operationId && data.event === event)?.data;
    const [grasped, missed, dropped] = [find('grasped'), find('missed'), find('dropped')];
    const actual = last?.objects.find(({ id }) => id === objectId) ?? null;
    const distance = actual && round(Math.hypot(actual.x - place.x, actual.y - place.y)); const turn = actual && round(turnBetween(actual.yaw, place.yaw));
    const position = (sample: TabletopSample, id: string) => { const pose = sample.objects.find((item) => item.id === id); return { x: pose?.x ?? pick.x, y: pose?.y ?? pick.y, t: sample.t }; };
    const [result, at]: [PlacementResult, Placement['at']] = missed ? ['missed', { ...pick, t: missed.t }]
      : grasped && grasped.objectId !== objectId ? ['wrong-object', { ...pick, t: grasped.t }]
        : dropped ? ['dropped', position(dropped, objectId)]
          : !last ? ['unknown', null] : !grasped ? [samples.some(({ data }) => ['missed', 'dropped', 'off-target'].includes(data.event)) ? 'not-run' : 'unknown', null]
            : distance! <= tolerance && turn! <= maxTurn && actual!.tilt <= maxTilt ? ['done', null] : ['off-target', { x: actual!.x, y: actual!.y, t: last.t }];
    return { operationId, objectId, graspedId: grasped?.objectId ?? '', planned: place, actual, distance, turn, result, at };
  });
}
/** Every adapter ends a run through this, so "passed" means the same thing everywhere. */
export function judge(input: TabletopInput, samples: TabletopSamples): { outcome: Outcome; reason: string } {
  const placements = comparePlacements(input, samples); const bad = placements.find(({ result }) => result !== 'done');
  if (placements.some(({ result }) => result === 'unknown')) return { outcome: 'error', reason: 'The simulation ended without its final observation.' };
  return { outcome: bad ? 'failed' : 'passed', reason: bad ? `${bad.objectId}: ${bad.result}` : `${placements.length} placed` };
}

const ease = (share: number) => share * share * (3 - 2 * share);
/** Follows the same movements without physics: things stay where they are put and a bump is a drop. */
export function simulateTabletop(input: TabletopInput): FakeResult<TabletopSample> {
  const { robot } = input; const step = 1 / 60; const every = Math.max(1, Math.round(60 / input.samplesPerSecond));
  const poses: Pose[] = input.objects.map(({ id, x, y, height, yaw }) => ({ id, x, y, z: height / 2, yaw, tilt: 0 }));
  const samples: TabletopSample[] = []; let tick = 0; let gripper = { x: input.table.x, y: input.table.y, z: robot.carryHeight };
  const say = (event: TabletopSample['event'], operationId = '', objectId = '') => { samples.push({ t: Math.round(tick * step * 1000), event, operationId, objectId, gripper: { x: round(gripper.x), y: round(gripper.y), z: round(gripper.z) }, objects: poses.map((pose) => ({ id: pose.id, x: round(pose.x), y: round(pose.y), z: round(pose.z), yaw: round(pose.yaw), tilt: 0 })) }); };
  /** Returns false when the held object bumped into something. */
  const move = (to: { x: number; y: number; z: number; yaw?: number }, operationId: string, held?: Pose) => {
    const from = { ...gripper, yaw: held?.yaw ?? 0 }; const offset = held && { x: held.x - gripper.x, y: held.y - gripper.y };
    const steps = Math.ceil(seconds(Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z), robot) / step);
    const item = held && input.objects.find(({ id }) => id === held.id)!;
    for (let index = 1; index <= steps; index += 1) {
      const share = ease(index / steps); const next = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share, z: from.z + (to.z - from.z) * share };
      if (held && item) {
        const pose = { x: next.x + offset!.x, y: next.y + offset!.y, yaw: from.yaw + ((to.yaw ?? from.yaw) - from.yaw) * share };
        const others = [...input.obstacles, ...input.objects.filter(({ id }) => id !== held.id).map((other) => ({ ...other, ...poses.find(({ id }) => id === other.id)! }))];
        if (others.some((other) => other.height > next.z + 0.5 && overlaps({ ...item, ...pose }, other))) { held.z = item.height / 2; return false; }
        Object.assign(held, pose, { z: item.height / 2 + next.z });
      }
      gripper = next; tick += 1; if (tick % every === 0) say('pose', operationId, held?.id ?? '');
    }
    return true;
  };
  say('pose');
  for (const { operationId, objectId, pick, place, tolerance, maxTurn } of input.operations) {
    move({ ...pick, z: robot.carryHeight }, operationId); move({ ...pick, z: 0 }, operationId);
    const held = poses.map((pose) => ({ pose, away: Math.hypot(pose.x - pick.x, pose.y - pick.y) })).filter(({ away }) => away <= robot.reach).sort((a, b) => a.away - b.away)[0]?.pose;
    if (!held) { say('missed', operationId); break; }
    say('grasped', operationId, held.id);
    if (!(move({ ...pick, z: robot.carryHeight }, operationId, held) && move({ x: place.x, y: place.y, z: robot.carryHeight, yaw: place.yaw }, operationId, held) && move({ x: place.x, y: place.y, z: 0 }, operationId, held))) { say('dropped', operationId, held.id); break; }
    tick += Math.round(settleSeconds / step); say('released', operationId, held.id);
    const pose = poses.find(({ id }) => id === objectId)!;
    if (Math.hypot(pose.x - place.x, pose.y - place.y) > tolerance || turnBetween(pose.yaw, place.yaw) > maxTurn) { say('off-target', operationId, held.id); break; }
  }
  tick += Math.round(settleSeconds / step); say('end');
  return { samples, ...judge(input, samples.map((data, seq) => ({ seq, data }))) };
}

export type FakeTrouble = 'none' | 'silent' | 'lost' | 'gaps' | 'repeats' | 'crash';
const troubles: Record<FakeTrouble, FakeFaults> = { none: {}, silent: { silent: true }, lost: { loseAfter: 5 }, gaps: { drop: [4, 5, 6] }, repeats: { duplicate: true }, crash: {} };
export const createTabletopFake = <Input extends { scene: TabletopInput; trouble?: FakeTrouble }>(stepMs = 4) => createFakeRunner<Input, TabletopSample>({
  id: 'fake-tabletop', version: '1', stepMs,
  simulate: ({ scene, trouble }) => { const result = simulateTabletop(scene); return trouble === 'crash' ? { samples: result.samples.slice(0, 8), outcome: 'error', reason: 'The fake runner was told to break.' } : result; },
  check: ({ scene }) => sceneProblems(scene).map(({ code, ids }) => `${code}: ${ids.join(', ')}`), faults: ({ trouble }) => troubles[trouble ?? 'none'],
});

/** Lets one screen send to the fake or to a real simulator. A run stays with the one it was started on. */
export function chooseRunner<Input, Sample>(runners: Array<Runner<Input, Sample>>): Runner<Input, Sample> & { use: (id: string) => void } {
  let current = runners[0]!; const owners = new Map<string, Runner<Input, Sample>>();
  return {
    get id() { return current.id; }, get version() { return current.version; }, get kind() { return current.kind; },
    use(id) { current = runners.find((runner) => runner.id === id) ?? current; },
    check: (input) => current.check?.(input) ?? [],
    start(manifest, listener) { const owner = runners.find(({ id }) => id === manifest.runner.id)!; owners.set(manifest.runId, owner); return owner.start(manifest, listener); },
    // After a reload only a simulator outside this page can still know the run.
    attach: (runId, fromSeq, listener) => (owners.get(runId) ?? runners.find(({ kind }) => kind !== 'fake'))?.attach(runId, fromSeq, listener) ?? null,
    cancel: (runId) => owners.get(runId)?.cancel(runId),
  };
}

const fail = (name: string): never => { throw new Error(`No valid ${name}.`); };
/** Exactly these keys: an unknown one is refused, not ignored. */
export function fields(value: unknown, name: string, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(name);
  const extra = Object.keys(value).find((key) => !keys.includes(key));
  if (extra !== undefined) throw new Error(`Unknown field in ${name}: ${extra.slice(0, 40)}`);
  return value as Record<string, unknown>;
}
export const text = (value: unknown, name: string, max = 200): string => typeof value === 'string' && value.length <= max ? value : fail(name);
export const label = (value: unknown, name: string): string => typeof value === 'string' && value.length > 0 && value.length <= 120 && !/[\u0000-\u001f]/u.test(value) ? value : fail(name);
export const between = (value: unknown, name: string, min: number, max: number): number => typeof value === 'number' && value >= min && value <= max ? value : fail(name);
export const oneOf = <T extends string>(value: unknown, name: string, options: readonly T[]): T => options.includes(value as T) ? value as T : fail(name);
export const list = <T>(value: unknown, name: string, max: number, parse: (item: unknown) => T): T[] => Array.isArray(value) && value.length <= max ? value.map(parse) : fail(name);
const far = 10_000;
const unique = (ids: string[], name: string) => { if (new Set(ids).size !== ids.length) throw new Error(`Repeated ${name}.`); };

export function parseTabletopInput(value: unknown): TabletopInput {
  const item = fields(value, 'scene', ['contract', 'table', 'robot', 'objects', 'obstacles', 'operations', 'samplesPerSecond']);
  if (item.contract !== 1) fail('contract version');
  const at = (point: Record<string, unknown>) => ({ x: between(point.x, 'position', -far, far), y: between(point.y, 'position', -far, far) });
  const size = (part: Record<string, unknown>) => ({ width: between(part.width, 'width', 1, far), depth: between(part.depth, 'depth', 1, far) });
  const yaw = (part: Record<string, unknown>) => between(part.yaw, 'turn', -360, 360);
  const table = fields(item.table, 'table', ['x', 'y', 'width', 'depth']); const robot = fields(item.robot, 'robot', ['id', 'payload', 'gripForce', 'opening', 'reach', 'speed', 'carryHeight']);
  const result: TabletopInput = {
    contract: 1, table: { ...at(table), ...size(table) },
    robot: { id: label(robot.id, 'robot'), payload: between(robot.payload, 'payload', 0.001, 100), gripForce: between(robot.gripForce, 'grip force', 0.1, 1000), opening: between(robot.opening, 'opening', 1, 1000), reach: between(robot.reach, 'reach', 0.1, 1000), speed: between(robot.speed, 'speed', 10, 2000), carryHeight: between(robot.carryHeight, 'carry height', 1, 1000) },
    objects: list(item.objects, 'objects', tabletopLimits.objects, (entry) => { const part = fields(entry, 'object', ['id', 'shape', 'width', 'depth', 'height', 'mass', 'friction', 'x', 'y', 'yaw']); return { id: label(part.id, 'object id'), shape: oneOf(part.shape, 'shape', ['box', 'cylinder']), ...size(part), height: between(part.height, 'height', 1, 1000), mass: between(part.mass, 'mass', 0.001, 100), friction: between(part.friction, 'friction', 0, 2), ...at(part), yaw: yaw(part) }; }),
    obstacles: list(item.obstacles, 'obstacles', tabletopLimits.obstacles, (entry) => { const part = fields(entry, 'obstacle', ['id', 'x', 'y', 'width', 'depth', 'height', 'yaw']); return { id: label(part.id, 'obstacle id'), ...at(part), ...size(part), height: between(part.height, 'height', 1, 1000), yaw: yaw(part) }; }),
    operations: list(item.operations, 'operations', tabletopLimits.operations, (entry) => {
      const part = fields(entry, 'operation', ['operationId', 'objectId', 'pick', 'place', 'tolerance', 'maxTurn']); const place = fields(part.place, 'target', ['x', 'y', 'yaw']);
      return { operationId: label(part.operationId, 'operation id'), objectId: label(part.objectId, 'object id'), pick: at(fields(part.pick, 'pick point', ['x', 'y'])), place: { ...at(place), yaw: yaw(place) }, tolerance: between(part.tolerance, 'tolerance', 0.1, 1000), maxTurn: between(part.maxTurn, 'turn tolerance', 0.1, 180) };
    }),
    samplesPerSecond: between(item.samplesPerSecond, 'sample rate', 1, 60),
  };
  unique([...result.objects, ...result.obstacles].map(({ id }) => id), 'object id'); unique(result.operations.map(({ operationId }) => operationId), 'operation id'); unique(result.operations.map(({ objectId }) => objectId), 'object in the operations');
  if (!result.operations.length || result.operations.some(({ objectId }) => !result.objects.some(({ id }) => id === objectId))) fail('operations');
  return result;
}
export function parseTabletopSample(value: unknown): TabletopSample {
  const item = fields(value, 'sample', ['t', 'event', 'operationId', 'objectId', 'gripper', 'objects']); const big = 1e7;
  const number = (entry: unknown) => between(entry, 'measurement', -big, big); const gripper = fields(item.gripper, 'gripper', ['x', 'y', 'z']);
  return { t: number(item.t), event: oneOf(item.event, 'event', tabletopEvents), operationId: text(item.operationId, 'operation id'), objectId: text(item.objectId, 'object id'), gripper: { x: number(gripper.x), y: number(gripper.y), z: number(gripper.z) },
    objects: list(item.objects, 'poses', tabletopLimits.objects, (entry) => { const pose = fields(entry, 'pose', ['id', 'x', 'y', 'z', 'yaw', 'tilt']); return { id: label(pose.id, 'object id'), x: number(pose.x), y: number(pose.y), z: number(pose.z), yaw: number(pose.yaw), tilt: number(pose.tilt) }; }) };
}
/** Refuses a file whose drawings are not the ones its runs were made from. */
export async function checkDrawings(drawings: Record<string, { svg: string }>, needed: string[]): Promise<void> {
  for (const [key, { svg }] of Object.entries(drawings)) if (!(await digest(svg)).startsWith(key) || key.length !== 16) throw new Error('A drawing in this file was changed after it was saved.');
  if (needed.some((key) => key && !Object.hasOwn(drawings, key))) throw new Error('A drawing is missing from this file.');
}
