/**
 * Runs of a plan on something outside this screen: a fake, a simulator or a recording. A run keeps the exact input
 * and versions it started with, events are filed by run id, and anything missing or late is shown as such.
 */
export type Versions = Record<string, string>;
export type RunnerKind = 'fake' | 'simulation' | 'recorded';
export type RunManifest<Input> = {
  runId: string;
  runner: { id: string; version: string; kind: RunnerKind };
  /** Versions of the drawing, scene, calibration, firmware and so on that the input was made from. */
  versions: Versions;
  input: Input;
  inputDigest: string;
  createdAt: string;
};
export type Outcome = 'passed' | 'failed' | 'error' | 'cancelled';
export type RunEvent<Sample> = { runId: string; seq: number } & (
  | { type: 'sample'; data: Sample }
  /** `failed`: the run worked and the task did not. `error`: the run itself broke. */
  | { type: 'finished'; outcome: Outcome; reason?: string }
);
/** `sent`: not confirmed by the runner. `disconnected`: the result is not known, which is neither success nor failure. */
export type RunStatus = 'queued' | 'sent' | 'running' | 'cancelling' | 'disconnected' | Outcome;
export type RunRecord<Input, Sample> = {
  manifest: RunManifest<Input>;
  status: RunStatus;
  reason: string;
  samples: Array<{ seq: number; data: Sample }>;
  nextSeq: number;
  /** Sequence numbers that never arrived. A finished run with gaps is a partial result. */
  missing: number[];
};

export const runLimits = { samples: 200_000, gap: 10_000, runs: 500, fileCharacters: 50_000_000 } as const;
const finals: ReadonlySet<RunStatus> = new Set(['passed', 'failed', 'error', 'cancelled']);
export const isFinished = (record: { status: RunStatus }) => finals.has(record.status);
export const isPartial = (record: RunRecord<unknown, unknown>) => record.missing.length > 0 || !isFinished(record);

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, stable(item)]));
  return value;
}
/** Same content, same digest, whatever the key order. */
export async function digest(value: unknown): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(stable(value)))));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function newRecord<Input, Sample>(manifest: RunManifest<Input>): RunRecord<Input, Sample> {
  return { manifest, status: 'queued', reason: '', samples: [], nextSeq: 0, missing: [] };
}

/** Files one event. Another run's events, repeats and anything after the end change nothing; a late event fills its gap. */
export function receive<Input, Sample>(record: RunRecord<Input, Sample>, event: RunEvent<Sample>): RunRecord<Input, Sample> {
  if (event.runId !== record.manifest.runId || !Number.isInteger(event.seq) || event.seq < 0) return record;
  const late = event.seq < record.nextSeq;
  if (late ? !record.missing.includes(event.seq) : isFinished(record)) return record;
  if (event.seq - record.nextSeq > runLimits.gap || record.samples.length >= runLimits.samples) return { ...record, status: 'error', reason: 'The runner sent more than this screen accepts.' };
  const missing = late ? record.missing.filter((seq) => seq !== event.seq)
    : [...record.missing, ...Array.from({ length: event.seq - record.nextSeq }, (_, index) => record.nextSeq + index)];
  const next = { ...record, missing, nextSeq: Math.max(record.nextSeq, event.seq + 1) };
  if (event.type === 'finished') return { ...next, status: event.outcome, reason: event.reason ?? '' };
  const item = { seq: event.seq, data: event.data };
  const samples = late ? [...record.samples, item].sort((a, b) => a.seq - b.seq) : [...record.samples, item];
  return { ...next, samples, status: isFinished(record) || record.status === 'cancelling' ? record.status : 'running', reason: isFinished(record) ? record.reason : '' };
}

export type RunListener<Sample> = { event: (event: RunEvent<Sample>) => void; closed: (reason: string) => void };
/** An adapter to whatever executes the input. `start` with a known run id must reattach instead of running twice. */
export interface Runner<Input, Sample> {
  readonly id: string;
  readonly version: string;
  readonly kind: RunnerKind;
  /** Reasons this input can't run here, such as an unsupported device. Empty: it can. */
  check?(input: Input): string[];
  start(manifest: RunManifest<Input>, listener: RunListener<Sample>): () => void;
  /** Resumes listening at `fromSeq`. Null: the runner does not know this run, so it never started there. */
  attach(runId: string, fromSeq: number, listener: RunListener<Sample>): (() => void) | null;
  cancel(runId: string): void;
}

/** Keeps every run of one screen and its connection to the runner. Views subscribe and dispose it on unmount. */
export class RunBook<Input, Sample> {
  records: ReadonlyArray<RunRecord<Input, Sample>> = [];
  private closers = new Map<string, () => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private pending = new Set<string>();
  constructor(readonly runner: Runner<Input, Sample>, private options: { parallel?: number; silenceMs?: number } = {}) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.records;
  get(runId: string) { return this.records.find((record) => record.manifest.runId === runId); }

  /** Starts a run, or returns the one that already has this id. The input is copied, so later edits can't reach it. */
  async start(input: Input, versions: Versions, runId: string = crypto.randomUUID()): Promise<RunRecord<Input, Sample>> {
    const known = this.get(runId);
    if (known) return known;
    if (this.pending.has(runId)) throw new Error('This run is already starting.');
    if (this.records.length + this.pending.size >= runLimits.runs) throw new Error(`Up to ${runLimits.runs} runs fit in one file.`);
    const problems = this.runner.check?.(input) ?? [];
    if (problems.length) throw new Error(problems.join(' '));
    this.pending.add(runId);
    try {
      const copy = structuredClone(input);
      const { id, version, kind } = this.runner;
      const record = newRecord<Input, Sample>({ runId, runner: { id, version, kind }, versions: { ...versions }, input: copy, inputDigest: await digest(copy), createdAt: new Date().toISOString() });
      this.records = [...this.records, record];
    } finally { this.pending.delete(runId); }
    this.pump(); this.emit();
    return this.get(runId)!;
  }

  /** Asks the runner to stop. The run counts as cancelled only when the runner says so. */
  cancel(runId: string) {
    const record = this.get(runId);
    if (!record || isFinished(record)) return;
    if (record.status === 'queued') this.set(runId, { ...record, status: 'cancelled' });
    else { this.set(runId, { ...record, status: 'cancelling' }); this.runner.cancel(runId); }
    this.pump(); this.emit();
  }

  /** Picks up the same run after a lost connection. It never starts a new one. */
  reconnect(runId: string) {
    const record = this.get(runId);
    if (!record || (isFinished(record) && !record.missing.length)) return;
    this.release(runId);
    const close = this.runner.attach(runId, record.missing[0] ?? record.nextSeq, this.listen(runId));
    const now = this.get(runId)!;
    if (close) { if (!isFinished(now) || now.missing.length) this.closers.set(runId, close); else close(); } else this.set(runId, { ...record, status: isFinished(record) ? record.status : 'disconnected', reason: 'The runner has no record of this run.' });
    this.emit();
  }

  /** Sends the same run again under its own id, for one that may never have arrived. A runner that has it reattaches. */
  resend(runId: string) {
    const record = this.get(runId);
    if (record?.status !== 'disconnected') return;
    this.release(runId); this.set(runId, { ...record, status: 'queued', reason: '' });
    this.pump(); this.emit();
  }

  /** Shows runs from a file. They are history: nothing is started, and unfinished ones have an unknown result. */
  restore(records: Array<RunRecord<Input, Sample>>) {
    this.dispose();
    this.records = records.map((record) => isFinished(record) ? record : { ...record, status: 'disconnected' });
    this.emit();
  }

  /** Stops listening. Runs on the runner's side go on. */
  dispose() { for (const runId of [...this.closers.keys(), ...this.timers.keys()]) this.release(runId); }

  private listen(runId: string): RunListener<Sample> {
    this.watch(runId);
    return {
      event: (event) => {
        const record = this.get(runId);
        if (!record || event.runId !== runId) return;
        const next = receive(record, event);
        if (next === record) return;
        this.set(runId, next);
        if (isFinished(next) && (!isFinished(record) || !next.missing.length)) { this.release(runId); this.pump(); } else if (!isFinished(next)) this.watch(runId);
        this.emit();
      },
      closed: (reason) => this.lose(runId, reason),
    };
  }
  private lose(runId: string, reason: string) {
    const record = this.get(runId);
    this.release(runId);
    if (record && !isFinished(record)) { this.set(runId, { ...record, status: 'disconnected', reason }); this.pump(); this.emit(); }
  }
  private watch(runId: string) {
    clearTimeout(this.timers.get(runId));
    if (this.options.silenceMs) this.timers.set(runId, setTimeout(() => this.lose(runId, 'The runner stopped answering.'), this.options.silenceMs));
  }
  private release(runId: string) { clearTimeout(this.timers.get(runId)); this.timers.delete(runId); this.closers.get(runId)?.(); this.closers.delete(runId); }
  private pump() {
    const active = this.records.filter((record) => ['sent', 'running', 'cancelling'].includes(record.status)).length;
    for (const { manifest } of this.records.filter((record) => record.status === 'queued').slice(0, Math.max(0, (this.options.parallel ?? 2) - active))) {
      this.set(manifest.runId, { ...this.get(manifest.runId)!, status: 'sent' });
      const close = this.runner.start(structuredClone(manifest), this.listen(manifest.runId));
      if (isFinished(this.get(manifest.runId)!)) close(); else this.closers.set(manifest.runId, close);
    }
  }
  private set(runId: string, record: RunRecord<Input, Sample>) { this.records = this.records.map((item) => item.manifest.runId === runId ? record : item); }
  private emit() { for (const listener of this.listeners) listener(); }
}

export type FakeResult<Sample> = { samples: Sample[]; outcome: Outcome; reason?: string };
/** Faults a test or a demo can ask for: `drop` never sends a number, `loseAfter` cuts the first connection, `silent` never finishes. */
export type FakeFaults = { drop?: number[]; duplicate?: boolean; loseAfter?: number; silent?: boolean };

/** A deterministic runner in this tab. It keeps its own log per run id, as a real one would, so reconnecting works. */
export function createFakeRunner<Input, Sample>(options: { id: string; version: string; kind?: RunnerKind; simulate: (input: Input) => FakeResult<Sample>; check?: (input: Input) => string[]; stepMs?: number; faults?: (input: Input) => FakeFaults }): Runner<Input, Sample> & { started: string[] } {
  type Job = { log: Array<RunEvent<Sample>>; at: number; faults: FakeFaults; cancelled: boolean; lost: boolean };
  const jobs = new Map<string, Job>();
  const started: string[] = [];
  const stream = (runId: string, job: Job, from: number, listener: RunListener<Sample>) => {
    let position = from; let timer: ReturnType<typeof setTimeout>; let open = true;
    const step = () => {
      if (!open) return;
      if (job.cancelled && job.log.at(-1)!.type === 'finished' && position < job.log.length - 1 && position >= job.at) { job.log.length = position; job.log.push({ runId, seq: position, type: 'finished', outcome: 'cancelled' }); }
      const event = job.log[position];
      if (!event || (job.faults.silent && event.type === 'finished' && !job.cancelled)) return;
      if (job.faults.loseAfter === position && !job.lost) { job.lost = true; open = false; listener.closed('The connection was lost.'); return; }
      position += 1; job.at = Math.max(job.at, position);
      if (!job.faults.drop?.includes(event.seq)) { listener.event(structuredClone(event)); if (job.faults.duplicate) listener.event(structuredClone(event)); }
      timer = setTimeout(step, options.stepMs ?? 0);
    };
    timer = setTimeout(step, options.stepMs ?? 0);
    return () => { open = false; clearTimeout(timer); };
  };
  return {
    id: options.id, version: options.version, kind: options.kind ?? 'fake', started, ...(options.check ? { check: options.check } : {}),
    start(manifest, listener) {
      let job = jobs.get(manifest.runId);
      if (!job) {
        started.push(manifest.runId);
        const result = options.simulate(manifest.input);
        const log: Array<RunEvent<Sample>> = result.samples.map((data, seq) => ({ runId: manifest.runId, seq, type: 'sample', data }));
        log.push({ runId: manifest.runId, seq: log.length, type: 'finished', outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}) });
        job = { log, at: 0, faults: options.faults?.(manifest.input) ?? {}, cancelled: false, lost: false };
        jobs.set(manifest.runId, job);
      }
      return stream(manifest.runId, job, 0, listener);
    },
    attach(runId, fromSeq, listener) { const job = jobs.get(runId); return job ? stream(runId, job, fromSeq, listener) : null; },
    cancel(runId) { const job = jobs.get(runId); if (job) job.cancelled = true; },
  };
}

export type RunFile<Doc, Input, Sample> = { kind: string; version: 1; document: Doc; runs: Array<RunRecord<Input, Sample>> };
export class RunFileError extends Error {}

export function writeRunFile<Doc, Input, Sample>(kind: string, document: Doc, runs: ReadonlyArray<RunRecord<Input, Sample>>): string {
  return JSON.stringify({ kind, version: 1, document, runs } satisfies { kind: string; version: 1; document: Doc; runs: ReadonlyArray<RunRecord<Input, Sample>> });
}

/** Reads a saved file. A run whose input no longer matches its digest is refused: it would show a result under other conditions. */
export async function readRunFile<Doc, Input, Sample>(text: string, kind: string, parse: { document: (value: unknown) => Doc; input: (value: unknown) => Input; sample: (value: unknown) => Sample }): Promise<RunFile<Doc, Input, Sample>> {
  if (text.length > runLimits.fileCharacters) throw new RunFileError('This file is too large.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new RunFileError('This file is not valid JSON.'); }
  const file = value as Partial<RunFile<unknown, unknown, unknown>> | null;
  if (!file || typeof file !== 'object' || file.kind !== kind) throw new RunFileError(`This is not a ${kind} file.`);
  if (file.version !== 1) throw new RunFileError(`Version ${String(file.version)} of this file is not supported.`);
  if (!Array.isArray(file.runs) || file.runs.length > runLimits.runs) throw new RunFileError('The runs in this file can’t be read.');
  const runs: Array<RunRecord<Input, Sample>> = [];
  for (const item of file.runs) {
    const manifest = item?.manifest;
    if (!manifest || typeof manifest.runId !== 'string' || !manifest.runner || !manifest.versions || !Array.isArray(item.samples) || !Array.isArray(item.missing) || !Number.isInteger(item.nextSeq)
      || !['queued', 'sent', 'running', 'cancelling', 'disconnected', ...finals].includes(item.status) || runs.some((run) => run.manifest.runId === manifest.runId)) throw new RunFileError('A run in this file is damaged.');
    if (await digest(manifest.input) !== manifest.inputDigest) throw new RunFileError(`Run ${manifest.runId.slice(0, 8)} was changed after it ran.`);
    runs.push({ ...item, reason: String(item.reason ?? ''), manifest: { ...manifest, input: parse.input(manifest.input) }, samples: item.samples.map(({ seq, data }) => ({ seq, data: parse.sample(data) })) });
  }
  return { kind, version: 1, document: parse.document(file.document), runs };
}
