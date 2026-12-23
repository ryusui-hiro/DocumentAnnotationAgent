import { createFakeRunner, type FakeResult, type RunRecord } from '../runs/runs';

export type Point = { x: number; y: number };
export type Fault = 'none' | 'missing' | 'delay';
export type FirmwareId = 'fw-1.0' | 'fw-1.1';
/** What the runner itself does wrong, so its failures can be tried too. */
export type RunnerFault = 'none' | 'timeout' | 'desync' | 'partial';
export type Scenario = {
  id: string; revision: number; name: string;
  fault: Fault;
  /** Part of the drawing where the fault starts, and which pass of the tool path through it. */
  elementId: string; pass: number;
  /** Length of the gap in the readings, or how late each reading arrives. */
  milliseconds: number;
  expect: 'completes' | 'stops';
  firmware: FirmwareId; sensor: 'distance' | 'camera'; speed: number; seed: number;
  runnerFault: RunnerFault;
};
/** Everything one run needs, in millimetres. Later edits to the drawing or the scenario can't change it. */
export type ScenarioInput = { scenario: Scenario; path: Point[]; fault: { from: number; to: number } | null };
export type ScenarioSample = { t: number; along: number; x: number; y: number; reading: number | null; age: number; state: 'MOVE' | 'HOLD' | 'STOP'; fn: string; pc: string };
export type ScenarioDocument = { name: string; svg: string; pathId: string; mmPerUnit: number; calibration: number; scenarios: Scenario[] };
export type ScenarioRun = RunRecord<ScenarioInput, ScenarioSample>;

export const tickMs = 20;
/** Ticks without a fresh reading before the firmware stops for good. */
const patience: Record<FirmwareId, number> = { 'fw-1.0': 3, 'fw-1.1': 8 };
const symbols = { MOVE: ['motion_step', '0x08001a4c'], HOLD: ['sensor_wait', '0x08001b10'], STOP: ['fault_stop', '0x08001c02'] } as const;

export const newScenario = (name: string): Scenario => ({ id: crypto.randomUUID(), revision: 1, name, fault: 'none', elementId: '', pass: 0, milliseconds: 100, expect: 'completes', firmware: 'fw-1.0', sensor: 'distance', speed: 100, seed: 1, runnerFault: 'none' });

const lengths = (path: Point[]) => { let total = 0; return path.map((point, index) => { if (index) total += Math.hypot(point.x - path[index - 1]!.x, point.y - path[index - 1]!.y); return total; }); };
export function pointAt(path: Point[], along: number): Point {
  const at = lengths(path); const index = at.findIndex((value) => value >= along);
  if (index <= 0) return index === 0 ? path[0]! : path.at(-1)!;
  const [a, b] = [path[index - 1]!, path[index]!]; const share = (along - at[index - 1]!) / (at[index]! - at[index - 1]! || 1);
  return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
}

/** Each stretch of the path inside a box, as distances along the path. More than one means the person must say which pass. */
export function passesThrough(path: Point[], box: { x: number; y: number; width: number; height: number }, step = 0.5): Array<{ from: number; to: number }> {
  const total = lengths(path).at(-1) ?? 0; const passes: Array<{ from: number; to: number }> = [];
  let open: { from: number; to: number } | null = null;
  for (let along = 0; along <= total; along += step) {
    const { x, y } = pointAt(path, along);
    if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) { if (open) open.to = along; else passes.push(open = { from: along, to: along }); } else open = null;
  }
  return passes;
}

export type Problem = 'no-path' | 'no-scale' | 'no-element' | 'not-on-path' | 'choose-pass' | 'bad-time' | 'bad-speed' | 'unsupported-sensor';
/** What must be settled before this scenario can run. */
export function scenarioProblems(scenario: Scenario, path: Point[], mmPerUnit: number, passes: Array<{ from: number; to: number }> | null): Problem[] {
  const problems: Problem[] = [];
  if (path.length < 2) problems.push('no-path');
  if (!(mmPerUnit > 0)) problems.push('no-scale');
  if (!(scenario.speed > 0 && scenario.speed <= 2000)) problems.push('bad-speed');
  if (scenario.sensor !== 'distance') problems.push('unsupported-sensor');
  if (scenario.fault !== 'none') {
    if (!scenario.elementId || !passes) problems.push('no-element');
    else if (!passes.length) problems.push('not-on-path');
    else if (!passes[scenario.pass]) problems.push('choose-pass');
    if (!(scenario.milliseconds >= tickMs && scenario.milliseconds <= 60_000)) problems.push('bad-time');
  }
  return problems;
}

/** A small deterministic model: a tool on a path, one distance sensor and a control loop. It is not a CPU emulator. */
export function simulate({ scenario, path, fault }: ScenarioInput): FakeResult<ScenarioSample> {
  const total = lengths(path).at(-1) ?? 0; const samples: ScenarioSample[] = [];
  let along = 0; let faultStart = -1; let quiet = 0; let state: ScenarioSample['state'] = 'MOVE'; let age = 0;
  for (let tick = 0; tick < 20_000; tick += 1) {
    const t = tick * tickMs;
    if (fault && faultStart < 0 && along >= fault.from) faultStart = t;
    const since = faultStart < 0 ? -1 : t - faultStart;
    const missing = scenario.fault === 'missing' && since >= 0 && since < scenario.milliseconds;
    // Late readings last while the tool is inside the chosen stretch.
    const late = scenario.fault === 'delay' && since >= 0 && along <= fault!.to;
    age = missing ? age + tickMs : late ? Math.min(scenario.milliseconds, age + tickMs) : 0;
    quiet = age > 0 ? quiet + 1 : 0;
    state = quiet >= patience[scenario.firmware] ? 'STOP' : quiet > 0 ? 'HOLD' : 'MOVE';
    // A late reading that is still fresh enough lets the tool creep on at half speed.
    if (state === 'MOVE') along = Math.min(total, along + scenario.speed * tickMs / 1000);
    else if (state === 'HOLD' && late) along = Math.min(total, along + scenario.speed * tickMs / 2000);
    const noise = Math.sin((tick + 1) * 12.9898 * scenario.seed) * 0.4;
    const [fn, pc] = symbols[state];
    const position = pointAt(path, along);
    samples.push({ t, along: Math.round(along * 1000) / 1000, x: position.x, y: position.y, reading: missing ? null : Math.round((120 + noise) * 100) / 100, age, state, fn, pc });
    if (state === 'STOP' || along >= total) break;
  }
  if (scenario.runnerFault === 'desync') { const middle = Math.floor(samples.length / 2); samples[middle] = { ...samples[middle]!, t: samples[middle]!.t - 5 * tickMs }; }
  const actual = samples.at(-1)!.state === 'STOP' ? 'stops' : 'completes';
  return { samples, outcome: actual === scenario.expect ? 'passed' : 'failed', reason: actual === 'stops' ? `Stopped at ${samples.at(-1)!.along.toFixed(1)} mm.` : 'Reached the end of the path.' };
}

export const createScenarioRunner = (stepMs = 4) => createFakeRunner<ScenarioInput, ScenarioSample>({
  id: 'fake-plotter', version: '1', stepMs, simulate,
  check: ({ scenario }) => scenario.sensor === 'distance' ? [] : [`This runner has no ${scenario.sensor}.`],
  faults: ({ scenario }) => scenario.runnerFault === 'timeout' ? { silent: true } : scenario.runnerFault === 'partial' ? { drop: [10, 11, 12] } : {},
});

/** Places where virtual time runs backwards or skips, so a moment can't be matched for certain. */
export function clockBreaks(samples: ScenarioRun['samples']): number[] {
  return samples.flatMap((sample, index) => index && sample.seq === samples[index - 1]!.seq + 1 && sample.data.t - samples[index - 1]!.data.t !== tickMs ? [sample.data.t] : []);
}

/** The state at a virtual time. Null: before or after the log. `certain` is false inside a gap or around a clock break. */
export function stateAt(run: ScenarioRun, t: number): { sample: ScenarioSample; certain: boolean } | null {
  let best: ScenarioRun['samples'][number] | undefined;
  for (const item of run.samples) if (item.data.t <= t && (!best || item.data.t >= best.data.t)) best = item;
  if (!best || (t - best.data.t >= tickMs && best === run.samples.at(-1))) return null;
  return { sample: best.data, certain: t - best.data.t < tickMs && !clockBreaks(run.samples).some((time) => Math.abs(time - t) <= 5 * tickMs) };
}

const text = (value: unknown, name: string, max = 200) => { if (typeof value !== 'string' || value.length > max) throw new Error(`The file has no valid ${name}.`); return value; };
const number = (value: unknown, name: string) => { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`The file has no valid ${name}.`); return value; };
const oneOf = <T extends string>(value: unknown, options: readonly T[], name: string): T => { if (!options.includes(value as T)) throw new Error(`The file has no valid ${name}.`); return value as T; };
const record = (value: unknown, name: string) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The file has no valid ${name}.`); return value as Record<string, unknown>; };

export function parseScenario(value: unknown): Scenario {
  const item = record(value, 'scenario');
  return {
    id: text(item.id, 'scenario id'), revision: number(item.revision, 'revision'), name: text(item.name, 'name'), fault: oneOf(item.fault, ['none', 'missing', 'delay'], 'fault'),
    elementId: text(item.elementId, 'element'), pass: number(item.pass, 'pass'), milliseconds: number(item.milliseconds, 'duration'), expect: oneOf(item.expect, ['completes', 'stops'], 'expected result'),
    firmware: oneOf(item.firmware, ['fw-1.0', 'fw-1.1'], 'firmware'), sensor: oneOf(item.sensor, ['distance', 'camera'], 'sensor'), speed: number(item.speed, 'speed'), seed: number(item.seed, 'seed'),
    runnerFault: oneOf(item.runnerFault, ['none', 'timeout', 'desync', 'partial'], 'runner fault'),
  };
}
export function parseScenarioDocument(value: unknown): ScenarioDocument {
  const item = record(value, 'document');
  if (!Array.isArray(item.scenarios) || item.scenarios.length > 200) throw new Error('The file has no valid scenarios.');
  return { name: text(item.name, 'name'), svg: text(item.svg, 'drawing', 5_000_000), pathId: text(item.pathId, 'path'), mmPerUnit: number(item.mmPerUnit, 'scale'), calibration: number(item.calibration, 'calibration'), scenarios: item.scenarios.map(parseScenario) };
}
export function parseScenarioInput(value: unknown): ScenarioInput {
  const item = record(value, 'run input');
  if (!Array.isArray(item.path) || item.path.length > 20_000) throw new Error('The file has no valid path.');
  const fault = item.fault === null ? null : record(item.fault, 'fault range');
  return { scenario: parseScenario(item.scenario), path: item.path.map((point) => { const { x, y } = record(point, 'path'); return { x: number(x, 'path'), y: number(y, 'path') }; }), fault: fault && { from: number(fault.from, 'fault range'), to: number(fault.to, 'fault range') } };
}
export function parseScenarioSample(value: unknown): ScenarioSample {
  const item = record(value, 'sample');
  return { t: number(item.t, 'time'), along: number(item.along, 'position'), x: number(item.x, 'position'), y: number(item.y, 'position'), reading: item.reading === null ? null : number(item.reading, 'reading'), age: number(item.age, 'reading age'), state: oneOf(item.state, ['MOVE', 'HOLD', 'STOP'], 'state'), fn: text(item.fn, 'function'), pc: text(item.pc, 'address') };
}
