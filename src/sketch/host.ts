import { digest, isFinished, isPartial, RunBook, type Runner } from '../runs/runs';
import { executionState, type ExecutorEvent, type SketchRun } from './executor';
import { applyPatch, currentOf, fold, inspectionTarget, observationFor, parsePatchRequest, parseTarget, planInput, replay, resolve, SketchError, type Capabilities, type Display, type ExecutionState, type InspectionTarget, type Observation, type ObservationRef, type PatchRequest, type PlanInput, type Purpose, type SketchEvent, type SketchSession, type Summary } from './sketch';

// ---- What the workspace asks its host for. Every request names the session it belongs to.

export type HistoryRequest = { type: 'sketch.history.request'; requestId: string; sessionId: string; sketchId: string; move: 'undo' | 'redo' };
export type PlanRequest = { type: 'plan.request'; requestId: string; sessionId: string; sketchId: string; basePlanRevision: number } & (
  /** Ask the planner for proposals on the plan's own image. */
  | { kind: 'propose'; observation: ObservationRef }
  /** A second plan on the same image: a copy, or one with a proposal applied to the revision it was made for. */
  | { kind: 'branch'; proposalId?: string }
  | { kind: 'select' } | { kind: 'dismiss'; proposalId: string } | { kind: 'observe'; observationId: string }
);
/** `idempotencyKey` names one run. Sending it again asks for the same run; it never starts another. */
export type RunRequest = { type: 'run.request'; requestId: string; sessionId: string; sketchId: string; planRevision: number; purpose: Purpose; idempotencyKey: string; inputDigest: string };
export type CancelRequest = { type: 'run.cancel.request'; requestId: string; sessionId: string; runId: string };
export type ExportRequest = { type: 'export.request'; requestId: string; sessionId: string; sketchId: string; planRevision: number; format: 'json' | 'svg' | 'target' };

export interface SketchPlanner {
  /** Patches for the plan as it was asked about. They go to the proposals, never into the plan and never to an executor. */
  propose(request: PlanRequest & { kind: 'propose' }, session: SketchSession, signal: AbortSignal): Promise<Array<{ request: PatchRequest; summary: Summary }>>;
}

/** The same run request again returns the same run; the same key with another body is a conflict. */
export class Submitter {
  private starting = new Map<string, { digest: string; run: Promise<SketchRun> }>();
  constructor(readonly book: RunBook<PlanInput, ExecutorEvent>) {}
  async submit(key: string, input: PlanInput, onNew?: () => void): Promise<{ run: SketchRun; duplicate: boolean }> {
    const body = await digest(input);
    const known = this.book.get(key)?.manifest.inputDigest ?? this.starting.get(key)?.digest;
    if (known !== undefined) {
      if (known !== body) throw new SketchError('key-conflict', key);
      return { run: this.book.get(key) ?? await this.starting.get(key)!.run, duplicate: true };
    }
    const { observation, planRevision, displayAssetRevision } = input; onNew?.();
    const run = this.book.start(input, { observation: observation.contentHash.slice(7, 19), calibration: String(observation.calibrationRevision), plan: String(planRevision), display: String(displayAssetRevision) }, key) as Promise<SketchRun>;
    this.starting.set(key, { digest: body, run });
    try { return { run: await run, duplicate: false }; } finally { this.starting.delete(key); }
  }
}
export const runKey = (inputDigest: string, runs: readonly SketchRun[]) => `run-${inputDigest.slice(0, 24)}-${runs.filter((run) => run.manifest.inputDigest === inputDigest && isFinished(run)).length + 1}`;

export type HostError = { code: string; detail: string };
export type Workspace = {
  session: SketchSession; observation: Observation | null; sketchId: string; capabilities: Capabilities;
  runs: readonly SketchRun[]; error: HostError | null; received: InspectionTarget | null;
};
type Held = { state: Workspace; submitter: Submitter; planning: Map<string, AbortController>; unsubscribe: () => void; states: Map<string, ExecutionState> };
const asError = (cause: unknown): HostError => cause instanceof SketchError ? { code: cause.code, detail: cause.detail } : { code: 'other', detail: cause instanceof Error ? cause.message : String(cause) };

/** The host behind the standalone page: it keeps the sessions, applies patches, and talks to the planner and the executor. */
export class SketchHost {
  private held = new Map<string, Held>();
  private listeners = new Set<() => void>();
  private active = '';
  constructor(private options: { runner: Runner<PlanInput, ExecutorEvent>; planner?: SketchPlanner; silenceMs?: number; now?: () => string; id?: () => string }) {}

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): Workspace | null => this.held.get(this.active)?.state ?? null;
  workspace(sessionId: string) { return this.held.get(sessionId)?.state ?? null; }

  /** Shows a session and stops listening to the one before. Runs it had sent go on, and are asked about when it is opened again. */
  open(session: SketchSession, capabilities: Capabilities, runs: readonly SketchRun[] = []) {
    this.leave(this.active);
    const before = this.held.get(session.id); const mine = before?.state.runs ?? [];
    before?.unsubscribe();
    const book = new RunBook<PlanInput, ExecutorEvent>(this.options.runner, { parallel: 4, silenceMs: this.options.silenceMs ?? 3000 });
    book.restore([...runs.filter((run) => !mine.some((item) => item.manifest.runId === run.manifest.runId)), ...mine]);
    const sketch = session.sketches[0]!; const observation = observationFor(session, currentOf(sketch).reference) ?? session.observations.at(-1) ?? null;
    const held: Held = { state: { session, observation, sketchId: sketch.sketchId, capabilities, runs: book.records, error: null, received: null }, submitter: new Submitter(book), planning: new Map(), unsubscribe: () => {}, states: new Map() };
    held.unsubscribe = book.subscribe(() => this.follow(session.id));
    this.held.set(session.id, held); this.active = session.id;
    // A proposal that was still being written when the file was saved will not arrive here.
    for (const event of session.events) if (event.type === 'plan.requested' && !session.events.some((item) => item.type === 'plan.ended' && item.requestId === event.requestId)) this.log(session.id, { type: 'plan.ended', requestId: event.requestId, outcome: 'aborted' });
    for (const run of book.records) held.states.set(run.manifest.runId, this.stateOf(held, run));
    this.resume();
  }
  switchTo(sessionId: string) { if (!this.held.has(sessionId) || sessionId === this.active) return; this.leave(this.active); this.active = sessionId; this.resume(); }
  /** Listens again, for example after the page was hidden or remounted. Nothing is sent a second time. */
  resume() { const held = this.held.get(this.active); if (held) for (const run of held.submitter.book.records) if (!isFinished(run)) held.submitter.book.reconnect(run.manifest.runId); this.emit(); }
  dispose() { this.leave(this.active); }

  /** A new image arrived. The plan stays on the image it was made on. */
  receiveObservation(sessionId: string, observation: Observation) {
    this.change(sessionId, (state) => ({ observation, session: state.session.observations.some((item) => item.id === observation.id && item.contentHash === observation.contentHash) ? state.session : { ...state.session, observations: [...state.session.observations, observation] } }));
  }
  setCapabilities(sessionId: string, capabilities: Capabilities) { this.change(sessionId, () => ({ capabilities })); }
  layOut(sessionId: string, crop: Display['crop']) { const state = this.workspace(sessionId); if (state) this.log(sessionId, { type: 'display.changed', display: { revision: state.session.display.revision + 1, crop } }); }
  fail(cause: unknown) { this.change(this.active, () => ({ error: asError(cause) })); }

  onPatchRequest = (request: PatchRequest | HistoryRequest) => this.attempt(request.sessionId, () => {
    if (request.type === 'sketch.history.request') this.log(request.sessionId, { type: 'sketch.history', sketchId: request.sketchId, move: request.move });
    else this.log(request.sessionId, { type: 'sketch.patch', request: parsePatchRequest(request) }, request.eventId);
  });

  onPlanRequest = (request: PlanRequest) => this.attempt(request.sessionId, () => {
    const { sessionId } = request; const held = this.held.get(sessionId)!; const { session } = held.state;
    if (request.kind === 'select') this.change(sessionId, () => ({ sketchId: request.sketchId }));
    else if (request.kind === 'observe') { const observation = session.observations.find((item) => item.id === request.observationId); if (observation) this.change(sessionId, () => ({ observation })); }
    else if (request.kind === 'dismiss') this.log(sessionId, { type: 'proposal.dismissed', requestId: request.proposalId });
    else if (request.kind === 'propose') void this.propose(held, request);
    else {
      const proposal = request.proposalId ? session.proposals.find((item) => item.request.requestId === request.proposalId) : undefined;
      const source = session.sketches.find((item) => item.sketchId === (proposal?.request.sketchId ?? request.sketchId))!;
      const base = proposal ? source.revisions.find((item) => item.revision === proposal.request.basePlanRevision) : currentOf(source);
      if (!base) throw new SketchError('not-found', `v${proposal?.request.basePlanRevision}`);
      if (session.sketches.length >= 4) throw new SketchError('too-many', '4');
      const content = proposal ? applyPatch(base, proposal.request.patch, 'model') : base; const sketchId = `sketch-${this.id()}`;
      this.log(sessionId, { type: 'sketch.created', sketchId, name: 'ABCD'.split('').find((name) => !session.sketches.some((item) => item.name === name))!, reference: content.reference, displayAssetRevision: content.displayAssetRevision, primitives: content.primitives, relations: content.relations, by: proposal ? 'model' : 'human-edit' });
      if (proposal) this.log(sessionId, { type: 'proposal.dismissed', requestId: proposal.request.requestId });
      this.change(sessionId, () => ({ sketchId }));
    }
  });

  /** An answer goes to the session it was asked in, whichever is open now. Anything unreadable is refused. */
  receiveProposal(value: unknown, summary: Summary | null) {
    const request = parsePatchRequest(value);
    if (this.held.has(request.sessionId)) this.log(request.sessionId, { type: 'proposal.arrived', proposal: { request, summary, settled: null } });
  }

  onSimulationRequest = (request: RunRequest) => this.run(request, 'simulate');
  onExecuteRequest = (request: RunRequest) => this.run(request, 'execute');
  onCancelRequest = (request: CancelRequest) => this.attempt(request.sessionId, () => {
    const { book } = this.held.get(request.sessionId)!.submitter; const run = book.get(request.runId);
    if (!run || isFinished(run)) return;
    this.log(request.sessionId, { type: 'run.cancel-requested', runId: request.runId });
    if (run.status === 'disconnected') book.reconnect(request.runId);
    book.cancel(request.runId);
  });
  /** Hands the target to the other application, which reads it as it would anything from outside. */
  onExportRequest = (request: ExportRequest) => this.attempt(request.sessionId, () => {
    if (request.format !== 'target') return;
    const { session, capabilities, observation } = this.held.get(request.sessionId)!.state; const sketch = this.planOf(session, request.sketchId, request.planRevision);
    const problems = resolve(session, sketch, capabilities, observation); if (problems.length) throw new SketchError('not-ready', problems.map(({ code }) => code).join(', '));
    const target = parseTarget(JSON.parse(JSON.stringify(inspectionTarget(session, sketch))));
    this.log(request.sessionId, { type: 'target.sent', target }); this.change(request.sessionId, () => ({ received: target }));
  });

  private planOf(session: SketchSession, sketchId: string, revision: number) {
    const sketch = session.sketches.find((item) => item.sketchId === sketchId);
    if (!sketch || sketch.current !== revision) throw new SketchError('plan-moved', `v${revision}`);
    return sketch;
  }
  private async run(request: RunRequest, purpose: Purpose) {
    const held = this.held.get(request.sessionId); if (!held) return;
    this.change(request.sessionId, () => ({ error: null }));
    try {
      const { book } = held.submitter; const known = book.get(request.idempotencyKey);
      if (known) {
        if (known.manifest.inputDigest !== request.inputDigest) throw new SketchError('key-conflict', request.idempotencyKey);
        if (isPartial(known)) book.reconnect(request.idempotencyKey);
        return;
      }
      const { session, capabilities, observation } = held.state; const sketch = this.planOf(session, request.sketchId, request.planRevision);
      if (request.purpose !== purpose || !capabilities[purpose]) throw new SketchError('not-allowed', purpose);
      const problems = resolve(session, sketch, capabilities, observation); if (problems.length) throw new SketchError('not-ready', problems.map(({ code }) => code).join(', '));
      const input = planInput(session, sketch, capabilities, observation, purpose);
      if (await digest(input) !== request.inputDigest) throw new SketchError('plan-moved', `v${request.planRevision}`);
      const refused = book.runner.check?.(input) ?? []; if (refused.length) throw new SketchError('not-ready', refused.join(' '));
      await held.submitter.submit(request.idempotencyKey, input, () => this.log(request.sessionId, { type: 'run.submitted', runId: request.idempotencyKey, purpose, sketchId: sketch.sketchId, planRevision: request.planRevision }));
      // The session may have been closed while the digest was computed; then nobody should be listening.
      if (this.active !== request.sessionId) book.dispose();
    } catch (cause) { this.change(request.sessionId, () => ({ error: asError(cause) })); }
  }
  private async propose(held: Held, request: PlanRequest & { kind: 'propose' }) {
    const { sessionId, requestId } = request; const abort = new AbortController(); held.planning.set(requestId, abort);
    this.log(sessionId, { type: 'plan.requested', requestId, sketchId: request.sketchId, basePlanRevision: request.basePlanRevision });
    let outcome: 'answered' | 'aborted' | 'failed' = 'answered';
    try {
      const answers = await this.options.planner!.propose(request, held.state.session, abort.signal);
      for (const answer of answers) this.receiveProposal(answer.request, answer.summary);
    } catch (cause) { outcome = abort.signal.aborted ? 'aborted' : 'failed'; if (outcome === 'failed') this.change(sessionId, () => ({ error: asError(cause) })); }
    held.planning.delete(requestId); this.log(sessionId, { type: 'plan.ended', requestId, outcome });
  }
  /** Aborting a proposal ends its writing only; a run that was sent is not stopped by leaving. */
  private leave(sessionId: string) { const held = this.held.get(sessionId); if (!held) return; for (const abort of held.planning.values()) abort.abort(); held.submitter.book.dispose(); }
  private stateOf(held: Held, run: SketchRun) { return executionState(run, held.state.session.events.some((item) => item.type === 'run.cancel-requested' && item.runId === run.manifest.runId)); }
  private follow(sessionId: string) {
    const held = this.held.get(sessionId); if (!held) return;
    this.change(sessionId, () => ({ runs: held.submitter.book.records as readonly SketchRun[] }));
    for (const run of held.state.runs) { const { runId } = run.manifest; const state = this.stateOf(held, run); if (held.states.get(runId) !== state) { held.states.set(runId, state); this.log(sessionId, { type: 'run.state', runId, state }); } }
  }
  private attempt(sessionId: string, action: () => void) { if (!this.held.has(sessionId)) return; this.change(sessionId, () => ({ error: null })); try { action(); } catch (cause) { this.change(sessionId, () => ({ error: asError(cause) })); } }
  private log(sessionId: string, event: EventBody, eventId = this.id()) { const full = { ...event, eventId, at: this.options.now?.() ?? new Date().toISOString() } as SketchEvent; this.change(sessionId, (state) => ({ session: fold(state.session, full) })); }
  private change(sessionId: string, next: (state: Workspace) => Partial<Workspace>) { const held = this.held.get(sessionId); if (!held) return; held.state = { ...held.state, ...next(held.state) }; this.emit(); }
  private id() { return this.options.id?.() ?? crypto.randomUUID(); }
  private emit() { for (const listener of this.listeners) listener(); }
}
type EventBody = SketchEvent extends infer Event ? Event extends SketchEvent ? Omit<Event, 'eventId' | 'at'> : never : never;

/** A new session on one or more images, with an empty plan A on `reference`. */
export function newSession(options: Pick<SketchSession, 'id' | 'taskId' | 'stepId' | 'name' | 'instruction' | 'observations'> & { reference: ObservationRef; at: string; primitives?: PatchRequest['patch'] }): SketchSession {
  const { reference, at, primitives: patch = [], ...rest } = options; const display = { revision: 1, crop: null };
  const content = applyPatch({ primitives: [], relations: [], reference, displayAssetRevision: 1 }, patch, 'human-edit');
  return replay({ ...rest, initialDisplay: display, display, sketches: [], proposals: [], events: [{ eventId: `${rest.id}-start`, at, type: 'sketch.created', sketchId: 'sketch-a', name: 'A', by: 'human-edit', ...content }] });
}
