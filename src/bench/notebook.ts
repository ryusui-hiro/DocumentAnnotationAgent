import { z } from 'zod';
import { escapeCsvCell } from '../csv';
import { digest } from '../runs/runs';
import type { ExtractionRow } from '../extractionFields';
import { parseTrial, trialLimits, type Trial, type TrialAnalysis, type TrialRange } from './measurements';
import { grasp, servo, uciCredit } from './samples';

const index = z.number().int().nonnegative();
const record = z.object({
  name: z.string().min(1).max(512),
  csv: z.string().max(trialLimits.bytes),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  condition: z.string().max(500),
});
const reference = z.object({
  fileName: z.string().max(512),
  sourceHash: z.string().max(128),
  field: z.string().max(200),
  note: z.string().max(5000).nullable().optional(),
  value: z.string().max(18000),
  sourcePageNumber: index,
  pageNumber: index,
  blockId: z.string().max(500),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  reviewStatus: z.string().max(20),
});
const settings = z
  .object({
    key: z.string().min(1).max(256),
    min: z.number().optional(),
    max: z.number().optional(),
    gapMs: z.number().positive().optional(),
    reference: reference.optional(),
    headerUnit: z.string().max(24).optional(),
  })
  .refine((r) => r.min === undefined || r.max === undefined || r.min <= r.max);
export const labels = ['observation', 'intervention', 'recovery', 'issue', 'unclear'] as const;
const marker = z.object({
  trial: z.union([z.literal(0), z.literal(1)]),
  key: z.string().max(256),
  start: index,
  end: index,
  note: z.string().max(1000),
  label: z.enum(labels),
});
const schema = z.object({
  format: z.literal('astra-bench/1'),
  runs: z.array(record).min(1).max(2),
  metric: z.string().max(256),
  settings: z.array(settings).max(66),
  notes: z.array(marker).max(1000),
  purpose: z.string().max(500),
  compare: z.boolean(),
  attribution: z.string().max(512).optional(),
});
export type BenchNote = z.infer<typeof marker>;
export type BenchReference = z.infer<typeof reference>;
export type Channel = z.infer<typeof settings>;
export type Recording = z.infer<typeof record> & { trial: Trial };
export type Book = Omit<z.infer<typeof schema>, 'runs'> & { runs: Recording[] };

export async function recording(name: string, csv: string): Promise<Recording> {
  const trial = parseTrial(csv, name);
  return { name, csv, trial, hash: await digest(csv), condition: '' };
}
export function blank(runs: Recording[]): Book {
  const shared = runs[0]?.trial.metrics.find((m) => runs.every((r) => sameMetric(runs[0].trial, r.trial, m.key)));
  if (!shared) throw new Error('No shared channel');
  return { format: 'astra-bench/1', runs, metric: shared.key, settings: [], notes: [], purpose: '', compare: false };
}
export function origin(csv: string) {
  if (servo.includes(csv)) return 'simulation';
  if (grasp.includes(csv)) return 'uci';
  return 'file';
}
export async function example(kind: 'simulation' | 'uci'): Promise<Book> {
  const sim = kind === 'simulation';
  const names = sim ? ['servo-a.csv', 'servo-b.csv'] : ['LP1 #1 · normal', 'LP1 #19 · collision'];
  const book = blank(await Promise.all((sim ? servo : grasp).map((csv, i) => recording(names[i], csv))));
  book.metric = sim ? 'current_mA' : 'Fz';
  if (sim)
    book.settings = [
      { key: 'current_mA', max: 800, gapMs: 40 },
      { key: 'angle_deg', max: 31, gapMs: 40 },
    ];
  else book.attribution = uciCredit;
  return book;
}
export function channel(book: Book): Channel {
  return book.settings.find((item) => item.key === book.metric) ?? { key: book.metric };
}
export function updateChannel(book: Book, value: Channel): Book {
  return { ...book, settings: [...book.settings.filter((item) => item.key !== value.key), value] };
}

export function snapshot(book: Book): string {
  checkReferences(book);
  const data = schema.parse(book);
  if (book.runs.some((r) => origin(r.csv) === 'uci')) data.attribution = uciCredit;
  return JSON.stringify(data, null, 2);
}
export async function readBook(json: string): Promise<Book> {
  if (json.length > 48 * 1024 * 1024) throw new Error('Notebook too large.');
  const raw = schema.parse(JSON.parse(json));
  const runs = await Promise.all(
    raw.runs.map(async (r) => {
      const hash = await digest(r.csv);
      if (hash !== r.hash) throw new Error('CSV changed.');
      return { ...r, trial: parseTrial(r.csv, r.name) };
    }),
  );
  const book = { ...raw, runs };
  checkReferences(book);
  return book;
}
function checkReferences(raw: Book) {
  const { runs } = raw;
  const has = (r: Recording | undefined, k: string) => r?.trial.metrics.some((m) => m.key === k);
  const shared = (k: string) => runs.every((r) => has(r, k));
  if (
    !shared(raw.metric) ||
    runs[0].trial.axis !== runs.at(-1)?.trial.axis ||
    new Set(raw.settings.map((s) => s.key)).size !== raw.settings.length ||
    raw.settings.some((s) => !runs.some((r) => has(r, s.key))) ||
    raw.notes.some((m) => !has(runs[m.trial], m.key) || m.start > m.end || m.end >= runs[m.trial].trial.samples.length)
  ) {
    throw new Error('Invalid notebook references.');
  }
}

export function sameMetric(a: Trial, b: Trial, key: string) {
  const left = a.metrics.find((m) => m.key === key),
    right = b.metrics.find((m) => m.key === key);
  return a.axis === b.axis && !!left && !!right && left.unit === right.unit;
}

/** Only a single, unit-bearing number is eligible. A range, inequality or a bare
 * value is deliberately left for the reader to interpret. */
export function scalar(value: string, unit: string): number | undefined {
  if (/\p{No}/u.test(value)) return;
  const m = value
    .normalize('NFKC')
    .trim()
    .match(/^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(mA|A|V|mV|rpm|°C|deg|°|N|N·m|mm|Hz)$/u);
  if (!m) return;
  const from = m[2] === '°' ? 'deg' : m[2];
  const scale =
    from === unit
      ? 1
      : (from === 'A' && unit === 'mA') || (from === 'V' && unit === 'mV')
        ? 1000
        : (from === 'mA' && unit === 'A') || (from === 'mV' && unit === 'V')
          ? 0.001
          : undefined;
  if (scale === undefined) return;
  const n = Number(m[1]) * scale;
  return Number.isFinite(n) ? Number(n.toPrecision(15)) : undefined;
}

export function convertedReference(cfg: Channel, unit: string) {
  if (!cfg.reference) return;
  const text = cfg.reference.value.trim();
  return scalar(cfg.headerUnit && /^[+-]?[0-9０-９.．]+$/u.test(text) ? text + ' ' + cfg.headerUnit : text, unit);
}

export function addComparison(book: Book, other: Recording): Book {
  const a = book.runs[0];
  const shared = a.trial.metrics.filter((m) => sameMetric(a.trial, other.trial, m.key));
  if (book.runs.length !== 1 || !shared.length) throw new Error('No shared channel');
  // Practice settings must not become the bounds of an imported recording.
  const settings = origin(a.csv) !== origin(other.csv) ? [] : book.settings;
  return {
    ...book,
    runs: [a, other],
    compare: false,
    purpose: '',
    settings,
    metric: shared.find((m) => m.key === book.metric)?.key ?? shared[0].key,
  };
}

export function referenceOf(row: ExtractionRow): BenchReference | undefined {
  if (
    row.record !== 'value' ||
    row.fieldStatus !== 'found' ||
    !row.value?.trim() ||
    row.error ||
    !row.reviewStatus ||
    row.reviewStatus === 'needs_review' ||
    !['manual', 'complete'].includes(row.pageStatus ?? '')
  )
    return;
  const parsed = reference.safeParse(row);
  return parsed.success ? parsed.data : undefined;
}
export function matchesReference(ref: BenchReference, row: ExtractionRow) {
  return (
    !!ref.sourceHash &&
    ref.sourceHash === row.sourceHash &&
    ref.pageNumber === row.pageNumber &&
    ref.blockId === row.blockId &&
    ref.field === row.field &&
    ref.value === row.value &&
    ref.note === row.note &&
    ref.reviewStatus === row.reviewStatus &&
    ref.x === row.x &&
    ref.y === row.y &&
    ref.width === row.width &&
    ref.height === row.height &&
    !!referenceOf(row)
  );
}

export function rangeOf(input: { min: string; max: string; gapMs: string }): TrialRange | null {
  const num = (v: string) => (!v.trim() ? undefined : /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()) ? Number(v) : NaN);
  const { min, max, gapMs } = { min: num(input.min), max: num(input.max), gapMs: num(input.gapMs) };
  return [min, max, gapMs].some((n) => n !== undefined && !Number.isFinite(n)) ||
    (min !== undefined && max !== undefined && min > max) ||
    (gapMs !== undefined && gapMs <= 0)
    ? null
    : { min, max, gapMs };
}

export function exportRows(book: Book, stats: TrialAnalysis[]) {
  const cfg = channel(book);
  const data: unknown[][] = [
    [
      'trial',
      'origin',
      'file',
      'csv_sha256',
      'condition',
      'signal',
      'unit',
      'min',
      'max',
      'gap_limit',
      'axis',
      'line_start',
      'line_end',
      'start',
      'end',
      'kind',
      'peak',
      'peak_line',
      'note',
      'reference',
      'page',
      'field',
      'value',
      'source_sha256',
      'attribution',
      'header_unit',
      'reference_in_signal_unit',
      'valid_count',
      'missing_count',
      'reference_x',
      'reference_y',
      'reference_width',
      'reference_height',
    ],
  ];
  book.runs.forEach(({ name, hash, trial, condition, csv }, i) => {
    const unit = trial.metrics.find((m) => m.key === book.metric)!.unit;
    const add = (from: number, to: number, kind: string, peak?: number, peakIndex?: number, note?: string) => {
      const a = trial.samples[from],
        b = trial.samples[to],
        ref = cfg.reference;
      data.push([
        i ? 'B' : 'A',
        origin(csv),
        name,
        hash,
        condition,
        book.metric,
        unit,
        cfg.min,
        cfg.max,
        cfg.gapMs,
        trial.axis ?? 'ms',
        a.line,
        b.line,
        a.timeMs,
        b.timeMs,
        kind,
        peak,
        peakIndex === undefined ? undefined : trial.samples[peakIndex].line,
        note,
        ref?.fileName,
        ref?.sourcePageNumber,
        ref?.field,
        ref?.value,
        ref?.sourceHash,
        origin(csv) === 'uci' ? uciCredit : '',
        cfg.headerUnit,
        convertedReference(cfg, unit),
        kind === 'recording' ? stats[i].count : undefined,
        kind === 'recording' ? stats[i].missing : undefined,
        ref?.x,
        ref?.y,
        ref?.width,
        ref?.height,
      ]);
    };
    add(0, trial.samples.length - 1, 'recording');
    for (const ev of stats[i].events) add(ev.start, ev.end, ev.kind, ev.peak, ev.peakIndex);
    for (const gap of stats[i].gaps) add(gap - 1, gap, 'gap');
    for (const m of book.notes)
      if (m.trial === i && m.key === book.metric) add(m.start, m.end, m.label, undefined, undefined, m.note);
  });
  return '\uFEFF' + data.map((line) => line.map(escapeCsvCell).join(',')).join('\r\n');
}
