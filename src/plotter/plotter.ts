import { digest, isFinished, type Runner, type RunRecord } from '../runs/runs';

export type Point = { x: number; y: number };
export type Kind = 'draw' | 'trace' | 'photo';
export type Surface = 'flat' | 'curved';
/** One line of the drawing in the order of work. `by: 'person'`: a person draws it, so it never goes to the machine. */
export type Step = { id: string; elementId: string; kind: Kind; speed: number; by: 'machine' | 'person' };
/** Where the drawing lies on the machine. `mmPerUnit` 0: not measured yet, and then nothing has a size in millimetres. */
export type Calibration = { version: number; mmPerUnit: number; x: number; y: number };
export type PlotterDocument = { name: string; svg: string; steps: Step[]; calibration: Calibration; surface: Surface; plan: Plan | null };
/** `source` stays in drawing units, `strokes` is in machine millimetres. One operation can lift the pen between strokes. */
export type PlannedOperation = { id: string; elementId: string; kind: Kind; speed: number; source: Point[][]; strokes: Point[][]; length: number };
export type Plan = { id: string; drawing: string; calibration: Calibration; surface: Surface; operations: PlannedOperation[]; length: number };

export type Fault = 'none' | 'plan' | 'lost' | 'restart' | 'jam' | 'missing' | 'repeat';
export type Done = Record<string, { drawn: number; done: boolean }>;
/** One attempt at a job. A continued job keeps its plan and operation ids; `from` is what the machine said was drawn already. */
export type PlotInput = { jobId: string; attempt: number; plan: Plan; from: Done; fault: Fault };
export type PlotSample = { op: string; along: number; x: number; y: number; done: boolean };
export type PlotRun = RunRecord<PlotInput, PlotSample>;

export type Capabilities = { kinds: Kind[]; surfaces: Surface[]; width: number; height: number; maxSpeed: number };
export type ProblemCode = 'no-scale' | 'no-steps' | 'no-shape' | 'unsupported-kind' | 'unsupported-surface' | 'out-of-range' | 'bad-speed' | 'planner-failed';
export type Problem = { code: ProblemCode; operationId: string };
export type PlanRequest = { drawing: string; steps: Array<Step & { points: Point[] | null }>; calibration: Calibration; surface: Surface; fault?: Fault };
export type PlanAnswer = { plan: Plan; problems: [] } | { plan: null; problems: Problem[] };
/**
 * What this screen needs from a plotter runtime. Everything passed is plain JSON, so the other side can be a process,
 * a service or a simulator; no driver is part of this page.
 */
export interface PlotterAdapter extends Runner<PlotInput, PlotSample> {
  readonly capabilities: Capabilities;
  /** Faults a fake can act out. A real machine has none. */
  readonly faults?: readonly Fault[];
  plan(request: PlanRequest): Promise<PlanAnswer>;
  /** What the machine itself knows about a job. Null: it has no record, so nothing may be drawn again on a guess. */
  job(jobId: string): Promise<{ running: boolean; done: Done } | null>;
}

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
export const strokesLength = (strokes: Point[][]) => strokes.reduce((sum, line) => sum + line.reduce((part, point, at) => at ? part + distance(line[at - 1]!, point) : 0, 0), 0);
export function toPlotter(point: Point, { mmPerUnit, x, y }: Calibration): Point | null { return mmPerUnit > 0 ? { x: point.x * mmPerUnit + x, y: point.y * mmPerUnit + y } : null; }
export const toDrawing = (point: Point, { mmPerUnit, x, y }: Calibration): Point => ({ x: (point.x - x) / mmPerUnit, y: (point.y - y) / mmPerUnit });

/** Evenly spaced points of one shape as separate lines: a jump between subpaths is not a line. */
export function splitStrokes(points: Point[]): Point[][] {
  const steps = points.slice(1).map((point, at) => distance(points[at]!, point)).sort((a, b) => a - b); const usual = steps[Math.floor(steps.length / 2)] ?? 0;
  const lines: Point[][] = [[]];
  points.forEach((point, at) => { if (at && distance(points[at - 1]!, point) > usual * 1.8 + 1e-6) lines.push([]); lines.at(-1)!.push(point); });
  return lines.filter((line) => line.length > 1).map(straighten);
}
/** Drops points in the middle of straight runs. */
function straighten(line: Point[]): Point[] {
  const kept = [line[0]!];
  for (let at = 1; at < line.length - 1; at += 1) { const [a, b, c] = [kept.at(-1)!, line[at]!, line[at + 1]!]; const area = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)); if (area > 0.01 * distance(a, c) || distance(a, c) < distance(a, b)) kept.push(b); }
  return [...kept, line.at(-1)!];
}
/** Same line for the eye: equal strokes, compared at places along them, because browsers round points differently. */
export function sameLines(a: Point[][], b: Point[][]): boolean {
  if (a.length !== b.length) return false; if (!a.length) return true;
  const [size, other] = [strokesLength(a), strokesLength(b)]; if (Math.abs(size - other) > 0.2 + size * 0.002) return false;
  return Array.from({ length: 61 }, (_, at) => distance(pointAlong(a, size * at / 60), pointAlong(b, other * at / 60))).every((away) => away < 0.3 + size * 0.002);
}
export function pointAlong(strokes: Point[][], along: number): Point {
  let left = along;
  for (const line of strokes) for (let at = 1; at < line.length; at += 1) { const [a, b] = [line[at - 1]!, line[at]!]; const size = distance(a, b); if (left <= size) { const share = size ? left / size : 0; return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share }; } left -= size; }
  return strokes.at(-1)!.at(-1)!;
}

export function planProblems(plan: Plan, able: Capabilities): Problem[] {
  return [
    ...(able.surfaces.includes(plan.surface) ? [] : [{ code: 'unsupported-surface' as const, operationId: '' }]),
    ...plan.operations.flatMap((operation): Problem[] => [
      ...(able.kinds.includes(operation.kind) ? [] : [{ code: 'unsupported-kind' as const, operationId: operation.id }]),
      ...(operation.speed > 0 && operation.speed <= able.maxSpeed ? [] : [{ code: 'bad-speed' as const, operationId: operation.id }]),
      ...(operation.strokes.flat().every(({ x, y }) => x >= 0 && y >= 0 && x <= able.width && y <= able.height) ? [] : [{ code: 'out-of-range' as const, operationId: operation.id }]),
    ]),
  ];
}
/** The planner of the fake: order as given, no smoothing. Any problem means no plan at all, never a shorter one. */
export async function planLines(request: PlanRequest, able: Capabilities): Promise<PlanAnswer> {
  const steps = request.steps.filter((step) => step.by === 'machine'); const { calibration } = request;
  if (!(calibration.mmPerUnit > 0)) return { plan: null, problems: [{ code: 'no-scale', operationId: '' }] };
  if (!steps.length) return { plan: null, problems: [{ code: 'no-steps', operationId: '' }] };
  if (request.fault === 'plan') return { plan: null, problems: [{ code: 'planner-failed', operationId: '' }] };
  const operations = steps.map((step): PlannedOperation => { const source = splitStrokes(step.points ?? []); const strokes = source.map((line) => line.map((point) => toPlotter(point, calibration)!)); return { id: step.id, elementId: step.elementId, kind: step.kind, speed: step.speed, source, strokes, length: strokesLength(strokes) }; });
  const content = { drawing: request.drawing, calibration: { ...calibration }, surface: request.surface, operations, length: operations.reduce((sum, item) => sum + item.length, 0) };
  const plan: Plan = { id: (await digest(content)).slice(0, 12), ...content };
  const problems = [...operations.filter((item) => !item.strokes.length).map((item): Problem => ({ code: 'no-shape', operationId: item.id })), ...planProblems(plan, able)];
  return problems.length ? { plan: null, problems } : { plan, problems: [] };
}

export type Change = 'same' | 'added' | 'removed' | 'moved' | 'changed' | 'person';
/** How the drawing on screen differs from the plan, operation by operation. The plan itself never changes. */
export function planChanges(plan: Plan, steps: Array<Step & { points: Point[] | null }>, calibration: Calibration, surface: Surface): { steps: Map<string, Change>; removed: PlannedOperation[]; calibration: boolean; any: boolean } {
  const machine = steps.filter((step) => step.by === 'machine'); const shared = machine.filter((step) => plan.operations.some((item) => item.id === step.id)).map((step) => step.id); const order = plan.operations.map((item) => item.id).filter((id) => shared.includes(id));
  const changes = new Map<string, Change>();
  for (const step of steps) {
    const old = plan.operations.find((item) => item.id === step.id);
    const same = old && old.kind === step.kind && old.speed === step.speed && sameLines(old.source, splitStrokes(step.points ?? []));
    changes.set(step.id, step.by === 'person' ? 'person' : !old ? 'added' : !same ? 'changed' : shared.indexOf(step.id) !== order.indexOf(step.id) ? 'moved' : 'same');
  }
  const removed = plan.operations.filter((item) => !machine.some((step) => step.id === item.id));
  const placed = calibration.mmPerUnit !== plan.calibration.mmPerUnit || calibration.x !== plan.calibration.x || calibration.y !== plan.calibration.y || surface !== plan.surface;
  return { steps: changes, removed, calibration: placed, any: placed || removed.length > 0 || [...changes.values()].some((change) => !['same', 'person'].includes(change)) };
}

export type OperationState = 'planned' | 'running' | 'partial' | 'completed' | 'failed' | 'unknown';
/**
 * What is known about every operation of one job. Only the machine's own `done` completes an operation; a sent command,
 * a lost connection or a run that ends without it never does.
 */
export function jobProgress(attempts: readonly PlotRun[]): Map<string, { state: OperationState; drawn: number }> {
  const progress = new Map<string, { state: OperationState; drawn: number }>();
  for (const run of attempts) {
    const { plan, from } = run.manifest.input;
    for (const { id } of plan.operations) { const known = from[id]; progress.set(id, known ? { state: known.done ? 'completed' : known.drawn > 0 ? 'partial' : 'planned', drawn: known.drawn } : progress.get(id) ?? { state: 'planned', drawn: 0 }); }
    let last = -1;
    for (const { data } of run.samples) { const now = progress.get(data.op); if (!now) continue; last = Math.max(last, plan.operations.findIndex((item) => item.id === data.op)); progress.set(data.op, { state: now.state === 'completed' || data.done ? 'completed' : 'partial', drawn: Math.max(now.drawn, data.along) }); }
    plan.operations.forEach(({ id }, at) => {
      const now = progress.get(id)!; if (now.state === 'completed') return;
      const state = run.status === 'disconnected' || run.status === 'passed' || (run.missing.length > 0 && (at < last || isFinished(run))) ? 'unknown'
        : at === last && (run.status === 'running' || run.status === 'cancelling') ? 'running' : at === last && (run.status === 'failed' || run.status === 'error') ? 'failed' : now.state;
      progress.set(id, { ...now, state });
    });
  }
  return progress;
}
/** Attempts of every job, oldest job first. */
export function jobsOf(runs: readonly PlotRun[]): Array<{ id: string; attempts: PlotRun[] }> {
  const jobs = new Map<string, PlotRun[]>();
  for (const run of runs) jobs.set(run.manifest.input.jobId, [...jobs.get(run.manifest.input.jobId) ?? [], run]);
  return [...jobs].map(([id, attempts]) => ({ id, attempts: attempts.sort((a, b) => a.manifest.input.attempt - b.manifest.input.attempt) }));
}
/** Lost reports keep a job partial, even when the last one says it ended. */
export const isJobComplete = (attempts: readonly PlotRun[]) => { const states = [...jobProgress(attempts).values()]; return states.length > 0 && attempts.every((run) => !run.missing.length) && states.every((item) => item.state === 'completed'); };
/** Always the same id for the same attempt, so pressing twice or sending again can't start it twice. */
export const attemptId = (jobId: string, attempt: number) => `${jobId}/${attempt}`;

/** The next attempt of an unfinished job. It asks the machine first and refuses when the machine has no record. */
export async function continueJob(adapter: PlotterAdapter, attempts: readonly PlotRun[]): Promise<PlotInput | 'running' | null> {
  const last = attempts.at(-1)!.manifest.input; const known = await adapter.job(last.jobId);
  return !known ? null : known.running ? 'running' : { jobId: last.jobId, attempt: last.attempt + 1, plan: last.plan, from: known.done, fault: 'none' };
}

/** Largest distance between the reported position and the planned line. A position is what the machine says, not a measurement of the ink. */
export function largestOffset(attempts: readonly PlotRun[], operationId = ''): number | null {
  let most: number | null = null;
  for (const run of attempts) { const plans = new Map(run.manifest.input.plan.operations.map((item) => [item.id, item.strokes])); for (const { data } of run.samples) if (!operationId || data.op === operationId) { const strokes = plans.get(data.op); if (strokes) most = Math.max(most ?? 0, distance(data, pointAlong(strokes, data.along))); } }
  return most;
}
/** Reported lines per operation, broken where events are missing and between strokes. */
export function drawnLines(run: PlotRun): Array<{ op: string; points: Point[] }> {
  const lines: Array<{ op: string; points: Point[]; seq: number; stroke: number }> = []; const plans = new Map(run.manifest.input.plan.operations.map((item) => [item.id, item.strokes]));
  for (const { seq, data } of run.samples) {
    let left = data.along - 1e-6; const strokes = plans.get(data.op) ?? []; const stroke = strokes.findIndex((line) => { const size = strokesLength([line]); if (left <= size) return true; left -= size; return false; }); const last = lines.at(-1);
    if (last && last.op === data.op && last.seq === seq - 1 && last.stroke === stroke) { last.points.push({ x: data.x, y: data.y }); last.seq = seq; } else lines.push({ op: data.op, points: [{ x: data.x, y: data.y }], seq, stroke });
  }
  return lines;
}

/** Adds a line a person drew. The rest of the source stays as it is. */
export function addLine(svg: string, points: Point[]): { svg: string; elementId: string } {
  let next = 1; while (svg.includes(`"hand-${next}"`)) next += 1; const elementId = `hand-${next}`; const end = svg.lastIndexOf('</'); if (end < 0) throw new Error('A line can’t be added to this SVG.');
  const [, prefix = ''] = /<\/([\w-]+:)?svg\s*>\s*$/u.exec(svg.slice(end)) ?? [];
  return { svg: `${svg.slice(0, end)}<${prefix}polyline id="${elementId}" points="${points.map(({ x, y }) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')}" fill="none" stroke="#1f1f1d" stroke-width="2"/>${svg.slice(end)}`, elementId };
}

const object = (value: unknown, name: string) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The file has no valid ${name}.`); return value as Record<string, unknown>; };
const text = (value: unknown, name: string, max = 200) => { if (typeof value !== 'string' || value.length > max) throw new Error(`The file has no valid ${name}.`); return value; };
const number = (value: unknown, name: string) => { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`The file has no valid ${name}.`); return value; };
const oneOf = <T extends string>(value: unknown, options: readonly T[], name: string): T => { if (!options.includes(value as T)) throw new Error(`The file has no valid ${name}.`); return value as T; };
const list = (value: unknown, name: string, max: number) => { if (!Array.isArray(value) || value.length > max) throw new Error(`The file has no valid ${name}.`); return value as unknown[]; };
const kinds = ['draw', 'trace', 'photo'] as const; const surfaces = ['flat', 'curved'] as const;
const parseLines = (value: unknown) => list(value, 'path', 5000).map((line) => list(line, 'path', 20_000).map((point) => { const { x, y } = object(point, 'path'); return { x: number(x, 'path'), y: number(y, 'path') }; }));
const parseCalibration = (value: unknown): Calibration => { const item = object(value, 'calibration'); const mmPerUnit = number(item.mmPerUnit, 'scale'); if (mmPerUnit < 0) throw new Error('The file has no valid scale.'); return { version: number(item.version, 'calibration'), mmPerUnit, x: number(item.x, 'offset'), y: number(item.y, 'offset') }; };
const unique = <T extends { id: string }>(items: T[]) => { if (new Set(items.map((item) => item.id)).size !== items.length) throw new Error('Two operations share one id.'); return items; };
export function parsePlan(value: unknown): Plan {
  const item = object(value, 'plan'); const calibration = parseCalibration(item.calibration); if (!calibration.mmPerUnit) throw new Error('A plan without a scale can’t be read.');
  return { id: text(item.id, 'plan id'), drawing: text(item.drawing, 'drawing version'), calibration, surface: oneOf(item.surface, surfaces, 'surface'), length: number(item.length, 'length'), operations: unique(list(item.operations, 'operations', 2000).map((entry) => { const operation = object(entry, 'operation'); return { id: text(operation.id, 'operation'), elementId: text(operation.elementId, 'element'), kind: oneOf(operation.kind, kinds, 'operation kind'), speed: number(operation.speed, 'speed'), source: parseLines(operation.source), strokes: parseLines(operation.strokes), length: number(operation.length, 'length') }; })) };
}
export function parsePlotterDocument(value: unknown): PlotterDocument {
  const item = object(value, 'document');
  return { name: text(item.name, 'name'), svg: text(item.svg, 'drawing', 5_000_000), calibration: parseCalibration(item.calibration), surface: oneOf(item.surface, surfaces, 'surface'), plan: item.plan === null ? null : parsePlan(item.plan), steps: unique(list(item.steps, 'steps', 2000).map((entry) => { const step = object(entry, 'step'); return { id: text(step.id, 'operation'), elementId: text(step.elementId, 'element'), kind: oneOf(step.kind, kinds, 'operation kind'), speed: number(step.speed, 'speed'), by: oneOf(step.by, ['machine', 'person'], 'owner') }; })) };
}
export function parsePlotInput(value: unknown): PlotInput {
  const item = object(value, 'run input');
  return { jobId: text(item.jobId, 'job'), attempt: number(item.attempt, 'attempt'), plan: parsePlan(item.plan), fault: oneOf(item.fault, ['none', 'plan', 'lost', 'restart', 'jam', 'missing', 'repeat'], 'fault'), from: Object.fromEntries(Object.entries(object(item.from, 'progress')).map(([id, entry]) => { const known = object(entry, 'progress'); if (typeof known.done !== 'boolean') throw new Error('The file has no valid progress.'); return [id, { drawn: number(known.drawn, 'progress'), done: known.done }]; })) };
}
export function parsePlotSample(value: unknown): PlotSample {
  const item = object(value, 'sample'); if (typeof item.done !== 'boolean') throw new Error('The file has no valid sample.');
  return { op: text(item.op, 'operation'), along: number(item.along, 'position'), x: number(item.x, 'position'), y: number(item.y, 'position'), done: item.done };
}
