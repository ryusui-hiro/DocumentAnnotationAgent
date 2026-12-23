import { digest } from '../runs/runs';
import { isEmbeddedRaster } from '../widgets/scene';

/** Recorded logs only: this module reads files and answers questions about them. It has no way to reach a machine. */
export type Point = { x: number; y: number };
export type TraceOperation = { id: string; elementId: string; kind: string; plan: Point[] };
export type TraceHeader = {
  runId: string; name: string; madeUp: boolean; svg: string;
  /** Millimetres per drawing unit, from this run's own calibration. */
  mmPerUnit: number;
  versions: { scene: string; calibration: string; firmware: string }; buildId: string; periodMs: number; records: number;
  /** `offsetMs` null: this clock can't be tied to the machine's. */
  clocks: Array<{ id: string; offsetMs: number | null; errorMs: number }>;
  sensors: Array<{ id: string; unit: string; clock: string }>;
  operations: TraceOperation[];
};
export type Motion = Point & { n: number; t: number; op: string };
export type Reading = { n: number; t: number; id: string; value: number | null };
export type Picture = { n: number; t: number; clock: string; image: string };
export type Instruction = { n: number; pc: string; t: number | null };
export type Gap = { stream: string; count: number; from: number | null; to: number | null };
export type Slip = { from: number; to: number; byMs: number };
export type Trace = {
  /** The file itself for a whole log. Two logs with the same run id stay two logs. */
  key: string; digest: string; header: TraceHeader;
  /** Why only part of the log is here. Its end, and so its result, is then unknown. */
  partial: '' | 'cancelled' | 'limit' | 'cut'; read: number;
  outcome: 'completed' | 'stopped' | 'unknown'; reason: string;
  motion: Motion[]; readings: Reading[]; pictures: Picture[]; instructions: Instruction[];
  spans: Array<{ op: string; from: number; to: number }>; gaps: Gap[]; slips: Slip[]; before: Int32Array; after: Int32Array;
};
export type Link = 'observed' | 'inferred' | 'unresolved';

export const traceLimits = { records: 400_000, characters: 60_000_000, rows: 200, rangeMs: 600_000, operations: 5000, logs: 8 } as const;

const object = (value: unknown, name: string) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The file has no valid ${name}.`); return value as Record<string, unknown>; };
const text = (value: unknown, name: string, max = 200) => { if (typeof value !== 'string' || value.length > max) throw new Error(`The file has no valid ${name}.`); return value; };
const number = (value: unknown, name: string) => { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`The file has no valid ${name}.`); return value; };
const list = (value: unknown, name: string, max: number) => { if (!Array.isArray(value) || value.length > max) throw new Error(`The file has no valid ${name}.`); return value as unknown[]; };
const pcText = (value: unknown) => { const pc = text(value, 'address').toLowerCase(); if (!/^0x[\da-f]{1,16}$/u.test(pc)) throw new Error('The file has no valid address.'); return pc; };

function parseHeader(value: unknown): TraceHeader {
  const item = object(value, 'header');
  if (item.kind !== 'astra-trace') throw new Error('This is not a trace log.');
  if (item.version !== 1) throw new Error(`Version ${String(item.version)} of this file is not supported.`);
  const versions = object(item.versions, 'versions');
  const mmPerUnit = number(item.mmPerUnit, 'scale'); const periodMs = number(item.periodMs, 'period');
  if (mmPerUnit <= 0 || periodMs <= 0) throw new Error('The file has no valid scale or period.');
  return {
    runId: text(item.runId, 'run id'), name: text(item.name, 'name'), madeUp: item.madeUp === true, svg: text(item.svg, 'drawing', 5_000_000), mmPerUnit, periodMs, buildId: text(item.buildId, 'build id'), records: number(item.records, 'record count'),
    versions: { scene: text(versions.scene, 'scene version'), calibration: text(versions.calibration, 'calibration version'), firmware: text(versions.firmware, 'firmware version') },
    clocks: list(item.clocks, 'clocks', 50).map((entry) => { const clock = object(entry, 'clock'); return { id: text(clock.id, 'clock'), offsetMs: clock.offsetMs === null ? null : number(clock.offsetMs, 'clock offset'), errorMs: number(clock.errorMs, 'clock error') }; }),
    sensors: list(item.sensors, 'sensors', 50).map((entry) => { const sensor = object(entry, 'sensor'); return { id: text(sensor.id, 'sensor'), unit: text(sensor.unit, 'unit'), clock: text(sensor.clock, 'clock') }; }),
    operations: list(item.operations, 'operations', traceLimits.operations).map((entry) => { const operation = object(entry, 'operation'); return { id: text(operation.id, 'operation'), elementId: text(operation.elementId, 'element'), kind: text(operation.kind, 'operation kind'), plan: list(operation.plan, 'plan', 20_000).map((point) => { const [x, y] = list(point, 'plan', 2); return { x: number(x, 'plan'), y: number(y, 'plan') }; }) }; }),
  };
}

/** Reads a log line by line, so it can be stopped. What was read before a stop or a limit is kept and marked partial. */
export async function readTrace(file: Blob, options: { signal?: AbortSignal; progress?: (read: number, total: number) => void; limits?: { records: number; characters: number } } = {}): Promise<Trace> {
  const limits = options.limits ?? traceLimits; const reader = file.stream().getReader(); const decoder = new TextDecoder();
  const kept: string[] = []; let size = 0; let rest = ''; let header: TraceHeader | null = null; let end: { outcome: Trace['outcome']; reason: string; records: number } | null = null; let partial: Trace['partial'] = ''; let read = 0;
  const motion: Motion[] = []; const readings: Reading[] = []; const pictures: Picture[] = []; const instructions: Instruction[] = [];
  const line = (source: string) => {
    if (!source.trim() || end) return;
    let value: unknown; try { value = JSON.parse(source); } catch { throw new Error(`Line ${read + 2} of the log is damaged.`); }
    if (!header) { header = parseHeader(value); return; }
    const item = object(value, 'record');
    if (item.k === 'end') { if (item.outcome !== 'completed' && item.outcome !== 'stopped') throw new Error('The file has no valid result.'); end = { outcome: item.outcome, reason: text(item.reason ?? '', 'reason'), records: number(item.records, 'record count') }; return; }
    if (read >= limits.records) { partial = 'limit'; return; }
    read += 1;
    const n = number(item.n, 'record number');
    if (item.k === 'i') instructions.push({ n, pc: pcText(item.pc), t: item.t === undefined ? null : number(item.t, 'time') });
    else if (item.k === 'm') motion.push({ n, t: number(item.t, 'time'), x: number(item.x, 'position'), y: number(item.y, 'position'), op: text(item.op, 'operation') });
    else if (item.k === 's') readings.push({ n, t: number(item.t, 'time'), id: text(item.id, 'sensor'), value: item.value === null ? null : number(item.value, 'reading') });
    else if (item.k === 'c') { const image = text(item.image, 'picture', 2_000_000); if (!isEmbeddedRaster(image)) throw new Error('The file has no valid picture.'); pictures.push({ n, t: number(item.t, 'time'), clock: text(item.clock, 'clock'), image }); }
    else throw new Error(`Record type ${String(item.k).slice(0, 20)} is not supported.`);
  };
  let sinceBreak = 0;
  outer: while (!partial) {
    if (options.signal?.aborted) { partial = 'cancelled'; break; }
    const { done, value } = await reader.read();
    const part = done ? decoder.decode() : decoder.decode(value, { stream: true });
    kept.push(part); size += part.length; rest += part;
    if (size > limits.characters) partial = 'limit';
    const lines = rest.split('\n'); rest = lines.pop()!;
    if (done && rest) { try { JSON.parse(rest); lines.push(rest); } catch { partial = 'cut'; } }
    for (const source of lines) {
      line(source); sinceBreak += 1;
      if (partial === 'limit') break outer;
      if (sinceBreak >= 5000) { sinceBreak = 0; options.progress?.(read, (header as TraceHeader | null)?.records ?? 0); await new Promise((resolve) => setTimeout(resolve)); if (options.signal?.aborted) { partial = 'cancelled'; break outer; } }
    }
    if (done) break;
  }
  void reader.cancel().catch(() => undefined);
  if (!header) throw new Error(partial === 'cancelled' ? 'Loading was stopped.' : 'This is not a trace log.');
  const finish = end as { outcome: Trace['outcome']; reason: string; records: number } | null;
  if (!partial && (!finish || finish.records !== read)) partial = 'cut';
  const hash = partial ? '' : await digest(kept.join(''));
  return index({ key: hash || `partial-${crypto.randomUUID()}`, digest: hash, header, partial, read, outcome: partial ? 'unknown' : finish!.outcome, reason: partial ? '' : finish!.reason, motion, readings, pictures, instructions });
}

/** Finds repeats, gaps and clock slips once, and the time anchors on both sides of every instruction. */
function index(raw: Omit<Trace, 'spans' | 'gaps' | 'slips' | 'before' | 'after'>): Trace {
  const { header } = raw; const gaps: Gap[] = []; const slips: Slip[] = [];
  const known = new Set(header.operations.map((operation) => operation.id)); if (known.size !== header.operations.length) throw new Error('Two operations share one id.');
  const clean = <T extends { n: number; t: number | null }>(items: T[], stream: string): T[] => {
    const kept: T[] = [];
    for (const item of items) {
      const last = kept.at(-1);
      if (last && item.n <= last.n) continue;
      const missing = item.n - (last ? last.n + 1 : 0);
      if (missing > 0) gaps.push({ stream, count: missing, from: last?.t ?? null, to: item.t });
      kept.push(item);
    }
    return kept;
  };
  const motion = clean(raw.motion, 'motion');
  if (motion.some((sample) => !known.has(sample.op))) throw new Error('A position belongs to an unknown operation.');
  const readings = header.sensors.flatMap((sensor) => clean(raw.readings.filter((reading) => reading.id === sensor.id), sensor.id));
  const instructions = clean(raw.instructions, 'instructions');
  // Most instructions have no time of their own, so their gaps are placed between the nearest anchors.
  for (const gap of gaps.filter((item) => item.stream === 'instructions')) gaps.splice(gaps.indexOf(gap), 1);
  for (let at = 0, anchor: number | null = null, open: Gap[] = []; at < instructions.length; at += 1) {
    const item = instructions[at]!; const missing = item.n - (at ? instructions[at - 1]!.n + 1 : 0);
    if (missing > 0) { const gap = { stream: 'instructions', count: missing, from: anchor, to: null }; gaps.push(gap); open.push(gap); }
    if (item.t !== null) { anchor = item.t; for (const gap of open) gap.to = item.t; open = []; }
  }
  for (let at = 1; at < motion.length; at += 1) {
    const [a, b] = [motion[at - 1]!, motion[at]!]; const byMs = b.t - a.t - (b.n - a.n) * header.periodMs;
    if (Math.abs(byMs) > header.periodMs / 2) slips.push({ from: Math.min(a.t, b.t) - header.periodMs, to: Math.max(a.t, b.t) + header.periodMs, byMs });
  }
  const ranges = new Map<string, { op: string; from: number; to: number }>();
  for (const { op, t } of motion) { const span = ranges.get(op); if (span) { span.from = Math.min(span.from, t); span.to = Math.max(span.to, t + header.periodMs); } else ranges.set(op, { op, from: t, to: t + header.periodMs }); }
  const before = new Int32Array(instructions.length).fill(-1); const after = new Int32Array(instructions.length).fill(-1);
  for (let at = 0, anchor = -1; at < instructions.length; at += 1) { if (at && instructions[at]!.n !== instructions[at - 1]!.n + 1) anchor = -1; if (instructions[at]!.t !== null) anchor = at; before[at] = anchor; }
  for (let at = instructions.length - 1, anchor = -1; at >= 0; at -= 1) { if (at < instructions.length - 1 && instructions[at]!.n !== instructions[at + 1]!.n - 1) anchor = -1; if (instructions[at]!.t !== null) anchor = at; after[at] = anchor; }
  return { ...raw, motion, readings, instructions, pictures: clean(raw.pictures, 'pictures'), spans: [...ranges.values()], gaps, slips, before, after };
}

/** The one operation at a time, or '' when there is none or a clock slip makes it ambiguous. */
export function operationAt(trace: Trace, t: number): string { const found = trace.spans.filter((span) => t >= span.from && t < span.to); return found.length === 1 ? found[0]!.op : ''; }
const doubtful = (trace: Trace, t: number) => trace.slips.some((slip) => t >= slip.from && t <= slip.to);

export type InstructionRow = Instruction & { index: number; link: Link; from: number | null; to: number | null; op: string };
/** How an instruction relates to time: its own timestamp, between two timestamps, or only its place in the sequence. */
export function instructionRow(trace: Trace, at: number): InstructionRow {
  const item = trace.instructions[at]!; const [a, b] = [trace.instructions[trace.before[at]!], trace.instructions[trace.after[at]!]];
  if (!a || !b) return { ...item, index: at, link: 'unresolved', from: null, to: null, op: '' };
  const [from, to] = [Math.min(a.t!, b.t!), Math.max(a.t!, b.t!)]; const op = operationAt(trace, from);
  return { ...item, index: at, link: item.t !== null && !doubtful(trace, from) ? 'observed' : 'inferred', from, to, op: op === operationAt(trace, to) ? op : '' };
}

/** `run` is the log's key: the same operation or address in another log is another thing. */
export type TraceQuery = { run: string; from: number | null; to: number | null; operationId: string; elementId: string; pcFrom: string; pcTo: string; offset: number; limit: number; find?: number | null };
export type TraceAnswer = { query: TraceQuery; rows: InstructionRow[]; total: number; /** Place of the instruction asked for with `find`, or -1. */ position: number; /** Only the first part of the asked time range was searched. */ cut: boolean; /** The log itself is incomplete. */ partial: boolean };

export function queryTrace(trace: Trace, query: TraceQuery): TraceAnswer {
  if (query.run !== trace.key) throw new Error('This question is about another log.');
  const elementOf = new Map(trace.header.operations.map((operation) => [operation.id, operation.elementId]));
  const [low, high] = [query.pcFrom ? BigInt(query.pcFrom) : null, query.pcTo ? BigInt(query.pcTo) : null];
  const cut = query.from !== null && query.to !== null && query.to - query.from > traceLimits.rangeMs; const to = cut ? query.from! + traceLimits.rangeMs : query.to;
  const limit = Math.max(0, Math.min(traceLimits.rows, query.limit)); const rows: InstructionRow[] = []; let total = 0; let position = -1;
  for (let at = 0; at < trace.instructions.length; at += 1) {
    if (low !== null) { const pc = BigInt(trace.instructions[at]!.pc); if (pc < low || (high === null ? pc !== low : pc >= high)) continue; }
    const row = instructionRow(trace, at);
    if (query.from !== null && (row.to === null || row.to < query.from)) continue;
    if (to !== null && (row.from === null || row.from > to)) continue;
    if (query.operationId && row.op !== query.operationId) continue;
    if (query.elementId && (!row.op || elementOf.get(row.op) !== query.elementId)) continue;
    if (total >= query.offset && rows.length < limit) rows.push(row);
    if (at === query.find) position = total;
    total += 1;
  }
  return { query, rows, total, position, cut, partial: Boolean(trace.partial) };
}

/** Shows only the answer to the newest question of one view. Earlier questions are aborted and their answers dropped. */
export class LatestQuery {
  private turn = 0; private abort?: AbortController;
  constructor(private ask: (query: TraceQuery, signal: AbortSignal) => Promise<TraceAnswer>, private show: (answer: TraceAnswer) => void, private fail: (message: string) => void = () => undefined) {}
  async send(query: TraceQuery) {
    const turn = this.turn += 1; this.abort?.abort(); const abort = this.abort = new AbortController();
    try { const answer = await this.ask(query, abort.signal); if (turn === this.turn && answer.query.run === query.run) this.show(answer); } catch (cause) { if (turn === this.turn) this.fail(cause instanceof Error ? cause.message : String(cause)); }
  }
  stop() { this.turn += 1; this.abort?.abort(); }
}

export type Listing = {
  key: string; name: string; buildId: string; madeUp: boolean; functions: Array<{ name: string; from: string; to: string }>;
  instructions: Map<string, { bytes: string; text: string; source: string }>; sources: Record<string, string[]>;
};
export async function parseListing(source: string): Promise<Listing> {
  let value: unknown; try { value = JSON.parse(source); } catch { throw new Error('This file is not valid JSON.'); }
  const item = object(value, 'listing'); if (item.kind !== 'astra-listing' || item.version !== 1) throw new Error('This is not a listing.');
  return {
    key: await digest(source), name: text(item.name, 'name'), buildId: text(item.buildId, 'build id'), madeUp: item.madeUp === true,
    functions: list(item.functions, 'functions', 100_000).map((entry) => { const fn = object(entry, 'function'); return { name: text(fn.name, 'function'), from: pcText(fn.from), to: pcText(fn.to) }; }),
    instructions: new Map(list(item.instructions, 'instructions', 500_000).map((entry) => { const line = object(entry, 'instruction'); return [pcText(line.pc), { bytes: text(line.bytes, 'opcode'), text: text(line.text, 'instruction'), source: line.source === undefined ? '' : text(line.source, 'source') }]; })),
    sources: Object.fromEntries(Object.entries(object(item.sources, 'sources')).map(([name, lines]) => [name, list(lines, 'source', 100_000).map((line) => text(line, 'source', 5000))])),
  };
}
export type SymbolState = 'none' | 'mismatch' | 'stripped' | 'ok';
/** A listing of another build says nothing about this run, even where the addresses exist in both. */
export const symbolState = (trace: Trace, listing: Listing | undefined): SymbolState => !listing ? 'none' : listing.buildId !== trace.header.buildId ? 'mismatch' : listing.functions.length ? 'ok' : 'stripped';
export function describePc(trace: Trace, listing: Listing | undefined, pc: string) {
  const state = symbolState(trace, listing); if (!listing || state === 'none' || state === 'mismatch') return null;
  const at = BigInt(pc); const line = listing.instructions.get(pc); const source = line?.source ?? ''; const [file, row] = source.split(':');
  return { fn: listing.functions.find((item) => at >= BigInt(item.from) && at < BigInt(item.to))?.name ?? '', bytes: line?.bytes ?? '', text: line?.text ?? '', source, code: file && row ? (Object.hasOwn(listing.sources, file) ? listing.sources[file]![Number(row) - 1] ?? null : null) : null };
}

/** What one view looks at. It belongs to the screen, never to the machine. */
export type TraceView = { run: string; listing: string; from: number | null; to: number | null; operationId: string; elementId: string; time: number; instruction: number | null; filter: string };
export const newView = (trace: Trace, listing = ''): TraceView => ({ run: trace.key, listing, from: null, to: null, operationId: '', elementId: '', time: 0, instruction: null, filter: '' });
export const extent = (trace: Trace) => { let from = Infinity; let to = -Infinity; for (const { t } of trace.motion) { if (t < from) from = t; if (t > to) to = t; } return from <= to ? { from, to } : { from: 0, to: 0 }; };

export function selectOperation(trace: Trace, view: TraceView, operationId: string): TraceView {
  const operation = trace.header.operations.find((item) => item.id === operationId); const span = trace.spans.find((item) => item.op === operationId);
  return operation ? { ...view, operationId, elementId: operation.elementId, from: span?.from ?? null, to: span ? span.to - trace.header.periodMs : null, time: span?.from ?? view.time, instruction: null } : view;
}
/** Every operation on one part of the drawing. With only one, that operation. */
export function selectElement(trace: Trace, view: TraceView, elementId: string): TraceView {
  const found = trace.header.operations.filter((item) => item.elementId === elementId);
  if (found.length === 1) return selectOperation(trace, view, found[0]!.id);
  const spans = trace.spans.filter((span) => found.some((item) => item.id === span.op));
  return found.length ? { ...view, operationId: '', elementId, from: spans.length ? Math.min(...spans.map((span) => span.from)) : null, to: spans.length ? Math.max(...spans.map((span) => span.to)) - trace.header.periodMs : null, time: spans[0]?.from ?? view.time, instruction: null } : view;
}
/** From an instruction back to the drawing. Without a time it selects the instruction alone. */
export function selectInstruction(trace: Trace, view: TraceView, at: number): TraceView {
  const row = instructionRow(trace, at); const operation = trace.header.operations.find((item) => item.id === row.op);
  if (row.from === null) return { ...view, instruction: at };
  const moved = operation && row.op !== view.operationId ? selectOperation(trace, view, row.op) : view;
  return { ...moved, time: row.from, instruction: at };
}
/** The last instruction with a timestamp up to a time. */
export function anchorAt(trace: Trace, t: number): number | null {
  let best: number | null = null;
  trace.instructions.forEach((item, at) => { if (item.t !== null && item.t <= t && t - item.t < trace.header.periodMs && (best === null || item.t >= trace.instructions[best]!.t!)) best = at; });
  return best;
}
/** The operation measured or planned nearest to a place in the drawing. */
export function operationNear(trace: Trace, place: Point, within: number): { operationId: string; time: number | null } | null {
  const at = { x: place.x * trace.header.mmPerUnit, y: place.y * trace.header.mmPerUnit }; let best = within * trace.header.mmPerUnit; let found: { operationId: string; time: number | null } | null = null;
  const draws = new Set(trace.header.operations.filter((operation) => operation.elementId).map((operation) => operation.id));
  for (const sample of trace.motion) { const away = Math.hypot(sample.x - at.x, sample.y - at.y) + (draws.has(sample.op) ? 0 : within * trace.header.mmPerUnit / 3); if (away < best) { best = away; found = { operationId: sample.op, time: sample.t }; } }
  // The plan answers only for places the machine never came near.
  if (!found) for (const operation of trace.header.operations) { const away = distanceTo(operation.plan, at); if (away < best) { best = away; found = { operationId: operation.id, time: null }; } }
  return found;
}

function distanceTo(plan: Point[], point: Point): number {
  let best = Infinity;
  for (let at = 0; at < plan.length; at += 1) { const [a, b] = [plan[Math.max(0, at - 1)]!, plan[at]!]; const [dx, dy] = [b.x - a.x, b.y - a.y]; const share = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1))); best = Math.min(best, Math.hypot(point.x - a.x - dx * share, point.y - a.y - dy * share)); }
  return best;
}

export function selectedMotion(trace: Trace, view: TraceView): Motion[] {
  const ops = new Set(trace.header.operations.filter((item) => view.operationId ? item.id === view.operationId : !view.elementId || item.elementId === view.elementId).map((item) => item.id));
  return trace.motion.filter((sample) => ops.has(sample.op) && (view.from === null || sample.t >= view.from) && (view.to === null || sample.t <= view.to));
}
/** Numbers for the selected stretch. Lost positions add no distance and are counted instead. */
export function summarize(trace: Trace, view: TraceView) {
  const samples = selectedMotion(trace, view); const plans = new Map(trace.header.operations.map((item) => [item.id, item.plan]));
  let distance = 0; let lost = 0; let deviation = 0;
  samples.forEach((sample, at) => { const last = samples[at - 1]; deviation = Math.max(deviation, distanceTo(plans.get(sample.op)!, sample)); if (!last || last.op !== sample.op) return; if (sample.n === last.n + 1) distance += Math.hypot(sample.x - last.x, sample.y - last.y); else lost += sample.n - last.n - 1; });
  const readings = trace.readings.filter((item) => samples.length && item.t >= samples[0]!.t && item.t <= samples.at(-1)!.t);
  return { samples: samples.length, durationMs: samples.length ? (samples.at(-1)!.n - samples[0]!.n) * trace.header.periodMs : 0, distance, lost, deviation: samples.length ? deviation : null, noReading: readings.filter((item) => item.value === null).length };
}

/** The position and readings at a time. `certain` is false in a gap or where the clock slipped. */
export function momentAt(trace: Trace, t: number) {
  let sample: Motion | undefined; for (const item of trace.motion) if (item.t <= t && (!sample || item.t >= sample.t)) sample = item;
  const near = (clock: string, at: number) => { const found = trace.header.clocks.find((item) => item.id === clock); return !found || found.offsetMs === null ? null : { t: at - found.offsetMs, error: found.errorMs }; };
  const readings = trace.header.sensors.map((sensor) => { let best: Reading | undefined; for (const item of trace.readings) { const at = item.id === sensor.id ? near(sensor.clock, item.t) : null; if (at && at.t <= t && t - at.t < trace.header.periodMs) best = item; } return { sensor, reading: best ?? null }; });
  let picture: { item: Picture; t: number; error: number } | null = null; for (const item of trace.pictures) { const at = near(item.clock, item.t); if (at && at.t <= t && (!picture || at.t > picture.t)) picture = { item, ...at }; }
  return { sample: sample ?? null, certain: Boolean(sample) && t - sample!.t < trace.header.periodMs && !doubtful(trace, t), readings, picture, untimed: trace.pictures.filter((item) => !near(item.clock, item.t)).length };
}

/** At most `max` items, always with the last, so a long log is never drawn in full. */
export const thin = <T,>(items: readonly T[], max: number): T[] => { const step = Math.ceil(items.length / max); return step <= 1 ? [...items] : items.filter((_, at) => at % step === 0 || at === items.length - 1); };
/** Measured lines without a line across lost positions. */
export function strokes(samples: readonly Motion[], max = 8000): Motion[][] {
  const lines: Motion[][] = [];
  samples.forEach((sample, at) => { const last = samples[at - 1]; if (last && sample.n === last.n + 1 && last.op === sample.op) lines.at(-1)!.push(sample); else lines.push(last && sample.n === last.n + 1 ? [last, sample] : [sample]); });
  // Corners stay: a point goes only when it lies within the tolerance of the line that replaces it.
  for (let tolerance = 0.02; ; tolerance *= 2) { const drawn = lines.map((line) => simplify(line, tolerance)); if (tolerance > 100 || drawn.reduce((sum, line) => sum + line.length, 0) <= Math.max(max, lines.length * 2)) return drawn; }
}
function simplify(line: Motion[], tolerance: number): Motion[] {
  if (line.length < 3) return line;
  const keep = new Uint8Array(line.length); keep[0] = keep[line.length - 1] = 1; const open: Array<[number, number]> = [[0, line.length - 1]];
  while (open.length) {
    const [from, to] = open.pop()!; let far = tolerance; let at = -1;
    for (let index = from + 1; index < to; index += 1) { const away = distanceTo([line[from]!, line[to]!], line[index]!); if (away > far) { far = away; at = index; } }
    if (at > 0) { keep[at] = 1; open.push([from, at], [at, to]); }
  }
  return line.filter((_, index) => keep[index]);
}
/** Stretches of one function between time anchors, at most `max`. Addresses stay raw when no name is known. */
export function functionSpans(trace: Trace, listing: Listing | undefined, max = 300) {
  const spans: Array<{ name: string; pc: string; from: number; to: number }> = []; const names = new Map<string, string>(); const whole = extent(trace); const least = (whole.to - whole.from) / max; const lost = trace.gaps.filter((gap) => gap.stream === 'instructions');
  for (let at = 0; at < trace.instructions.length; at += 1) {
    const item = trace.instructions[at]!; if (item.t === null) continue;
    let name = names.get(item.pc); if (name === undefined) names.set(item.pc, name = describePc(trace, listing, item.pc)?.fn ?? '');
    const last = spans.at(-1); const same = last && (name ? last.name === name : last.pc === item.pc);
    // Nothing is known between two anchors with lost records between them.
    const joined = same && !lost.some((gap) => gap.from !== null && last.from <= gap.from && item.t! >= (gap.to ?? Infinity) && last.to > gap.from);
    if (joined || (last && spans.length > max && item.t - last.from < least)) last!.to = Math.max(last!.to, item.t + trace.header.periodMs); else spans.push({ name, pc: item.pc, from: item.t, to: item.t + trace.header.periodMs });
  }
  return spans;
}

/** The comparison as a file. Logs are named by digest and stay where they are. */
export function writeView(views: Array<{ trace: Trace; view: TraceView; listing: Listing | undefined }>): string {
  if (views.some(({ trace }) => !trace.digest)) throw new Error('A partly read log can’t be saved in a view.');
  return JSON.stringify({ kind: 'astra-trace-view', version: 1, views: views.map(({ trace, view, listing }) => ({ manifest: { runId: trace.header.runId, name: trace.header.name, digest: trace.digest, versions: trace.header.versions, buildId: trace.header.buildId }, listing: listing ? { name: listing.name, digest: listing.key } : null, view })) }, null, 1);
}
export type SavedView = { name: string; digest: string; listing: { name: string; digest: string } | null; view: TraceView };
export function readView(source: string): SavedView[] {
  let value: unknown; try { value = JSON.parse(source); } catch { throw new Error('This file is not valid JSON.'); }
  const file = object(value, 'view'); if (file.kind !== 'astra-trace-view' || file.version !== 1) throw new Error('This is not a saved view.');
  return list(file.views, 'views', 2).map((entry) => {
    const item = object(entry, 'view'); const manifest = object(item.manifest, 'run'); const view = object(item.view, 'view'); const listing = item.listing === null ? null : object(item.listing, 'listing'); const hash = text(manifest.digest, 'digest'); const time = (part: unknown) => part === null ? null : number(part, 'time');
    if (view.run !== hash) throw new Error('A view points at another log.');
    return { name: text(manifest.name, 'name'), digest: hash, listing: listing && { name: text(listing.name, 'listing'), digest: text(listing.digest, 'digest') }, view: { run: hash, listing: text(view.listing, 'listing'), from: time(view.from), to: time(view.to), operationId: text(view.operationId, 'operation'), elementId: text(view.elementId, 'element'), time: number(view.time, 'time'), instruction: time(view.instruction), filter: text(view.filter, 'filter') } };
  });
}

/** An address, an address range or a function name as a range of addresses. Null: this filter matches nothing known. */
export function filterRange(trace: Trace, listing: Listing | undefined, filter: string): { pcFrom: string; pcTo: string } | null {
  const wanted = filter.trim(); if (!wanted) return { pcFrom: '', pcTo: '' };
  if (/^(0x)?[\da-f]{6,16}$/iu.test(wanted)) return { pcFrom: `0x${wanted.toLowerCase().replace(/^0x/u, '')}`, pcTo: '' };
  const fn = symbolState(trace, listing) === 'ok' ? listing!.functions.find((item) => item.name === wanted) : undefined; return fn ? { pcFrom: fn.from, pcTo: fn.to } : null;
}
