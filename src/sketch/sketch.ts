/**
 * A robot sketch: boxes, points and arrows a person or a model puts on one fixed camera image. Everything here is in
 * that image's own pixels. State is the fold of an event log, so replaying the log gives the same plans again.
 */
export type SourceKind = 'live' | 'recorded' | 'fake' | 'simulation' | 'real';
export type Pair = [number, number];
export type Rect = [number, number, number, number];
export type ObservationRef = { id: string; contentHash: string; cameraId: string; capturedAt: string; calibrationRevision: number };
export type ImageData = { mediaType: 'image/svg+xml' | 'image/png' | 'image/jpeg' | 'image/webp'; /** SVG text, or base64 for the others. */ data: string };
/** Something already marked in a recording: an object, a free place, a place to avoid, a grasp or something to inspect. */
export type Region = { id: string; name: string; role: 'object' | 'free' | 'keepout' | 'grasp' | 'inspect'; xyxy: Rect };
export type Observation = ObservationRef & {
  width: number; height: number; source: SourceKind;
  /** Null: the recording has no image for this moment. It is named, never replaced by another one. */
  image: ImageData | null;
  regions: Region[];
  /** Distance from the camera in metres on a coarse grid over the image; 0 means not measured. */
  depth?: { columns: number; rows: number; metres: number[] };
  intrinsics?: { fx: number; fy: number; cx: number; cy: number };
  /** Camera to robot frame, 4 × 4, row by row. */
  extrinsic?: number[];
  frame?: string;
  /** Robot state for a policy that needs it. */
  state?: number[];
};

export type Role = 'target' | 'goal' | 'grasp' | 'inspect';
export type Origin = 'human-edit' | 'model';
type Common = { id: string; role?: Role; /** Who changed it last. */ by?: Origin };
export type Primitive = Common & ({ kind: 'box'; xyxy: Rect } | { kind: 'point'; xy: Pair } | { kind: 'unknown'; name: string });
export type Relation = { id: string; kind: string; from: string; to: string };
export type PatchOp =
  | { op: 'add'; primitive: Primitive } | { op: 'update'; primitive: Primitive } | { op: 'remove'; id: string }
  | { op: 'add-relation'; relation: Relation } | { op: 'remove-relation'; id: string }
  /** Plan on another image. */
  | { op: 'set-reference'; observation: ObservationRef }
  /** The person checked the positions after the background was laid out again. */
  | { op: 'confirm-display'; displayAssetRevision: number };
export type PatchRequest = {
  schemaVersion: '0.1'; type: 'sketch.patch.request'; eventId: string; requestId: string;
  sessionId: string; taskId: string; stepId: string; sketchId: string; referenceObservationId: string; basePlanRevision: number;
  observation: ObservationRef; displayAssetRevision: number; viewportRevision: number;
  patch: PatchOp[]; provenance: { kind: Origin; modelRunId?: string };
};

export type SketchRevision = { revision: number; parent: number | null; reference: ObservationRef; displayAssetRevision: number; primitives: Primitive[]; relations: Relation[]; by: Origin; at: string };
export type Sketch = { sketchId: string; name: string; revisions: SketchRevision[]; current: number; redo: number[] };
export type Summary = { goal: string; target: string; constraint: string; evidence: string };
/** A patch that is not part of any plan: a proposal, or an answer that no longer fits what it was asked about. */
export type Proposal = { request: PatchRequest; summary: Summary | null; settled: null | 'applied' | 'dismissed' };
export type Display = { revision: number; /** Part of the image that is laid out as the background. Null: all of it. */ crop: Rect | null };
export type InspectionTarget = { schemaVersion: '0.1'; type: 'inspection.target'; sessionId: string; sketchId: string; planRevision: number; observation: ObservationRef; target: { id: string; name: string } & ({ kind: 'box'; xyxy: Rect } | { kind: 'point'; xy: Pair }) };
export type ExecutionState = 'queued' | 'submitted' | 'running' | 'cancel-requested' | 'stopping' | 'stopped' | 'completed' | 'failed' | 'rejected' | 'outcome-unknown';
export type Purpose = 'simulate' | 'execute';
export type SketchEvent = { eventId: string; at: string } & (
  | { type: 'sketch.created'; sketchId: string; name: string; /** First number, when the plan was taken over from a file that holds only one. */ revision?: number; reference: ObservationRef; displayAssetRevision: number; primitives: Primitive[]; relations: Relation[]; by: Origin }
  | { type: 'sketch.patch'; request: PatchRequest }
  | { type: 'sketch.history'; sketchId: string; move: 'undo' | 'redo' }
  | { type: 'plan.requested'; requestId: string; sketchId: string; basePlanRevision: number }
  | { type: 'plan.ended'; requestId: string; outcome: 'answered' | 'aborted' | 'failed' }
  | { type: 'proposal.arrived'; proposal: Proposal }
  | { type: 'proposal.dismissed'; requestId: string }
  | { type: 'display.changed'; display: Display }
  | { type: 'run.submitted'; runId: string; purpose: Purpose; sketchId: string; planRevision: number }
  | { type: 'run.cancel-requested'; runId: string }
  | { type: 'run.state'; runId: string; state: ExecutionState }
  | { type: 'target.sent'; target: InspectionTarget }
);
export type SketchSession = {
  id: string; taskId: string; stepId: string; name: string; instruction: string;
  observations: Observation[]; initialDisplay: Display; events: SketchEvent[];
  /** Folded from `events`. */
  display: Display; sketches: Sketch[]; proposals: Proposal[];
};

export const sketchLimits = { observations: 200, primitives: 200, events: 5_000, sketches: 4, ops: 400 } as const;
export const referenceOf = ({ id, contentHash, cameraId, capturedAt, calibrationRevision }: ObservationRef): ObservationRef => ({ id, contentHash, cameraId, capturedAt, calibrationRevision });
export const currentOf = (sketch: Sketch): SketchRevision => sketch.revisions.find((item) => item.revision === sketch.current)!;
/** The image a plan was made on. Null when it isn't here, even if another image uses its id. */
export const observationFor = (session: SketchSession, ref: ObservationRef) => session.observations.find((item) => item.id === ref.id && item.contentHash === ref.contentHash) ?? null;
const heldUnder = (session: SketchSession, id: string) => session.observations.filter((item) => item.id === id).at(-1);

// ---- Patches and history

export class SketchError extends Error { constructor(readonly code: string, readonly detail = '') { super(detail ? `${code}: ${detail}` : code); } }

/** Applies a patch to one revision's content. Throws when it names something that isn't there. */
export function applyPatch(base: Pick<SketchRevision, 'primitives' | 'relations' | 'reference' | 'displayAssetRevision'>, patch: PatchOp[], by: Origin) {
  let { primitives, relations, reference, displayAssetRevision } = base;
  const has = (id: string) => primitives.some((item) => item.id === id);
  for (const op of patch) {
    if (op.op === 'add') { if (has(op.primitive.id)) throw new SketchError('duplicate-id', op.primitive.id); primitives = [...primitives, { ...op.primitive, by }]; }
    else if (op.op === 'update') { if (!has(op.primitive.id)) throw new SketchError('not-found', op.primitive.id); primitives = primitives.map((item) => item.id === op.primitive.id ? { ...op.primitive, by } : item); }
    else if (op.op === 'remove') { if (!has(op.id)) throw new SketchError('not-found', op.id); primitives = primitives.filter((item) => item.id !== op.id); relations = relations.filter((item) => item.from !== op.id && item.to !== op.id); }
    else if (op.op === 'add-relation') { if (relations.some((item) => item.id === op.relation.id)) throw new SketchError('duplicate-id', op.relation.id); if (!has(op.relation.from) || !has(op.relation.to)) throw new SketchError('not-found', `${op.relation.from} → ${op.relation.to}`); relations = [...relations, op.relation]; }
    else if (op.op === 'remove-relation') { if (!relations.some((item) => item.id === op.id)) throw new SketchError('not-found', op.id); relations = relations.filter((item) => item.id !== op.id); }
    else if (op.op === 'set-reference') reference = op.observation;
    else displayAssetRevision = op.displayAssetRevision;
  }
  if (primitives.length > sketchLimits.primitives) throw new SketchError('too-many', String(sketchLimits.primitives));
  return { primitives, relations, reference, displayAssetRevision };
}

export type Mismatch = 'session' | 'task' | 'sketch' | 'image' | 'revision' | 'human-edit' | 'invalid';
/** Why a patch can't go into the plan it names. Empty: it can. */
export function mismatches(session: SketchSession, request: PatchRequest): Mismatch[] {
  if (request.sessionId !== session.id) return ['session'];
  if (request.taskId !== session.taskId || request.stepId !== session.stepId) return ['task'];
  const sketch = session.sketches.find((item) => item.sketchId === request.sketchId);
  if (!sketch) return ['sketch'];
  const now = currentOf(sketch); const found: Mismatch[] = [];
  if (request.referenceObservationId !== now.reference.id || request.observation.id !== now.reference.id || request.observation.contentHash !== now.reference.contentHash || request.observation.calibrationRevision !== now.reference.calibrationRevision) found.push('image');
  if (request.basePlanRevision !== sketch.current) found.push('revision');
  if (found.length) return found;
  if (request.provenance.kind === 'model' && request.patch.some((op) => op.op === 'set-reference' || op.op === 'confirm-display' || ((op.op === 'update' || op.op === 'remove') && now.primitives.find((item) => item.id === (op.op === 'update' ? op.primitive.id : op.id))?.by === 'human-edit'))) return ['human-edit'];
  try { applyPatch(now, request.patch, request.provenance.kind); } catch { return ['invalid']; }
  return [];
}

export const canUndo = (sketch: Sketch) => currentOf(sketch).parent !== null;
function move(sketch: Sketch, direction: 'undo' | 'redo'): Sketch {
  if (direction === 'undo') { const { parent } = currentOf(sketch); return parent === null ? sketch : { ...sketch, current: parent, redo: [...sketch.redo, sketch.current] }; }
  const next = sketch.redo.at(-1);
  return next === undefined ? sketch : { ...sketch, current: next, redo: sketch.redo.slice(0, -1) };
}

/** Adds one event. An event seen before and a patch for another session change nothing. */
export function fold(session: SketchSession, event: SketchEvent): SketchSession {
  if (session.events.some((item) => item.eventId === event.eventId)) return session;
  if (event.type === 'sketch.patch' && event.request.sessionId !== session.id) return session;
  if (event.type === 'proposal.arrived' && event.proposal.request.sessionId !== session.id) return session;
  if (session.events.length >= sketchLimits.events) throw new SketchError('too-many', String(sketchLimits.events));
  const next = { ...session, events: [...session.events, event] };
  const settle = (requestId: string, settled: Proposal['settled']) => session.proposals.map((item) => item.request.requestId === requestId && !item.settled ? { ...item, settled } : item);
  switch (event.type) {
    case 'sketch.created': {
      if (session.sketches.some((item) => item.sketchId === event.sketchId)) return session;
      const { sketchId, name, reference, displayAssetRevision, primitives, relations, by, at } = event;
      return { ...next, sketches: [...session.sketches, { sketchId, name, current: event.revision ?? 1, redo: [], revisions: [{ revision: event.revision ?? 1, parent: null, reference, displayAssetRevision, primitives, relations, by, at }] }] };
    }
    case 'sketch.patch': {
      const { request } = event;
      if (mismatches(session, request).length) return session.proposals.some((item) => item.request.requestId === request.requestId) ? next : { ...next, proposals: [...session.proposals, { request, summary: null, settled: null }] };
      return { ...next, proposals: settle(request.requestId, 'applied'), sketches: session.sketches.map((sketch) => {
        if (sketch.sketchId !== request.sketchId) return sketch;
        const revision = Math.max(...sketch.revisions.map((item) => item.revision)) + 1;
        return { ...sketch, current: revision, redo: [], revisions: [...sketch.revisions, { revision, parent: sketch.current, ...applyPatch(currentOf(sketch), request.patch, request.provenance.kind), by: request.provenance.kind, at: event.at }] };
      }) };
    }
    case 'sketch.history': return { ...next, sketches: session.sketches.map((sketch) => sketch.sketchId === event.sketchId ? move(sketch, event.move) : sketch) };
    case 'proposal.arrived': return session.proposals.some((item) => item.request.requestId === event.proposal.request.requestId) ? session : { ...next, proposals: [...session.proposals, event.proposal] };
    case 'proposal.dismissed': return { ...next, proposals: settle(event.requestId, 'dismissed') };
    case 'display.changed': return { ...next, display: event.display };
    default: return next;
  }
}

/** The session as it was after its first `count` events, worked out again from the log. */
export function replay(session: SketchSession, count = session.events.length): SketchSession {
  return session.events.slice(0, count).reduce(fold, { ...session, events: [], sketches: [], proposals: [], display: session.initialDisplay });
}

export type Change = { id: string; change: 'added' | 'removed' | 'changed' };
export function revisionChanges(before: SketchRevision, after: SketchRevision): Change[] {
  const list = (value: SketchRevision) => new Map([...value.primitives.map(({ by: _by, ...item }) => [item.id, JSON.stringify(item)] as const), ...value.relations.map((item) => [item.id, JSON.stringify(item)] as const)]);
  const [old, now] = [list(before), list(after)];
  return [...[...old].flatMap(([id, value]): Change[] => !now.has(id) ? [{ id, change: 'removed' }] : now.get(id) !== value ? [{ id, change: 'changed' }] : []), ...[...now.keys()].filter((id) => !old.has(id)).map((id): Change => ({ id, change: 'added' }))];
}

// ---- What a plan needs before it can go anywhere

export type PolicyProfile = { id: string; robot: string; environment: string; image: [number, number, number]; state: number; action: Pair; units: string; normalization: string };
export type ExecutionMode = 'cartesian-intent' | 'policy-native-action';
export type Capabilities = {
  executor: { id: string; name: string; kind: SourceKind };
  /** `handoff`: the plan ends by giving a target to another application. There is no action. */
  mode: ExecutionMode | 'handoff';
  primitives: string[]; relations: string[];
  /** What the model gives, and what the executor takes. */
  policy?: PolicyProfile; accepts?: PolicyProfile;
  /** How old the image may be. Recordings use their own clock. Null: no limit. */
  freshnessMs: number | null;
  stops: 'chunk-boundary' | 'now';
  /** What the host allows here. */
  propose: boolean; simulate: boolean; execute: boolean;
  /** Asks a fake executor to misbehave in one way. */
  fault?: Fault;
};
export type ProblemCode = 'no-target' | 'no-move' | 'many-targets' | 'unknown-primitive' | 'unknown-relation' | 'outside-image' | 'image-missing' | 'image-changed' | 'calibration-changed' | 'image-old' | 'display-changed'
  | 'depth' | 'intrinsics' | 'extrinsic' | 'frame' | 'profile' | 'profile-mismatch' | 'state' | 'image-shape' | 'action-shape';
export type Problem = { code: ProblemCode; detail?: string };
const staleCodes: ReadonlySet<ProblemCode> = new Set(['image-changed', 'calibration-changed', 'image-old', 'display-changed']);
export const isStale = (problems: Problem[]) => problems.some(({ code }) => staleCodes.has(code));

export const centreOf = (item: Primitive): Pair | null => item.kind === 'point' ? item.xy : item.kind === 'box' ? [(item.xyxy[0] + item.xyxy[2]) / 2, (item.xyxy[1] + item.xyxy[3]) / 2] : null;
/** Where an image point is in the robot's frame, or null: a missing depth is never filled in. */
export function poseOf(observation: Observation, [x, y]: Pair): [number, number, number] | null {
  const { depth, intrinsics, extrinsic, width, height } = observation;
  if (!depth || !intrinsics || !extrinsic) return null;
  const column = Math.min(depth.columns - 1, Math.floor(x / width * depth.columns)); const row = Math.min(depth.rows - 1, Math.floor(y / height * depth.rows));
  const z = depth.metres[row * depth.columns + column];
  if (!z || !(z > 0)) return null;
  const camera = [(x - intrinsics.cx) / intrinsics.fx * z, (y - intrinsics.cy) / intrinsics.fy * z, z, 1];
  return [0, 1, 2].map((line) => Math.round(camera.reduce((sum, value, index) => sum + extrinsic[line * 4 + index]! * value, 0) * 1e6) / 1e6) as [number, number, number];
}

export type Move = { relationId: string; from: Pair; to: Pair; fromPose: [number, number, number] | null; toPose: [number, number, number] | null };
export type Fault = 'none' | 'late-ack' | 'lost' | 'partial' | 'duplicate' | 'silent' | 'cancel-race' | 'rejected';
/** Everything a run depends on. Its digest decides whether a result belongs to the plan on screen, so zoom and the like are not in it. */
export type PlanInput = {
  schemaVersion: '0.1'; sessionId: string; taskId: string; stepId: string; sketchId: string; planRevision: number; purpose: Purpose;
  observation: ObservationRef; displayAssetRevision: number; primitives: Primitive[]; relations: Relation[]; moves: Move[]; keepout: Region[];
  mode: Capabilities['mode']; executor: { id: string; kind: SourceKind }; policy: PolicyProfile | null; accepts: PolicyProfile | null; stops: Capabilities['stops']; fault: Fault;
};
export function planInput(session: SketchSession, sketch: Sketch, capabilities: Capabilities, latest: Observation | null, purpose: Purpose): PlanInput {
  const now = currentOf(sketch); const held = heldUnder(session, now.reference.id);
  // The image and calibration as they are now, not as the plan remembers them: a result for the old ones must not match.
  const observation = { ...referenceOf(held ?? now.reference), ...(latest && latest.cameraId === now.reference.cameraId ? { calibrationRevision: Math.max(latest.calibrationRevision, (held ?? now.reference).calibrationRevision) } : {}) };
  const moves = now.relations.filter((item) => item.kind === 'move-to').flatMap((item): Move[] => {
    const [a, b] = [item.from, item.to].map((id) => { const found = now.primitives.find((other) => other.id === id); return found ? centreOf(found) : null; });
    return a && b ? [{ relationId: item.id, from: a, to: b, fromPose: held ? poseOf(held, a) : null, toPose: held ? poseOf(held, b) : null }] : [];
  });
  return {
    schemaVersion: '0.1', sessionId: session.id, taskId: session.taskId, stepId: session.stepId, sketchId: sketch.sketchId, planRevision: now.revision, purpose, observation, displayAssetRevision: session.display.revision,
    primitives: now.primitives, relations: now.relations, moves, keepout: held?.regions.filter((item) => item.role === 'keepout') ?? [],
    mode: capabilities.mode, executor: { id: capabilities.executor.id, kind: capabilities.executor.kind }, policy: capabilities.policy ?? null, accepts: capabilities.accepts ?? null, stops: capabilities.stops, fault: capabilities.fault ?? 'none',
  };
}

const shape = (value: readonly number[]) => value.join('×');
/** The things that keep this plan from going on, for the way it would be carried out. Empty: nothing is missing. */
export function resolve(session: SketchSession, sketch: Sketch, capabilities: Capabilities, latest: Observation | null, clock?: number): Problem[] {
  const now = currentOf(sketch); const held = heldUnder(session, now.reference.id); const found: Problem[] = [];
  const add = (code: ProblemCode, detail?: string) => { found.push(detail === undefined ? { code } : { code, detail }); };
  if (!held?.image) add('image-missing', now.reference.id);
  if (held && held.contentHash !== now.reference.contentHash) add('image-changed', now.reference.id);
  if ((held && held.calibrationRevision !== now.reference.calibrationRevision) || (latest && latest.cameraId === now.reference.cameraId && latest.calibrationRevision !== now.reference.calibrationRevision)) add('calibration-changed', now.reference.cameraId);
  const time = clock ?? (latest ? Date.parse(latest.capturedAt) : Number.NaN); const age = time - Date.parse(now.reference.capturedAt);
  if (capabilities.freshnessMs !== null && age > capabilities.freshnessMs) add('image-old', `${Math.round(age / 1000)} s`);
  if (now.displayAssetRevision !== session.display.revision) add('display-changed');
  for (const item of now.primitives) {
    if (item.kind === 'unknown' || !capabilities.primitives.includes(item.kind)) { add('unknown-primitive', item.kind === 'unknown' ? item.name : item.kind); continue; }
    const [x0, y0, x1, y1] = item.kind === 'box' ? item.xyxy : [...item.xy, ...item.xy];
    if (held && (x0 < 0 || y0 < 0 || x1 > held.width || y1 > held.height)) add('outside-image', item.id);
  }
  for (const item of now.relations) if (!capabilities.relations.includes(item.kind)) add('unknown-relation', item.kind);

  if (capabilities.mode === 'handoff') {
    const targets = now.primitives.filter((item) => item.role === 'inspect');
    if (targets.length !== 1) add(targets.length ? 'many-targets' : 'no-target');
    return found;
  }
  if (!now.primitives.some((item) => item.kind === 'box' || item.kind === 'point')) add('no-target');
  else if (!now.relations.some((item) => item.kind === 'move-to')) add('no-move');
  if (capabilities.mode === 'cartesian-intent') {
    if (!held?.depth) add('depth');
    if (!held?.intrinsics) add('intrinsics');
    if (!held?.extrinsic) add('extrinsic');
    if (!held?.frame) add('frame');
    if (held?.depth && held.intrinsics && held.extrinsic) for (const step of planInput(session, sketch, capabilities, latest, 'simulate').moves) if (!step.fromPose || !step.toPose) add('depth', step.relationId);
    return found;
  }
  const { policy, accepts } = capabilities;
  if (!policy || !accepts) { add('profile'); return found; }
  const differs = (['robot', 'environment', 'units', 'normalization'] as const).filter((key) => policy[key] !== accepts[key]);
  if (differs.length) add('profile-mismatch', differs.join(', '));
  if (shape(policy.action) !== shape(accepts.action)) add('action-shape', `${shape(policy.action)} ≠ ${shape(accepts.action)}`);
  if (held && (held.height !== policy.image[0] || held.width !== policy.image[1])) add('image-shape', `${held.height}×${held.width} ≠ ${shape(policy.image.slice(0, 2))}`);
  if (held?.state?.length !== policy.state) add('state', `${held?.state?.length ?? 0} ≠ ${policy.state}`);
  return found;
}

/** One answer of a policy. While it reasons it also returns a zero action, which means nothing: it is neither a move nor a stop. */
export type PolicyFrame = { isAction: boolean; action: number[][] };
export function policyActions(frame: PolicyFrame, [horizon, dimension]: Pair): number[][] {
  if (!frame.isAction) return [];
  if (frame.action.length !== horizon || frame.action.some((row) => row.length !== dimension || !row.every(Number.isFinite))) throw new SketchError('action-shape', `${frame.action.length}×${frame.action[0]?.length ?? 0} ≠ ${horizon}×${dimension}`);
  return frame.action;
}

/** The one thing to inspect, for the application that inspects it. */
export function inspectionTarget(session: SketchSession, sketch: Sketch): InspectionTarget {
  const now = currentOf(sketch); const targets = now.primitives.filter((item) => item.role === 'inspect' && item.kind !== 'unknown');
  if (targets.length !== 1) throw new SketchError(targets.length ? 'many-targets' : 'no-target');
  const item = targets[0]!; const [x, y] = centreOf(item)!;
  const name = observationFor(session, now.reference)?.regions.find(({ role, xyxy }) => role === 'inspect' && x >= xyxy[0] && x <= xyxy[2] && y >= xyxy[1] && y <= xyxy[3])?.name ?? item.id;
  return { schemaVersion: '0.1', type: 'inspection.target', sessionId: session.id, sketchId: sketch.sketchId, planRevision: now.revision, observation: now.reference, target: item.kind === 'box' ? { id: item.id, name, kind: 'box', xyxy: item.xyxy } : { id: item.id, name, kind: 'point', xy: (item as { xy: Pair }).xy } };
}

// ---- Image pixels and the screen

export type Matrix = [number, number, number, number, number, number];
/** Image pixels to CSS pixels: the laid-out part fits the stage with even margins, then is mirrored and turned. */
export function viewMatrix([x0, y0, x1, y1]: Rect, view: { width: number; height: number; mirror: boolean; turns: number }): Matrix {
  const turns = ((view.turns % 4) + 4) % 4; const [w, h] = turns % 2 ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
  const scale = Math.min(view.width / w, view.height / h); const across = view.mirror ? -scale : scale;
  const [cos, sin] = ([[1, 0], [0, 1], [-1, 0], [0, -1]] as const)[turns]!;
  const [a, b, c, d] = [cos * across, sin * across, -sin * scale, cos * scale]; const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  return [a, b, c, d, view.width / 2 - a * cx - c * cy, view.height / 2 - b * cx - d * cy];
}
export const toScreen = ([a, b, c, d, e, f]: Matrix, [x, y]: Pair): Pair => [a * x + c * y + e, b * x + d * y + f];
export function toImage([a, b, c, d, e, f]: Matrix, [x, y]: Pair): Pair { const det = a * d - b * c; return [(d * (x - e) - c * (y - f)) / det, (a * (y - f) - b * (x - e)) / det]; }

// ---- Reading what comes from outside

const fail = (what: string): never => { throw new SketchError('unreadable', what); };
const record = (value: unknown, what: string) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail(what);
const text = (value: unknown, what: string, limit = 500) => typeof value === 'string' && value.length > 0 && value.length <= limit ? value : fail(what);
const optionalText = (value: unknown, what: string) => value === '' ? '' : text(value, what, 2000);
const list = (value: unknown, what: string, limit: number) => Array.isArray(value) && value.length <= limit ? value as unknown[] : fail(what);
const whole = (value: unknown, what: string) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : fail(what);
const numbers = (value: unknown, what: string, length?: number) => { const found = list(value, what, 100_000); return found.every(Number.isFinite) && (length === undefined || found.length === length) ? found as number[] : fail(what); };
const one = <T extends string>(value: unknown, options: readonly T[], what: string): T => options.includes(value as T) ? value as T : fail(what);
const rect = (value: unknown, what: string) => { const found = numbers(value, what, 4) as Rect; return found[2] > found[0] && found[3] > found[1] ? found : fail(what); };
const date = (value: unknown, what: string) => Number.isNaN(Date.parse(text(value, what))) ? fail(what) : value as string;
const origins = ['human-edit', 'model'] as const;

export function parseReference(value: unknown): ObservationRef {
  const item = record(value, 'observation');
  if (!/^sha256:[0-9a-f]{64}$/u.test(String(item.contentHash))) fail('observation.contentHash');
  return { id: text(item.id, 'observation.id'), contentHash: item.contentHash as string, cameraId: text(item.cameraId, 'observation.cameraId'), capturedAt: date(item.capturedAt, 'observation.capturedAt'), calibrationRevision: whole(item.calibrationRevision, 'observation.calibrationRevision') };
}
function parsePrimitive(value: unknown): Primitive {
  const item = record(value, 'primitive'); const kind = text(item.kind, 'primitive.kind');
  const common: Common = { id: text(item.id, 'primitive.id'), ...(item.role === undefined ? {} : { role: one(item.role, ['target', 'goal', 'grasp', 'inspect'] as const, 'primitive.role') }), ...(item.by === undefined ? {} : { by: one(item.by, origins, 'primitive.by') }) };
  if (kind === 'box') return { ...common, kind, xyxy: rect(item.xyxy, `primitive ${common.id}`) };
  if (kind === 'point') return { ...common, kind, xy: numbers(item.xy, `primitive ${common.id}`, 2) as Pair };
  // A shape this version doesn't know stays visible by name and keeps the plan from running.
  return { ...common, kind: 'unknown', name: kind === 'unknown' ? text(item.name, 'primitive.name') : kind };
}
const parseRelation = (value: unknown): Relation => { const item = record(value, 'relation'); return { id: text(item.id, 'relation.id'), kind: text(item.kind, 'relation.kind'), from: text(item.from, 'relation.from'), to: text(item.to, 'relation.to') }; };
function parseOp(value: unknown): PatchOp {
  const item = record(value, 'patch'); const op = one(item.op, ['add', 'update', 'remove', 'add-relation', 'remove-relation', 'set-reference', 'confirm-display'] as const, `patch ${String(item.op)}`);
  if (op === 'add' || op === 'update') return { op, primitive: parsePrimitive(item.primitive) };
  if (op === 'add-relation') return { op, relation: parseRelation(item.relation) };
  if (op === 'set-reference') return { op, observation: parseReference(item.observation) };
  if (op === 'confirm-display') return { op, displayAssetRevision: whole(item.displayAssetRevision, 'patch.displayAssetRevision') };
  return { op, id: text(item.id, 'patch.id') };
}
export function parsePatchRequest(value: unknown): PatchRequest {
  const item = record(value, 'request'); const provenance = record(item.provenance, 'provenance');
  return {
    schemaVersion: one(item.schemaVersion, ['0.1'] as const, 'schemaVersion'), type: one(item.type, ['sketch.patch.request'] as const, 'type'), eventId: text(item.eventId, 'eventId'), requestId: text(item.requestId, 'requestId'),
    sessionId: text(item.sessionId, 'sessionId'), taskId: text(item.taskId, 'taskId'), stepId: text(item.stepId, 'stepId'), sketchId: text(item.sketchId, 'sketchId'),
    referenceObservationId: text(item.referenceObservationId, 'referenceObservationId'), basePlanRevision: whole(item.basePlanRevision, 'basePlanRevision'), observation: parseReference(item.observation),
    displayAssetRevision: whole(item.displayAssetRevision, 'displayAssetRevision'), viewportRevision: whole(item.viewportRevision, 'viewportRevision'),
    patch: list(item.patch, 'patch', sketchLimits.ops).map(parseOp), provenance: { kind: one(provenance.kind, origins, 'provenance.kind'), ...(provenance.modelRunId === undefined ? {} : { modelRunId: text(provenance.modelRunId, 'provenance.modelRunId') }) },
  };
}
export function parseTarget(value: unknown): InspectionTarget {
  const item = record(value, 'target'); const target = parsePrimitive(item.target); const name = text(record(item.target, 'target').name, 'target.name');
  if (target.kind === 'unknown') return fail('target.kind');
  return { schemaVersion: one(item.schemaVersion, ['0.1'] as const, 'schemaVersion'), type: one(item.type, ['inspection.target'] as const, 'type'), sessionId: text(item.sessionId, 'sessionId'), sketchId: text(item.sketchId, 'sketchId'), planRevision: whole(item.planRevision, 'planRevision'), observation: parseReference(item.observation), target: target.kind === 'box' ? { id: target.id, name, kind: 'box', xyxy: target.xyxy } : { id: target.id, name, kind: 'point', xy: target.xy } };
}
const parseDisplay = (value: unknown): Display => { const item = record(value, 'display'); return { revision: whole(item.revision, 'display.revision'), crop: item.crop === null ? null : rect(item.crop, 'display.crop') }; };
export function parseObservation(value: unknown): Observation {
  const item = record(value, 'observation'); const reference = parseReference(item); const what = `observation ${reference.id}`;
  const image = item.image === null || item.image === undefined ? null : record(item.image, what); const depth = item.depth === undefined ? null : record(item.depth, what); const lens = item.intrinsics === undefined ? null : record(item.intrinsics, what);
  const size = (side: unknown) => { const found = whole(side, what); return found > 0 && found <= 20_000 ? found : fail(what); };
  const grid = depth && { columns: size(depth.columns), rows: size(depth.rows) };
  return {
    ...reference, width: size(item.width), height: size(item.height), source: one(item.source, ['live', 'recorded', 'fake', 'simulation', 'real'] as const, what),
    image: image && { mediaType: one(image.mediaType, ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'] as const, what), data: text(image.data, what, 40_000_000) },
    regions: list(item.regions ?? [], what, 500).map((entry) => { const region = record(entry, what); return { id: text(region.id, what), name: text(region.name, what), role: one(region.role, ['object', 'free', 'keepout', 'grasp', 'inspect'] as const, what), xyxy: rect(region.xyxy, what) }; }),
    ...(depth && grid ? { depth: { ...grid, metres: numbers(depth.metres, what, grid.columns * grid.rows) } } : {}),
    ...(lens ? { intrinsics: Object.fromEntries((['fx', 'fy', 'cx', 'cy'] as const).map((key) => [key, numbers([lens[key]], what)[0]!])) as Observation['intrinsics'] & object } : {}),
    ...(item.extrinsic === undefined ? {} : { extrinsic: numbers(item.extrinsic, what, 16) }), ...(item.frame === undefined ? {} : { frame: text(item.frame, what) }), ...(item.state === undefined ? {} : { state: numbers(item.state, what) }),
  };
}
export const executionStates = ['queued', 'submitted', 'running', 'cancel-requested', 'stopping', 'stopped', 'completed', 'failed', 'rejected', 'outcome-unknown'] as const satisfies readonly ExecutionState[];
function parseEvent(value: unknown): SketchEvent {
  const item = record(value, 'event'); const head = { eventId: text(item.eventId, 'eventId'), at: date(item.at, 'event.at') }; const id = (key: string) => text(item[key], `event.${key}`);
  switch (item.type) {
    case 'sketch.created': return { ...head, type: item.type, sketchId: id('sketchId'), name: id('name'), ...(item.revision === undefined ? {} : { revision: whole(item.revision, 'revision') }), reference: parseReference(item.reference), displayAssetRevision: whole(item.displayAssetRevision, 'displayAssetRevision'), primitives: list(item.primitives, 'primitives', sketchLimits.primitives).map(parsePrimitive), relations: list(item.relations, 'relations', sketchLimits.primitives).map(parseRelation), by: one(item.by, origins, 'by') };
    case 'sketch.patch': return { ...head, type: item.type, request: parsePatchRequest(item.request) };
    case 'sketch.history': return { ...head, type: item.type, sketchId: id('sketchId'), move: one(item.move, ['undo', 'redo'] as const, 'move') };
    case 'plan.requested': return { ...head, type: item.type, requestId: id('requestId'), sketchId: id('sketchId'), basePlanRevision: whole(item.basePlanRevision, 'basePlanRevision') };
    case 'plan.ended': return { ...head, type: item.type, requestId: id('requestId'), outcome: one(item.outcome, ['answered', 'aborted', 'failed'] as const, 'outcome') };
    case 'proposal.arrived': {
      const proposal = record(item.proposal, 'proposal'); const summary = proposal.summary === null ? null : record(proposal.summary, 'summary');
      return { ...head, type: item.type, proposal: { request: parsePatchRequest(proposal.request), settled: null, summary: summary && { goal: optionalText(summary.goal, 'summary'), target: optionalText(summary.target, 'summary'), constraint: optionalText(summary.constraint, 'summary'), evidence: optionalText(summary.evidence, 'summary') } } };
    }
    case 'proposal.dismissed': return { ...head, type: item.type, requestId: id('requestId') };
    case 'display.changed': return { ...head, type: item.type, display: parseDisplay(item.display) };
    case 'run.submitted': return { ...head, type: item.type, runId: id('runId'), purpose: one(item.purpose, ['simulate', 'execute'] as const, 'purpose'), sketchId: id('sketchId'), planRevision: whole(item.planRevision, 'planRevision') };
    case 'run.cancel-requested': return { ...head, type: item.type, runId: id('runId') };
    case 'run.state': return { ...head, type: item.type, runId: id('runId'), state: one(item.state, executionStates, 'state') };
    case 'target.sent': return { ...head, type: item.type, target: parseTarget(item.target) };
    default: return fail(`event ${String(item.type)}`);
  }
}
/** Reads a saved session. Its plans are worked out from the log again. */
export function parseSession(value: unknown): SketchSession {
  const item = record(value, 'session');
  const events = list(item.events, 'events', sketchLimits.events).map(parseEvent); const initialDisplay = parseDisplay(item.initialDisplay);
  const base: SketchSession = { id: text(item.id, 'session.id'), taskId: text(item.taskId, 'session.taskId'), stepId: text(item.stepId, 'session.stepId'), name: text(item.name, 'session.name'), instruction: optionalText(item.instruction, 'session.instruction'), observations: list(item.observations, 'observations', sketchLimits.observations).map(parseObservation), initialDisplay, display: initialDisplay, events, sketches: [], proposals: [] };
  const session = replay(base);
  if (session.events.length !== events.length || !session.sketches.length || session.sketches.length > sketchLimits.sketches) fail('events');
  return session;
}
