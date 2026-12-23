import { digest } from '../runs/runs';

/** `hardware` and `virtual` were timed. `static` was predicted from the instructions and never timed anything. */
export type Method = 'hardware' | 'virtual' | 'static';
export type Conditions = { cpu: string; isa: string; compiler: string; flags: string; build: string; runtime: string; numeric: string; repetitions: number; tolerance: number; errorUnit: string };
export type UnitRef = { id: string; label: string; kernel: string; elementIds: string[]; offset: number; length: number; digest: string };
/**
 * First line of a report file. Each later line is one work unit; `units` says where it is, counted in bytes from the
 * end of this line, so any part of a large file can be read and checked by itself.
 */
export type ReportHeader = {
  kind: 'astra-performance-report'; version: 1; name: string; fake: boolean; method: Method; timeUnit: 'ns';
  implementation: { name: string; revision: string }; conditions: Conditions;
  input: { name: string; digest: string }; source: { tool: string; reference: string; digest: string };
  units: UnitRef[];
};
export type WorkUnit = {
  id: string;
  /** `element`: timed by itself. `batch`: one time for all its elements. `estimated`: the elements were inferred, see `mappingMethod`. */
  mapping: 'element' | 'batch' | 'estimated'; mappingMethod: string;
  times: number[] | null; failures: number; codeBytes: number | null;
  error: { max: number; mean: number } | null; outputDigest: string;
  fn: string; code: Array<{ address: string; text: string }>;
  /** Static analysis for `cpu`. No cycles: the tool has no model of it. */
  analysis: { tool: string; cpu: string; cycles: number | null } | null;
};
export type Entry = { key: string; header: ReportHeader; units: Readonly<Record<string, WorkUnit>>; loading: ReadonlySet<string>; failed: Readonly<Record<string, 'damaged' | 'unreachable'>> };

export const reportLimits = { headerBytes: 16_000_000, units: 50_000, chunkBytes: 512_000, fileBytes: 20_000_000, reports: 20 } as const;

const text = (value: unknown, name: string, max = 500) => { if (typeof value !== 'string' || value.length > max) throw new Error(`The report has no valid ${name}.`); return value; };
const amount = (value: unknown, name: string) => { if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`The report has no valid ${name}.`); return value; };
const whole = (value: unknown, name: string) => { if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`The report has no valid ${name}.`); return value as number; };
const oneOf = <T extends string>(value: unknown, options: readonly T[], name: string): T => { if (!options.includes(value as T)) throw new Error(`The report has no valid ${name}.`); return value as T; };
const record = (value: unknown, name: string) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The report has no valid ${name}.`); return value as Record<string, unknown>; };
const list = <T>(value: unknown, name: string, max: number, parse: (item: unknown) => T) => { if (!Array.isArray(value) || value.length > max) throw new Error(`The report has no valid ${name}.`); return value.map(parse); };

export function parseHeader(value: unknown): ReportHeader {
  const item = record(value, 'header');
  if (item.kind !== 'astra-performance-report') throw new Error('This is not a performance report.');
  if (item.version !== 1) throw new Error(`Version ${String(item.version)} of this report is not supported.`);
  if (item.timeUnit !== 'ns') throw new Error(`Times in ${String(item.timeUnit)} are not supported; use ns.`);
  const conditions = record(item.conditions, 'conditions'); const implementation = record(item.implementation, 'implementation'); const input = record(item.input, 'input'); const source = record(item.source, 'source');
  const condition = (name: keyof Conditions) => text(conditions[name], name);
  const taken = new Set<string>(); const ids = new Set<string>();
  const units = list(item.units, 'units', reportLimits.units, (entry) => {
    const unit = record(entry, 'unit'); const id = text(unit.id, 'unit id'); const kernel = text(unit.kernel, 'kernel');
    const elementIds = list(unit.elementIds, 'elements', 20_000, (element) => text(element, 'element'));
    if (ids.has(id)) throw new Error(`Unit ${id} appears twice.`); ids.add(id);
    for (const element of elementIds) { const place = JSON.stringify([kernel, element]); if (taken.has(place)) throw new Error(`Two units claim ${element} in ${kernel}.`); taken.add(place); }
    const length = whole(unit.length, 'length'); if (length > reportLimits.fileBytes) throw new Error(`Unit ${id} is too large.`);
    return { id, label: text(unit.label, 'label'), kernel, elementIds, offset: whole(unit.offset, 'offset'), length, digest: text(unit.digest, 'digest') };
  });
  return {
    kind: item.kind, version: 1, timeUnit: 'ns', name: text(item.name, 'name'), fake: item.fake === true, method: oneOf(item.method, ['hardware', 'virtual', 'static'], 'method'),
    implementation: { name: text(implementation.name, 'implementation'), revision: text(implementation.revision, 'revision') },
    conditions: { cpu: condition('cpu'), isa: condition('isa'), compiler: condition('compiler'), flags: condition('flags'), build: condition('build'), runtime: condition('runtime'), numeric: condition('numeric'), errorUnit: condition('errorUnit'), repetitions: whole(conditions.repetitions, 'repetitions'), tolerance: amount(conditions.tolerance, 'tolerance') },
    input: { name: text(input.name, 'input'), digest: text(input.digest, 'input digest') }, source: { tool: text(source.tool, 'tool'), reference: text(source.reference, 'reference', 2000), digest: text(source.digest, 'source digest') }, units,
  };
}
export function parseUnit(value: unknown, method: Method): WorkUnit {
  const item = record(value, 'unit'); const error = item.error === null ? null : record(item.error, 'error'); const analysis = item.analysis === null ? null : record(item.analysis, 'analysis');
  const times = item.times === null ? null : list(item.times, 'times', 1_000_000, (time) => { if (amount(time, 'time') === 0) throw new Error('A time of 0 is not a measurement.'); return time as number; });
  if (method === 'static' && times?.length) throw new Error('A static analysis can’t hold measured times.');
  return {
    id: text(item.id, 'unit id'), mapping: oneOf(item.mapping, ['element', 'batch', 'estimated'], 'mapping'), mappingMethod: text(item.mappingMethod, 'mapping method'), times: times?.length ? times : null, failures: whole(item.failures, 'failures'),
    codeBytes: item.codeBytes === null ? null : whole(item.codeBytes, 'code size'), error: error && { max: amount(error.max, 'error'), mean: amount(error.mean, 'error') }, outputDigest: text(item.outputDigest, 'output digest'), fn: text(item.fn, 'function'),
    code: list(item.code, 'code', 20_000, (line) => { const { address, text: instruction } = record(line, 'code'); return { address: text(address, 'address'), text: text(instruction, 'instruction') }; }),
    analysis: analysis && { tool: text(analysis.tool, 'tool'), cpu: text(analysis.cpu, 'cpu'), cycles: analysis.cycles === null ? null : amount(analysis.cycles, 'cycles') },
  };
}

/** Writes a report file. Runners in other languages only have to follow the same layout. */
export async function writeReport(header: Omit<ReportHeader, 'units'>, units: Array<WorkUnit & Pick<UnitRef, 'label' | 'kernel' | 'elementIds'>>): Promise<string> {
  let offset = 0; const refs: UnitRef[] = []; const lines: string[] = [];
  for (const { label, kernel, elementIds, ...unit } of units) {
    const line = JSON.stringify(unit); const length = new TextEncoder().encode(line).length;
    refs.push({ id: unit.id, label, kernel, elementIds, offset, length, digest: await digest(line) }); lines.push(line); offset += length + 1;
  }
  return `${[JSON.stringify({ ...header, units: refs }), ...lines].join('\n')}\n`;
}

/** Reads bytes `from` up to but not including `to`. May return fewer at the end of the file. */
export type ByteSource = (from: number, to: number, signal?: AbortSignal) => Promise<Uint8Array>;
export const blobSource = (blob: Blob): ByteSource => async (from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());
/** Asks a server for a range. One that ignores the request sends the whole file, which is cut here. */
export const urlSource = (url: string, get: typeof fetch = (...args) => fetch(...args)): ByteSource => async (from, to, signal) => {
  const response = await get(url, { headers: { Range: `bytes=${from}-${to - 1}` }, ...(signal ? { signal } : {}) });
  if (response.status === 416) return new Uint8Array();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (response.status !== 206) return bytes.slice(from, to);
  const start = /^bytes (\d+)-/u.exec(response.headers.get('content-range') ?? '')?.[1];
  if (start !== undefined && Number(start) !== from) throw new Error('The server sent another range.');
  return bytes.slice(0, to - from);
};

const decoder = new TextDecoder('utf-8', { fatal: true });
type Opened = { source: ByteSource; body: number; line: string };
async function readHeaderLine(source: ByteSource, signal: AbortSignal): Promise<Opened> {
  for (let size = 65_536; ; size *= 4) {
    const bytes = await source(0, size, signal); const end = bytes.indexOf(10);
    if (end >= 0) return { source, body: end + 1, line: decoder.decode(bytes.subarray(0, end)) };
    if (bytes.length < size || size >= reportLimits.headerBytes) throw new Error('This is not a performance report.');
  }
}

/** The open reports and what has been read of each. Answers are filed by report and unit, never by what is selected. */
export class ReportShelf {
  entries: readonly Entry[] = [];
  private opened = new Map<string, Opened>();
  private listeners = new Set<() => void>();
  private stop = new AbortController();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.entries;
  get(key: string) { return this.entries.find((entry) => entry.key === key); }

  /** Reads only the header. The key is its digest, so reports with the same name but other conditions stay apart. */
  async open(source: ByteSource): Promise<string | null> {
    const { signal } = this.stop;
    const opened = await readHeaderLine(source, signal);
    const header = parseHeader(JSON.parse(opened.line)); const key = await digest(opened.line);
    if (signal.aborted) return null;
    if (this.get(key)) return key;
    if (this.entries.length >= reportLimits.reports) throw new Error(`Up to ${reportLimits.reports} reports can be open.`);
    this.opened.set(key, opened);
    this.entries = [...this.entries, { key, header, units: {}, loading: new Set(), failed: {} }]; this.emit();
    return key;
  }

  /** Reads units by range. Each is checked against its digest, so a part of another version is refused. */
  async load(key: string, ids: readonly string[]) {
    const { signal } = this.stop; const entry = this.get(key); const opened = this.opened.get(key);
    if (!entry || !opened) return;
    const wanted = new Set(ids);
    const refs = entry.header.units.filter(({ id }) => wanted.has(id) && !entry.units[id] && !entry.loading.has(id)).sort((a, b) => a.offset - b.offset);
    if (!refs.length) return;
    this.change(key, (value) => ({ ...value, loading: new Set([...value.loading, ...refs.map(({ id }) => id)]) }));
    const chunks: UnitRef[][] = [];
    for (const ref of refs) { const chunk = chunks.at(-1); const last = chunk?.at(-1); if (chunk && last && ref.offset === last.offset + last.length + 1 && ref.offset + ref.length - chunk[0]!.offset <= reportLimits.chunkBytes) chunk.push(ref); else chunks.push([ref]); }
    for (const chunk of chunks) {
      const units: Record<string, WorkUnit> = {}; const failed: Record<string, 'damaged' | 'unreachable'> = {}; const start = chunk[0]!.offset; const last = chunk.at(-1)!;
      try {
        const bytes = await opened.source(opened.body + start, opened.body + last.offset + last.length, signal);
        for (const ref of chunk) {
          try {
            const line = decoder.decode(bytes.subarray(ref.offset - start, ref.offset - start + ref.length));
            const unit = await digest(line) === ref.digest ? parseUnit(JSON.parse(line), entry.header.method) : null;
            if (unit?.id === ref.id) units[ref.id] = unit; else failed[ref.id] = 'damaged';
          } catch { failed[ref.id] = 'damaged'; }
        }
      } catch { for (const { id } of chunk) failed[id] = 'unreachable'; }
      if (signal.aborted) return;
      this.change(key, (value) => {
        const done = new Set(chunk.map(({ id }) => id));
        return { ...value, units: { ...value.units, ...units }, loading: new Set([...value.loading].filter((id) => !done.has(id))), failed: { ...Object.fromEntries(Object.entries(value.failed).filter(([id]) => !done.has(id))), ...failed } };
      });
    }
  }

  /** The original text of a whole report, for saving a comparison with nothing left out. */
  async textOf(key: string): Promise<string> {
    const entry = this.get(key); const opened = this.opened.get(key);
    if (!entry || !opened) throw new Error('This report is not open.');
    const end = opened.body + Math.max(0, ...entry.header.units.map(({ offset, length }) => offset + length));
    if (end > reportLimits.fileBytes) throw new Error('This report is too large to save in one file.');
    const bytes = await opened.source(0, end, this.stop.signal);
    if (bytes.length < end) throw new Error('The report has been cut short.');
    return `${decoder.decode(bytes)}\n`;
  }
  /** Closes everything. Answers still on their way are dropped. */
  clear() { this.stop.abort(); this.stop = new AbortController(); this.opened.clear(); this.entries = []; this.emit(); }
  private change(key: string, update: (entry: Entry) => Entry) { this.entries = this.entries.map((entry) => entry.key === key ? update(entry) : entry); this.emit(); }
  private emit() { for (const listener of this.listeners) listener(); }
}

export type Reason = 'other-input' | 'unmeasured' | 'not-loaded' | 'damaged' | 'unreachable' | 'failed' | 'missing' | 'not-timed' | 'unsupported' | 'other-cpu';
export type Cell = { value: number } | { reason: Reason };
export type Layer = 'time' | 'error' | 'prediction';
export type Stats = { count: number; min: number; median: number; worst: number };
export function statsOf(times: number[] | null): Stats | null {
  if (!times?.length) return null;
  const sorted = [...times].sort((a, b) => a - b); const middle = sorted.length >> 1;
  return { count: sorted.length, min: sorted[0]!, median: sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2, worst: sorted.at(-1)! };
}
export const unitFor = (entry: Entry | undefined, kernel: string, elementId: string) => entry?.header.units.find((ref) => ref.kernel === kernel && ref.elementIds.includes(elementId));

/** One number for the drawing, or the reason there is none. A gap is never a number, so it can't be drawn as fast. */
export function cellOf(entry: Entry, ref: UnitRef | undefined, layer: Layer, inputDigest: string): Cell {
  if (entry.header.input.digest !== inputDigest) return { reason: 'other-input' };
  if (!ref) return { reason: 'unmeasured' };
  const unit = entry.units[ref.id];
  if (!unit) return { reason: entry.failed[ref.id] ?? 'not-loaded' };
  if (layer === 'prediction') return !unit.analysis ? { reason: 'missing' } : unit.analysis.cpu !== entry.header.conditions.cpu ? { reason: 'other-cpu' } : unit.analysis.cycles === null ? { reason: 'unsupported' } : { value: unit.analysis.cycles };
  if (layer === 'error') return unit.error ? { value: unit.error.max } : { reason: unit.failures && !unit.times ? 'failed' : 'missing' };
  if (entry.header.method === 'static') return { reason: 'not-timed' };
  const stats = statsOf(unit.times);
  return stats ? { value: stats.median } : { reason: unit.failures ? 'failed' : 'missing' };
}
export const exceeds = (entry: Entry, unit: WorkUnit | undefined) => Boolean(unit?.error && unit.error.max > entry.header.conditions.tolerance);

export type Block = 'same-report' | 'input' | 'method' | 'cpu' | 'isa' | 'errorUnit';
export const conditionKeys = ['cpu', 'isa', 'compiler', 'flags', 'build', 'runtime', 'numeric', 'repetitions', 'tolerance', 'errorUnit'] as const satisfies ReadonlyArray<keyof Conditions>;
/** `blocks` make the numbers incomparable. `differences` are what the comparison is about, or what may explain it; a blank counts, since nobody knows. */
export function compareConditions(a: Entry, b: Entry): { blocks: Block[]; differences: Array<keyof Conditions> } {
  const [one, two] = [a.header, b.header]; const blocks: Block[] = [];
  if (a.key === b.key) blocks.push('same-report');
  if (one.input.digest !== two.input.digest || !one.input.digest) blocks.push('input');
  if (one.method !== two.method) blocks.push('method');
  for (const key of ['cpu', 'isa', 'errorUnit'] as const) if (one.conditions[key] !== two.conditions[key] || !one.conditions[key]) blocks.push(key);
  return { blocks, differences: conditionKeys.filter((key) => one.conditions[key] !== two.conditions[key] || one.conditions[key] === '') };
}
export type Change = { median: number; worst: number; overlap: boolean } | { reason: 'conditions' | 'granularity' | 'no-value' };
/** Candidate time relative to the baseline, only when both were timed under conditions that allow it, for the same elements. */
export function changeOf(a: Entry, b: Entry, one: UnitRef | undefined, two: UnitRef | undefined): Change {
  if (compareConditions(a, b).blocks.length) return { reason: 'conditions' };
  if (!one || !two) return { reason: 'no-value' };
  if (one.elementIds.length !== two.elementIds.length || one.elementIds.some((id) => !two.elementIds.includes(id))) return { reason: 'granularity' };
  const before = statsOf(a.units[one.id]?.times ?? null); const after = statsOf(b.units[two.id]?.times ?? null);
  if (!before || !after) return { reason: 'no-value' };
  return { median: after.median / before.median - 1, worst: after.worst / before.worst - 1, overlap: after.min <= before.worst && before.min <= after.worst };
}

export type ComparisonDocument = { name: string; svg: string; reports: string[]; keys: string[]; kernel: string; elementId: string };
export function parseComparison(value: unknown): ComparisonDocument {
  const item = record(value, 'comparison');
  return { name: text(item.name, 'name'), svg: text(item.svg, 'drawing', 5_000_000), reports: list(item.reports, 'reports', 2, (report) => text(report, 'report', reportLimits.fileBytes)), keys: list(item.keys, 'reports', 2, (key) => text(key, 'digest')), kernel: text(item.kernel, 'kernel'), elementId: text(item.elementId, 'element') };
}
export const formatTime = (ns: number) => ns >= 1e6 ? `${(ns / 1e6).toPrecision(3)} ms` : ns >= 1000 ? `${(ns / 1000).toPrecision(3)} µs` : `${Number(ns.toPrecision(3))} ns`;
export const formatChange = (share: number) => `${share > 0 ? '+' : share < 0 ? '−' : '±'}${Math.abs(share * 100).toFixed(1)} %`;

/** A page of its own with the drawing, the conditions and every number, for people without this app. Every cell is text. */
export function comparisonHtml(title: string, drawing: string, tables: Array<{ title: string; rows: string[][] }>): string {
  const escape = (value: string) => value.replace(/[&<>"']/gu, (character) => `&#${character.charCodeAt(0)};`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><title>${escape(title)}</title><style>body{max-width:960px;margin:24px auto;padding:0 16px;font:14px/1.5 sans-serif;color:#3a3a36}h1,h2{font-size:16px}table{width:100%;border-collapse:collapse}td,th{padding:5px 8px;border-top:1px solid #e6e5e0;text-align:left;vertical-align:top;overflow-wrap:anywhere}.run-stage{position:relative;max-width:640px}.run-stage>div,.run-stage>div>svg,.run-overlay{position:absolute;inset:0;width:100%;height:100%}</style></head><body><h1>${escape(title)}</h1>${drawing}${tables.map((table) => `<h2>${escape(table.title)}</h2><table>${table.rows.map((row, index) => `<tr>${row.map((cell) => index ? `<td>${escape(cell)}</td>` : `<th>${escape(cell)}</th>`).join('')}</tr>`).join('')}</table>`).join('')}</body></html>`;
}
