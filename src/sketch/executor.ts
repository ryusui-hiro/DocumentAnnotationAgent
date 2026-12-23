import type { Outcome, RunEvent, RunListener, Runner, RunRecord } from '../runs/runs';
import { policyActions, SketchError, type ExecutionState, type Pair, type PlanInput, type PolicyFrame } from './sketch';

/** What the executor reports. `at` is its own virtual time in milliseconds. */
export type ExecutorEvent = { at: number } & (
  | { type: 'ack' }
  /** The model's mode. It says nothing about the state of the executor. */
  | { type: 'mode'; mode: 'reasoning' | 'action' }
  | { type: 'chunk'; index: number }
  | { type: 'action'; chunk: number; x: number; y: number }
  | { type: 'violation'; name: string }
  | { type: 'cancel-accepted'; stops: 'chunk-boundary' | 'now' }
);
export type SketchRun = RunRecord<PlanInput, ExecutorEvent>;
export type PolicyAdapter = (input: PlanInput) => PolicyFrame[];

export function parseExecutorEvent(value: unknown): ExecutorEvent {
  const item = value as Record<string, unknown> | null; const bad = (): never => { throw new SketchError('unreadable', 'run event'); };
  if (!item || typeof item !== 'object' || !Number.isFinite(item.at)) return bad();
  const at = item.at as number;
  if (item.type === 'ack') return { at, type: 'ack' };
  if (item.type === 'mode' && (item.mode === 'reasoning' || item.mode === 'action')) return { at, type: 'mode', mode: item.mode };
  if (item.type === 'chunk' && Number.isInteger(item.index)) return { at, type: 'chunk', index: item.index as number };
  if (item.type === 'action' && [item.chunk, item.x, item.y].every(Number.isFinite)) return { at, type: 'action', chunk: item.chunk as number, x: item.x as number, y: item.y as number };
  if (item.type === 'violation' && typeof item.name === 'string') return { at, type: 'violation', name: item.name };
  if (item.type === 'cancel-accepted' && (item.stops === 'chunk-boundary' || item.stops === 'now')) return { at, type: 'cancel-accepted', stops: item.stops };
  return bad();
}

/** Requested, accepted, stopped and unknown are four different things; only the executor's own end counts as stopped. */
export function executionState(run: RunRecord<unknown, ExecutorEvent>, cancelRequested: boolean): ExecutionState {
  const accepted = run.samples.some(({ data }) => data.type === 'cancel-accepted');
  switch (run.status) {
    case 'queued': return 'queued';
    case 'passed': return 'completed';
    case 'failed': return 'failed';
    case 'error': return run.reason.startsWith('rejected') ? 'rejected' : 'failed';
    case 'cancelled': return 'stopped';
    case 'disconnected': return 'outcome-unknown';
    default: return accepted ? 'stopping' : cancelRequested || run.status === 'cancelling' ? 'cancel-requested' : run.status === 'sent' ? 'submitted' : 'running';
  }
}

const perChunk = 5; const perMove = perChunk * 4; const actionMs = 100;
/** Distance in metres when the plan has robot positions, otherwise in image pixels, as far as the reported actions went. */
export function runFigures(run: SketchRun) {
  const { moves, mode } = run.manifest.input; const actions = run.samples.filter(({ data }) => data.type === 'action').length;
  const metric = mode === 'cartesian-intent' && moves.every((item) => item.fromPose && item.toPose);
  const planned = moves.reduce((sum, { from, to, fromPose, toPose }) => sum + (metric ? Math.hypot(...fromPose!.map((value, axis) => value - toPose![axis]!)) : Math.hypot(to[0] - from[0], to[1] - from[1])), 0);
  return { distance: planned * Math.min(1, actions / (moves.length * perMove || 1)), unit: metric ? 'm' as const : 'px' as const, milliseconds: run.samples.at(-1)?.data.at ?? 0, violations: run.samples.flatMap(({ data }) => data.type === 'violation' ? [data.name] : []) };
}

type Step = { data: ExecutorEvent } | { end: Outcome; reason?: string };
/** The whole run worked out beforehand: straight lines between the marked places, in chunks. */
function script(input: PlanInput, policy?: PolicyAdapter): Step[] {
  const steps: Step[] = []; let at = 0; let chunk = 0;
  const line: Pair[] = input.moves.flatMap(({ from, to }) => Array.from({ length: perMove }, (_, index): Pair => { const part = (index + 1) / (perMove); return [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part]; }));
  const go = (points: Pair[]) => {
    steps.push({ data: { type: 'chunk', at, index: chunk } });
    for (const [x, y] of points) {
      at += actionMs; steps.push({ data: { type: 'action', at, chunk, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 } });
      const hit = input.keepout.find(({ xyxy }) => x >= xyxy[0] && x <= xyxy[2] && y >= xyxy[1] && y <= xyxy[3]);
      if (hit) { steps.push({ data: { type: 'violation', at, name: hit.name } }, { end: 'failed', reason: 'violation' }); return false; }
    }
    chunk += 1; return true;
  };
  if (input.mode === 'policy-native-action') {
    let done = 0;
    for (const frame of policy?.(input) ?? []) {
      at += actionMs; steps.push({ data: { type: 'mode', at, mode: frame.isAction ? 'action' : 'reasoning' } });
      let actions: number[][];
      try { actions = policyActions(frame, input.accepts!.action); } catch (cause) { steps.push({ end: 'error', reason: `rejected: ${cause instanceof Error ? cause.message : 'action'}` }); return steps; }
      if (actions.length) { const points = line.slice(done, done + actions.length); done += actions.length; if (!go(points)) return steps; }
    }
  } else for (let index = 0; index < line.length; index += perChunk) if (!go(line.slice(index, index + perChunk))) return steps;
  steps.push({ end: 'passed' });
  return steps;
}

type Listener = RunListener<ExecutorEvent> & { position: number; live: boolean };
type Job = { digest: string; fault: PlanInput['fault']; stops: PlanInput['stops']; steps: Step[]; next: number; wait: number; acked: boolean; at: number; log: Array<RunEvent<ExecutorEvent>>; listeners: Set<Listener>; cancel: 'no' | 'requested' | 'accepted'; ended: boolean };

/**
 * A deterministic stand-in for a robot controller, in this tab. Jobs go on whether or not anyone listens, as they would
 * on a real controller: closing the page's side of the connection stops nothing.
 */
export function createSketchExecutor(options: { id?: string; stepMs?: number; policy?: PolicyAdapter } = {}): Runner<PlanInput, ExecutorEvent> & { started: string[]; logOf: (runId: string) => ReadonlyArray<RunEvent<ExecutorEvent>> } {
  const jobs = new Map<string, Job>(); const started: string[] = []; const stepMs = options.stepMs ?? 60;
  const deliver = (job: Job) => {
    for (const listener of [...job.listeners]) while (job.listeners.has(listener) && listener.position < job.log.length) {
      const event = job.log[listener.position]!; listener.position += 1;
      if (listener.live && job.fault === 'partial' && (event.seq === 4 || event.seq === 5)) continue;
      if (listener.live && job.fault === 'lost' && event.seq === 5) { job.listeners.delete(listener); listener.closed('The connection was lost.'); break; }
      listener.event(structuredClone(event));
      if (job.fault === 'duplicate') listener.event(structuredClone(event));
    }
  };
  const say = (runId: string, job: Job, step: Step) => {
    const seq = job.log.length;
    if ('end' in step) { job.log.push({ runId, seq, type: 'finished', outcome: step.end, ...(step.reason ? { reason: step.reason } : {}) }); job.ended = true; }
    else { job.at = step.data.at; job.log.push({ runId, seq, type: 'sample', data: step.data }); }
    deliver(job);
  };
  const tick = (runId: string, job: Job) => {
    if (job.ended) return;
    const heard = job.cancel === 'requested' && job.fault !== 'cancel-race' && !(job.fault === 'silent' && job.acked);
    if (heard) { job.cancel = 'accepted'; say(runId, job, { data: { type: 'cancel-accepted', at: job.at, stops: job.stops } }); if (!job.acked) say(runId, job, { end: 'cancelled' }); }
    else if (!job.acked) {
      if (job.wait > 0) job.wait -= 1;
      else if (job.fault === 'rejected') say(runId, job, { end: 'error', reason: 'rejected: busy' });
      else { job.acked = true; say(runId, job, { data: { type: 'ack', at: 0 } }); }
    } else if (job.fault === 'silent' && job.next >= 3) return;
    else {
      const step = job.steps[job.next]!; const boundary = 'end' in step || step.data.type === 'chunk' || step.data.type === 'mode';
      if (job.cancel === 'accepted' && (boundary || job.stops === 'now')) say(runId, job, { end: 'cancelled' });
      else {
        job.next += 1; say(runId, job, step);
        // The cancel lost the race: its answer comes after the result and must not replace it.
        if (job.ended && job.cancel === 'requested') { job.log.push({ runId, seq: job.log.length, type: 'finished', outcome: 'cancelled' }); deliver(job); }
      }
    }
    if (!job.ended) setTimeout(() => tick(runId, job), stepMs);
  };
  const listen = (job: Job, position: number, live: boolean, target: RunListener<ExecutorEvent>) => {
    const listener: Listener = { event: target.event, closed: target.closed, position, live };
    job.listeners.add(listener); deliver(job);
    return () => { job.listeners.delete(listener); };
  };
  return {
    id: options.id ?? 'fake-arm', version: '1', kind: 'fake', started, logOf: (runId) => jobs.get(runId)?.log ?? [],
    check(input) {
      const problems: string[] = [];
      if (input.mode === 'handoff') problems.push('This plan has no action.');
      if (!input.moves.length) problems.push('Nothing to move.');
      if (input.primitives.some((item) => item.kind === 'unknown')) problems.push('A shape is not supported.');
      if (input.mode === 'cartesian-intent' && input.moves.some((item) => !item.fromPose || !item.toPose)) problems.push('A position in the robot frame is missing.');
      if (input.mode === 'policy-native-action' && (!input.policy || !input.accepts || input.policy.action.join() !== input.accepts.action.join())) problems.push('The action shape does not match.');
      return problems;
    },
    start(manifest, listener) {
      const known = jobs.get(manifest.runId);
      if (known) {
        if (known.digest === manifest.inputDigest) return listen(known, 0, false, listener);
        listener.event({ runId: manifest.runId, seq: 0, type: 'finished', outcome: 'error', reason: 'rejected: this key belongs to another request' });
        return () => {};
      }
      const { input } = manifest; started.push(manifest.runId);
      const job: Job = { digest: manifest.inputDigest, fault: input.fault, stops: input.stops, steps: script(input, options.policy), next: 0, wait: input.fault === 'late-ack' ? 25 : 1, acked: false, at: 0, log: [], listeners: new Set(), cancel: 'no', ended: false };
      jobs.set(manifest.runId, job); setTimeout(() => tick(manifest.runId, job), stepMs);
      return listen(job, 0, true, listener);
    },
    attach(runId, fromSeq, listener) { const job = jobs.get(runId); return job ? listen(job, fromSeq, false, listener) : null; },
    cancel(runId) { const job = jobs.get(runId); if (job && !job.ended && job.cancel === 'no') job.cancel = 'requested'; },
  };
}

/** A made-up policy: it reasons once, with the zero action such policies return meanwhile, then acts. */
export const fakePolicy: PolicyAdapter = (input) => {
  const [horizon, dimension] = input.policy!.action; const rows = (value: number) => Array.from({ length: horizon }, () => Array.from({ length: dimension }, () => value));
  return [{ isAction: false, action: rows(0) }, ...Array.from({ length: Math.ceil(input.moves.length * perMove / horizon) }, () => ({ isAction: true, action: rows(0.1) }))];
};
