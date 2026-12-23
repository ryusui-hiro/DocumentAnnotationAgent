import type { RunEvent, RunListener, RunManifest } from '../runs/runs';
import { planLines, planProblems, pointAlong, type Capabilities, type Done, type Plan, type PlotInput, type PlotSample, type PlotterAdapter } from './plotter';

const capabilities: Capabilities = { kinds: ['draw', 'trace'], surfaces: ['flat'], width: 200, height: 150, maxSpeed: 100 };
const stepMm = 2;
/** Where the fake says its pen is: near the planned line, always off by the same small amounts. */
function sampleAt(plan: Plan, op: string, along: number, done: boolean): PlotSample {
  const at = pointAlong(plan.operations.find((item) => item.id === op)!.strokes, along); const round = (value: number) => Math.round(value * 1000) / 1000;
  return { op, along: round(along), x: round(at.x + Math.sin(along * 0.7) * 0.12), y: round(at.y + Math.cos(along * 0.9) * 0.12), done };
}

/**
 * A plotter that exists only in this tab. Like a real one it goes on when nobody listens, keeps its own record of every
 * job and draws no stretch twice, whatever it is asked. `inked` lists each stretch it drew, for tests.
 */
export function createFakePlotter(stepMs = 12): PlotterAdapter & { inked: Array<{ jobId: string; op: string; from: number; to: number }> } {
  type Run = { input: PlotInput; log: Array<RunEvent<PlotSample>>; listener: RunListener<PlotSample> | null; cancelled: boolean; ended: boolean };
  const runs = new Map<string, Run>(); const jobs = new Map<string, Done>(); const inked: Array<{ jobId: string; op: string; from: number; to: number }> = [];

  const send = (run: Run, event: RunEvent<PlotSample>) => {
    run.log.push(event);
    if (run.input.fault === 'missing' && event.seq >= 12 && event.seq < 18) return;
    run.listener?.event(structuredClone(event));
    if (run.input.fault === 'repeat') for (const old of [event, run.log[Math.max(0, event.seq - 5)]!, { ...event, runId: 'another-run' }]) run.listener?.event(structuredClone(old));
  };
  const step = (runId: string) => {
    const run = runs.get(runId); if (!run || run.ended) return;
    const { input } = run; const done = jobs.get(input.jobId)!; const seq = run.log.length;
    const finish = (outcome: 'passed' | 'failed' | 'cancelled', reason?: string) => { run.ended = true; send(run, { runId, seq, type: 'finished', outcome, ...(reason ? { reason } : {}) }); };
    if (run.cancelled) { finish('cancelled'); return; }
    const operation = input.plan.operations.find((item) => !done[item.id]?.done);
    if (!operation) { finish('passed'); return; }
    if (input.fault === 'jam' && operation === input.plan.operations[Math.min(1, input.plan.operations.length - 1)] && (done[operation.id]?.drawn ?? 0) >= operation.length / 2) { finish('failed', 'The pen carriage is stuck.'); return; }
    const from = done[operation.id]?.drawn ?? 0; const to = Math.min(operation.length, from + stepMm); const ended = to >= operation.length;
    done[operation.id] = { drawn: to, done: ended }; if (operation.kind === 'draw') inked.push({ jobId: input.jobId, op: operation.id, from, to });
    send(run, { runId, seq, type: 'sample', data: sampleAt(input.plan, operation.id, to, ended) });
    if (seq === 25 && (input.fault === 'lost' || input.fault === 'restart')) {
      const listener = run.listener; run.listener = null;
      // A restarted machine forgets the job; after a mere cut it goes on drawing.
      if (input.fault === 'restart') { runs.delete(runId); jobs.delete(input.jobId); }
      listener?.closed('The connection was lost.');
      if (input.fault === 'restart') return;
    }
    setTimeout(() => step(runId), stepMs);
  };
  const listen = (runId: string, fromSeq: number, listener: RunListener<PlotSample>) => {
    const run = runs.get(runId); if (!run) return null; let open = true;
    const guarded: RunListener<PlotSample> = { event: (event) => { if (open) listener.event(event); }, closed: (reason) => { if (open) listener.closed(reason); } };
    setTimeout(() => { if (!open) return; for (const event of run.log.slice(fromSeq)) guarded.event(structuredClone(event)); if (!run.ended) run.listener = guarded; });
    return () => { open = false; if (run.listener === guarded) run.listener = null; };
  };
  return {
    id: 'fake-pen-plotter', version: '1', kind: 'fake', capabilities, faults: ['none', 'plan', 'lost', 'restart', 'jam', 'missing', 'repeat'], inked,
    plan: async (request) => { await new Promise((resolve) => setTimeout(resolve, stepMs)); return planLines(structuredClone(request), capabilities); },
    check: ({ plan }) => planProblems(plan, capabilities).map(({ code, operationId }) => `${code}${operationId ? ` (${operationId})` : ''}.`),
    job: async (jobId) => { const done = jobs.get(jobId); return done ? { running: [...runs.values()].some((run) => run.input.jobId === jobId && !run.ended), done: structuredClone(done) } : null; },
    start(manifest: RunManifest<PlotInput>, listener) {
      const { runId, input } = manifest;
      if (!runs.has(runId)) { runs.set(runId, { input, log: [], listener: null, cancelled: false, ended: false }); if (!jobs.has(input.jobId)) jobs.set(input.jobId, {}); setTimeout(() => step(runId), stepMs); }
      const run = runs.get(runId)!; if (run.log.length) return listen(runId, 0, listener)!;
      const own: RunListener<PlotSample> = { ...listener }; run.listener = own; return () => { if (run.listener === own) run.listener = null; };
    },
    attach: listen,
    cancel(runId) { const run = runs.get(runId); if (run) run.cancelled = true; },
  };
}
