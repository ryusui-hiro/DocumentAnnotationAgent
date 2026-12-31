/** Local numeric logs. A sample keeps the original record's physical line, even after blank lines. */
export type Metric = { key: string; unit: string };
export type Sample = { line: number; timeMs: number; values: Record<string, number | null> };
/** For recordings without a timebase, timeMs holds an ordinal and gapMs is in sample steps. */
export type Trial = { name: string; metrics: Metric[]; samples: Sample[]; axis?: 'sample' | 'ms' };
export type TrialRange = { min?: number; max?: number; gapMs?: number };
export type Excursion = { start: number; end: number; kind: 'low' | 'high'; peak: number; peakIndex: number };
export type TrialAnalysis = {
  count: number;
  missing: number;
  mean: number | null;
  min: number | null;
  max: number | null;
  gaps: number[];
  events: Excursion[];
};

export const trialLimits = { bytes: 10 * 1024 * 1024, samples: 100_000, metrics: 32, cells: 1_000_000, fieldLength: 256 } as const;
export const POSE_ANGLE_SLACK = 1e-9;
const timeKeys = new Set(['time_ms', 'time_s', 'timestamp_ms']);

function invalid(line: number, message: string): never {
  throw Object.assign(new Error(`Line ${line}: ${message}`), { line });
}

/** Bound fields and column count while scanning, before allocating an entire row or file of fields. */
function* records(text: string) {
  let start = 1;
  let line = 1;
  let cells: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    const newline = char === '\r' || char === '\n';
    if (newline) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      line++;
    }
    if (quoted) {
      if (char === undefined) invalid(start, 'Unclosed quoted field.');
      if (char !== '"') field += newline ? '\n' : char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === ',' || newline || char === undefined) {
      if (cells.length > trialLimits.metrics) invalid(start, 'Too many columns.');
      if (char === ',' || cells.length || closed || field.trim()) cells.push(field.trim());
      if (char !== ',') {
        if (cells.length) yield { line: start, cells };
        cells = [];
        start = line;
      }
      closed = false;
      field = '';
    } else if (closed) {
      if (char !== ' ' && char !== '\t') invalid(start, 'Unexpected character after quoted field.');
    } else if (char === '"') {
      if (field.trim()) invalid(start, 'Quote in an unquoted field.');
      quoted = true;
      field = '';
    } else field += char;
    if (field.length > trialLimits.fieldLength) invalid(start, 'Field too long.');
  }
}

// Underscores are also part of signal names (force_x, joint_1, motor_current).
// For an arbitrary unit use an explicit header such as "load [ozf]".
const knownUnits = new Set([
  'A',
  'mA',
  'µA',
  'μA',
  'uA',
  'V',
  'mV',
  'W',
  'kW',
  'mW',
  'Wh',
  'mAh',
  'Ω',
  'ohm',
  'Hz',
  'kHz',
  'deg',
  '°',
  'rad',
  'rpm',
  'RPM',
  'deg/s',
  'rad/s',
  'N',
  'mN',
  'Nm',
  'N·m',
  'mNm',
  'Nmm',
  'kgf',
  'mm',
  'cm',
  'm',
  'mm/s',
  'cm/s',
  'm/s',
  'm/s²',
  'm/s2',
  'g',
  'kg',
  'Pa',
  'kPa',
  'MPa',
  'bar',
  'C',
  '°C',
  '°F',
  'K',
  '%',
  's',
  'ms',
  'us',
  'µs',
]);

// C is also the symbol for coulomb, so only a temperature name makes it °C.
const temperatureName = /(?:^|[^a-z])temp(?:erature)?(?![a-z])/i;

function metric(header: string): Metric {
  if (header === 'current_A') return { key: 'current_mA', unit: 'mA' };
  const suffix = header.match(/\[([^\]]+)\]$|\(([^()]+)\)$|_([^_\s]+)$/);
  const tail = suffix?.[3] ?? '';
  const unit = header === 'rpm' ? 'rpm' : (suffix?.[1] ?? suffix?.[2] ?? (knownUnits.has(tail) ? tail : '')).trim();
  return { key: header, unit: unit === 'C' && temperatureName.test(header) ? '°C' : unit };
}

const decimal = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:[eE]([+-]?\d+))?$/;
function readNumber(text: string, line: number, column: number, scaleByThousand: boolean) {
  const parts = decimal.exec(text);
  if (!parts) invalid(line, `Expected a finite number in column ${column}.`);
  // Shift the decimal point before parsing so 1.001 s and 1001 ms compare equally.
  const value = Number(scaleByThousand ? `${parts[1]}e${Number(parts[2] ?? 0) + 3}` : text);
  if (!Number.isFinite(value)) invalid(line, `Non-finite value in column ${column}.`);
  if (value === 0 && /[1-9]/.test(parts[1])) invalid(line, `Value too small to represent in column ${column}.`);
  return value;
}

/** Check the validated decimal text, since Number() can round a fraction to an integer. */
function isIntegerText(text: string) {
  const [, mantissa, exponent = '0'] = decimal.exec(text)!;
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = whole + fraction;
  const lastNonzero = digits.search(/[1-9]0*$/);
  if (lastNonzero < 0) return true;
  const trailingZeros = digits.length - 1 - lastNonzero;
  return trailingZeros - fraction.length + Number(exponent) >= 0;
}

export function parseTrial(csv: string, name: string): Trial {
  if (csv.length > trialLimits.bytes || new TextEncoder().encode(csv).length > trialLimits.bytes) {
    throw new Error('CSV exceeds 10 MiB.');
  }
  const rows = records(csv.replace(/^\uFEFF/, ''));
  const first = rows.next();
  if (first.done) invalid(1, 'Missing CSV header.');
  const { line, cells: headers } = first.value;
  if (headers.some((header) => !header || /[\u0000-\u001f]/.test(header))) invalid(line, 'Invalid column name.');
  const ordinal = headers[0] === 'sample';
  const time = ordinal ? 0 : headers.findIndex((key) => timeKeys.has(key));
  if (headers.filter((key) => timeKeys.has(key) || key === 'sample').length !== 1 || time < 0) {
    invalid(line, 'Include exactly one time_ms, time_s or timestamp_ms column or put sample first.');
  }
  if (headers.length < 2) invalid(line, 'Include at least one measurement.');
  const columns = headers.map((key, index) => ({ index, ...metric(key) })).filter((c) => c.index !== time);
  const metrics = columns.map(({ key, unit }) => ({ key, unit }));
  const keys = new Set(metrics.map((m) => m.key));
  if (keys.size !== metrics.length) invalid(line, 'Duplicate measurement column after unit conversion.');
  const deriveError = keys.has('target_deg') && keys.has('angle_deg');
  if (deriveError) {
    if (keys.has('error_deg')) invalid(line, 'error_deg conflicts with the calculated absolute error.');
    metrics.push(metric('error_deg'));
  }

  const samples: Sample[] = [];
  for (const { line, cells } of rows) {
    if (cells.length !== headers.length) invalid(line, `Expected ${headers.length} columns.`);
    if (samples.length >= trialLimits.samples || (samples.length + 1) * cells.length > trialLimits.cells) {
      invalid(line, 'Too many samples or cells.');
    }
    const timeMs = readNumber(cells[time], line, time + 1, headers[time] === 'time_s');
    if (ordinal && (!Number.isSafeInteger(timeMs) || timeMs < 0 || !isIntegerText(cells[time])))
      invalid(line, 'Expected a non-negative integer sample index.');
    if (samples.length && timeMs <= samples[samples.length - 1].timeMs)
      invalid(line, ordinal ? 'Sample index must increase strictly.' : 'Time must increase strictly.');
    // Times increase, so a finite total span also makes every interval finite.
    if (samples.length && !Number.isFinite(timeMs - samples[0].timeMs)) invalid(line, 'Elapsed time is not finite.');
    const values = Object.fromEntries(
      columns.map(({ key, index }) => [
        key,
        !cells[index] ? null : readNumber(cells[index], line, index + 1, headers[index] === 'current_A'),
      ]),
    ) as Sample['values'];
    if (deriveError) {
      const { target_deg, angle_deg } = values;
      const error = target_deg === null || angle_deg === null ? null : Math.abs(target_deg - angle_deg);
      if (error !== null && !Number.isFinite(error)) invalid(line, 'Absolute error is not finite.');
      values.error_deg = error;
    }
    samples.push({ line, timeMs, values });
  }
  if (!samples.length) invalid(line, 'No samples following the header.');
  return { name, metrics, samples, ...(ordinal ? { axis: 'sample' as const } : {}) };
}

// Decimal inputs can lose precision before subtraction (e.g. 30.1 − 30).
// Keep the original readings and only allow for operand rounding in comparisons.
function subtractionSlack(a: number, b: number) {
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) ? 0 : Number.EPSILON * Math.max(Math.abs(a), Math.abs(b));
}

/** Neumaier summation keeps small residuals; scaling by a power of two prevents overflow. */
function sampleMean(samples: Sample[], key: string, min: number, max: number) {
  const downscale = 2 ** -32; // Enough for any JavaScript array length.
  const largest = Math.max(Math.abs(min), Math.abs(max));
  const scale = largest > Number.MAX_VALUE * downscale ? downscale : 1;
  let sum = 0;
  let correction = 0;
  let count = 0;
  for (const sample of samples) {
    const reading = sample.values[key];
    if (reading === null) continue;
    const value = reading * scale;
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
    count++;
  }
  // Final rounding must not move the mean outside the observed range.
  return Math.min(max, Math.max(min, (sum + correction) / count / scale));
}

/** Bounds are inclusive. Gaps mark the first sample after a long interval; never interpolate. */
export function analyzeTrial(trial: Trial, key: string, range: TrialRange = {}): TrialAnalysis {
  if (!trial.metrics.some((metric) => metric.key === key)) throw new Error('Unknown measurement.');
  const { min, max, gapMs } = range;
  if (
    [min, max, gapMs].some((value) => value !== undefined && !Number.isFinite(value)) ||
    (min !== undefined && max !== undefined && min > max) ||
    (gapMs !== undefined && gapMs <= 0)
  ) {
    throw new Error('Invalid bounds or gap duration.');
  }
  const result: TrialAnalysis = { count: 0, missing: 0, min: null, max: null, mean: null, gaps: [], events: [] };
  // Keep the same floating-point allowance used by the pose viewer, but
  // only for its exported angles. Ordinary sensor limits remain strict.
  const projected =
    ['angle_deg', 'signed_error_deg', 'error_deg'].includes(key) &&
    ['angle_deg', 'signed_error_deg', 'source_track', 'source_manual', 'source_astra', 'pivot_x', 'pivot_y'].every((k) =>
      trial.metrics.some((m) => m.key === k),
    );
  let active: Excursion | undefined;
  for (const [index, sample] of trial.samples.entries()) {
    if (index && gapMs !== undefined) {
      const prev = trial.samples[index - 1].timeMs;
      if (sample.timeMs - prev - gapMs > subtractionSlack(sample.timeMs, prev)) {
        result.gaps.push(index);
        active = undefined;
      }
    }
    const value = sample.values[key];
    if (value === null) {
      result.missing++;
      active = undefined;
      continue;
    }
    result.count++;
    result.min = Math.min(result.min ?? value, value);
    result.max = Math.max(result.max ?? value, value);
    const { target_deg, angle_deg } = sample.values;
    const slack = projected
      ? POSE_ANGLE_SLACK
      : key === 'error_deg' && target_deg != null && angle_deg != null
        ? subtractionSlack(target_deg, angle_deg)
        : 0;
    const kind = min !== undefined && min - value > slack ? 'low' : max !== undefined && value - max > slack ? 'high' : undefined;
    if (!kind) {
      active = undefined;
      continue;
    }
    if (!active || active.kind !== kind) {
      active = { start: index, end: index, kind, peak: value, peakIndex: index };
      result.events.push(active);
    } else {
      active.end = index;
      if (kind === 'low' ? value < active.peak : value > active.peak) {
        active.peak = value;
        active.peakIndex = index;
      }
    }
  }
  if (result.min !== null && result.max !== null) {
    result.mean = sampleMean(trial.samples, key, result.min, result.max);
  }
  return result;
}
