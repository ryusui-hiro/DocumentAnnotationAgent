import { isFinished, isPartial, type RunRecord } from '../runs/runs';
import { between, comparePlacements, fields, flipTurn, label, list, oneOf, parseTabletopInput, round, sceneProblems, text, toTable, type FakeTrouble, type SceneProblem, type TabletopInput, type TabletopRobot, type TabletopSample } from '../runs/tabletop';

export type Box = { x: number; y: number; width: number; height: number };
export type Boxes = Readonly<Record<string, Box>>;
/** `dx` and `dy` are millimetres to the right and down in the drawing, `yaw` clockwise degrees, `height` millimetres. */
export const variedFields = ['dx', 'dy', 'yaw', 'height'] as const;
export type VariedField = (typeof variedFields)[number];
export type Part = { id: string; role: 'object' | 'obstacle'; shape: 'box' | 'cylinder'; height: number | null; mass: number | null; targetId: string };
export type Range = { partId: string; field: VariedField; from: number; to: number; steps: number };
export type Policy = 'by-id' | 'taught';
export const robots: TabletopRobot[] = [
  { id: 'point-gripper-low', payload: 0.5, gripForce: 20, opening: 60, reach: 12, speed: 200, carryHeight: 60 },
  { id: 'point-gripper-high', payload: 0.5, gripForce: 20, opening: 60, reach: 12, speed: 200, carryHeight: 150 },
];
export type Variant = { id: string; values: Record<string, number>; origin: 'range' | 'person' | 'suggested'; basis: string[] };
/** Everything that is the same for every variant. */
export type Fixed = { scene: string; mmPerUnit: number; calibration: number; robot: string; policy: Policy; tolerance: number; pickNoise: number; seed: number; samplesPerSecond: number; parts: Part[] };
export type EvaluationDocument = { name: string; drawings: Record<string, { name: string; svg: string }>; fixed: Fixed; ranges: Range[]; variants: Variant[]; nextVariant: number };
/** The conditions of one variant: the same object is shown, saved and sent with the run. */
export type Spec = { contract: 1; variantId: string; changed: Array<{ key: string; value: number }>; fixed: Fixed };
export type EvaluationInput = { spec: Spec; scene: TabletopInput; trouble?: FakeTrouble };
export type EvaluationRun = RunRecord<EvaluationInput, TabletopSample>;
export const evaluationKind = 'astra-evaluation';
export const evaluationLimits = { variants: 100, steps: 20 } as const;

export const newEvaluation = (name: string, scene: string, svg: string): EvaluationDocument => ({ name, drawings: { [scene]: { name, svg } }, fixed: { scene, mmPerUnit: 1, calibration: 1, robot: robots[0]!.id, policy: 'by-id', tolerance: 8, pickNoise: 0, seed: 1, samplesPerSecond: 10, parts: [] }, ranges: [], variants: [{ id: 'V1', values: {}, origin: 'person', basis: [] }], nextVariant: 2 });
export const exampleEvaluation = (scene: string, svg: string): EvaluationDocument => {
  const document = newEvaluation('evaluation-desk', scene, svg); const part = (id: string, role: Part['role'], height: number, targetId = ''): Part => ({ id, role, shape: 'box', height, mass: role === 'object' ? 0.1 : null, targetId });
  return { ...document, fixed: { ...document.fixed, policy: 'taught', parts: [part('cup-a', 'object', 50, 'slot'), part('cup-b', 'object', 50), part('bin', 'obstacle', 40), part('post-top', 'obstacle', 120), part('post-bottom', 'obstacle', 120)] }, variants: [], nextVariant: 1, ranges: [{ partId: 'cup-a', field: 'dy', from: 0, to: -20, steps: 5 }, { partId: 'post-bottom', field: 'dy', from: 0, to: -30, steps: 4 }] };
};

export const keyOf = (partId: string, field: VariedField) => `${partId}.${field}`;
const sameValues = (a: Record<string, number>, b: Record<string, number>) => { const keys = new Set([...Object.keys(a), ...Object.keys(b)]); return [...keys].every((key) => a[key] === b[key]); };
export const gridSize = (ranges: Range[]) => ranges.reduce((total, { steps }) => total * steps, 1);
/** Every combination of the ranges. Variants that were run stay; asking for more than the limit is refused, not cut short. */
export function generateVariants(document: EvaluationDocument, usedIds: ReadonlySet<string>): EvaluationDocument {
  const { ranges } = document;
  if (!ranges.length) throw new Error('No condition varies.');
  if (ranges.some(({ steps }) => !Number.isInteger(steps) || steps < 1 || steps > evaluationLimits.steps)) throw new Error(`Steps must be 1–${evaluationLimits.steps}.`);
  const kept = document.variants.filter(({ id, origin }) => usedIds.has(id) || origin !== 'range');
  if (kept.length + gridSize(ranges) > evaluationLimits.variants) throw new Error(`Up to ${evaluationLimits.variants} variants fit; this would make ${kept.length + gridSize(ranges)}.`);
  let grid: Array<Record<string, number>> = [{}];
  for (const { partId, field, from, to, steps } of ranges) grid = grid.flatMap((values) => Array.from({ length: steps }, (_, index) => ({ ...values, [keyOf(partId, field)]: round(steps === 1 ? from : from + (to - from) * index / (steps - 1)) })));
  let next = document.nextVariant;
  const known = [...kept, ...document.variants.filter((variant) => !kept.includes(variant) && grid.some((values) => sameValues(values, variant.values)))];
  const made = grid.filter((values) => !known.some((variant) => sameValues(variant.values, values))).map((values): Variant => ({ id: `V${next++}`, values, origin: 'range', basis: [] }));
  return { ...document, variants: [...known, ...made], nextVariant: next };
}
export function addVariant(document: EvaluationDocument, values: Record<string, number>, origin: Variant['origin'], basis: string[] = []): EvaluationDocument {
  if (document.variants.length >= evaluationLimits.variants) throw new Error(`Up to ${evaluationLimits.variants} variants fit.`);
  return { ...document, variants: [...document.variants, { id: `V${document.nextVariant}`, values, origin, basis }], nextVariant: document.nextVariant + 1 };
}

export const specOf = (document: Pick<EvaluationDocument, 'fixed'>, variant: Variant): Spec => ({ contract: 1, variantId: variant.id, changed: Object.keys(variant.values).sort().map((key) => ({ key, value: variant.values[key]! })), fixed: document.fixed });
export const sameSpec = (a: Spec, b: Spec) => JSON.stringify(parseSpec(a)) === JSON.stringify(parseSpec(b));
export const versionsOf = ({ fixed, variantId }: Spec) => ({ scene: fixed.scene, calibration: String(fixed.calibration), robot: fixed.robot, policy: fixed.policy, seed: String(fixed.seed), variant: variantId });

export type VariantProblem = { code: SceneProblem['code'] | 'not-found' | 'no-height' | 'no-mass' | 'no-target' | 'bad-value'; ids: string[] };
/** A small repeatable generator, so a seed always gives the same pick points on every runner. */
function* noise(seed: number) { let state = seed >>> 0; for (;;) { state = (state + 0x6d2b79f5) >>> 0; let value = Math.imul(state ^ (state >>> 15), 1 | state); value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value; yield (((value ^ (value >>> 14)) >>> 0) / 4294967296) * 2 - 1; } }
/** Builds the scene of a variant from the drawing, or says why it can't be built. */
export function buildScene(spec: Spec, boxes: Boxes, bounds: Box): { scene: TabletopInput | null; problems: VariantProblem[] } {
  const { fixed, changed } = spec; const mm = fixed.mmPerUnit; const problems: VariantProblem[] = [];
  const offset = (partId: string, field: VariedField) => changed.find(({ key }) => key === keyOf(partId, field))?.value;
  const middle = (box: Box) => toTable({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, mm);
  for (const { key } of changed) if (!fixed.parts.some(({ id }) => variedFields.some((field) => keyOf(id, field) === key))) problems.push({ code: 'not-found', ids: [key] });
  const placed = fixed.parts.flatMap((part) => {
    const box = boxes[part.id]; const height = offset(part.id, 'height') ?? part.height;
    if (!box) { problems.push({ code: 'not-found', ids: [part.id] }); return []; }
    if (!height) { problems.push({ code: 'no-height', ids: [part.id] }); return []; }
    if (part.role === 'object' && !part.mass) { problems.push({ code: 'no-mass', ids: [part.id] }); return []; }
    if (part.targetId && !boxes[part.targetId]) problems.push({ code: 'no-target', ids: [part.id, part.targetId] });
    const base = middle(box);
    return [{ part, base, body: { id: part.id, x: round(base.x + (offset(part.id, 'dx') ?? 0)), y: round(base.y - (offset(part.id, 'dy') ?? 0)), yaw: flipTurn(offset(part.id, 'yaw') ?? 0), width: round(box.width * mm), depth: round(box.height * mm), height } }];
  });
  const goals = placed.filter(({ part }) => part.role === 'object' && part.targetId);
  if (!goals.length && !problems.length) problems.push({ code: 'no-target', ids: [] });
  if (problems.length) return { scene: null, problems };
  const random = noise(fixed.seed); const jitter = () => fixed.pickNoise * random.next().value!;
  const input: TabletopInput = {
    contract: 1, table: { ...middle(bounds), width: round(bounds.width * mm), depth: round(bounds.height * mm) }, robot: robots.find(({ id }) => id === fixed.robot)!, samplesPerSecond: fixed.samplesPerSecond,
    objects: placed.filter(({ part }) => part.role === 'object').map(({ part, body }) => ({ ...body, shape: part.shape, mass: part.mass!, friction: 0.5 })), obstacles: placed.filter(({ part }) => part.role === 'obstacle').map(({ body }) => body),
    // A taught robot goes back to where things stood in the drawing. One that finds things by id follows them.
    operations: goals.map(({ part, base, body }) => { const from = fixed.policy === 'taught' ? base : body; return { operationId: `move-${part.id}`, objectId: part.id, pick: { x: round(from.x + jitter()), y: round(from.y + jitter()) }, place: { ...middle(boxes[part.targetId]!), yaw: 0 }, tolerance: fixed.tolerance, maxTurn: 15 }; }),
  };
  try { parseTabletopInput(input); } catch { return { scene: null, problems: [{ code: 'bad-value', ids: [] }] }; }
  const found = sceneProblems(input);
  return { scene: found.length ? null : input, problems: found };
}

export type Category = 'success' | 'unmet' | 'error' | 'invalid' | 'unfinished';
export const categories: Category[] = ['success', 'unmet', 'error', 'invalid', 'unfinished'];
export type VariantState = { variant: Variant; spec: Spec; scene: TabletopInput | null; problems: VariantProblem[]; run: EvaluationRun | null; category: Category };
export const categoryOf = (run: EvaluationRun): Category => run.status === 'error' ? 'error' : !isFinished(run) || isPartial(run) || run.status === 'cancelled' ? 'unfinished' : run.status === 'passed' ? 'success' : 'unmet';
/** Each variant with its latest run under exactly these conditions. A run under earlier conditions does not count here. */
export function variantStates(document: EvaluationDocument, runs: readonly EvaluationRun[], boxes: Boxes, bounds: Box): VariantState[] {
  return document.variants.map((variant) => {
    const spec = specOf(document, variant); const { scene, problems } = buildScene(spec, boxes, bounds);
    const run = [...runs].reverse().find(({ manifest }) => manifest.input.spec.variantId === variant.id && sameSpec(manifest.input.spec, spec)) ?? null;
    return { variant, spec, scene, problems, run, category: run ? categoryOf(run) : problems.length ? 'invalid' : 'unfinished' };
  });
}
export type Report = { total: number; counts: Record<Category, number>; variants: Array<{ id: string; category: Category; runId: string; problems: string[] }>; videoQuality: null; realRobot: null };
/**
 * Counts every variant, whatever the list is filtered to. The quality of generated video and the result on a real robot
 * are other questions; nothing here measures them, so they have no value.
 */
export function reportOf(states: readonly VariantState[]): Report {
  const counts = Object.fromEntries(categories.map((category) => [category, states.filter((state) => state.category === category).length])) as Record<Category, number>;
  return { total: states.length, counts, variants: states.map(({ variant, category, run, problems }) => ({ id: variant.id, category, runId: run?.manifest.runId ?? '', problems: problems.map(({ code, ids }) => [code, ...ids].join(' ')) })), videoQuality: null, realRobot: null };
}
/** What one press starts: variants that can run and have no result yet, up to the chosen number. */
export const nextBatch = (states: readonly VariantState[], limit: number) => states.filter(({ scene, run }) => scene && (!run || run.status === 'cancelled')).slice(0, Math.max(0, limit));

export type Suggestion = { key: string; values: Record<string, number>; basis: string[]; between: [string, string] };
/** Conditions half way between a success and a failure that differ in one value. A rule, not a model. */
export function suggestNear(states: readonly VariantState[], count = 5): Suggestion[] {
  const found: Suggestion[] = [];
  const good = states.filter(({ category }) => category === 'success'); const bad = states.filter(({ category }) => category === 'unmet');
  const pairs = good.flatMap((pass) => bad.flatMap((miss) => {
    const keys = [...new Set([...Object.keys(pass.variant.values), ...Object.keys(miss.variant.values)])].filter((key) => pass.variant.values[key] !== miss.variant.values[key]); const [key] = keys;
    if (keys.length !== 1 || pass.variant.values[key!] === undefined || miss.variant.values[key!] === undefined) return [];
    return [{ key: key!, pass, miss, gap: Math.abs(pass.variant.values[key!]! - miss.variant.values[key!]!) }];
  })).sort((a, b) => a.gap - b.gap);
  for (const { key, pass, miss, gap } of pairs) {
    const [a, b] = [pass.variant.values[key]!, miss.variant.values[key]!]; const values = { ...pass.variant.values, [key]: round((a + b) / 2) };
    // Only where nothing was tried in between, and not finer than half a unit.
    if (gap < 1 || states.some(({ variant }) => sameValues({ ...variant.values, [key]: 0 }, { ...values, [key]: 0 }) && variant.values[key]! > Math.min(a, b) && variant.values[key]! < Math.max(a, b)) || found.some((other) => sameValues(other.values, values))) continue;
    found.push({ key, values, basis: [pass.run!.manifest.runId, miss.run!.manifest.runId], between: [pass.variant.id, miss.variant.id] });
    if (found.length >= count) break;
  }
  return found;
}

export type Failure = { result: string; objectId: string; graspedId: string; near: string; at: { x: number; y: number; t: number } | null };
/** Where on the drawing a run went wrong, and the closest thing there. */
export function failureOf(run: EvaluationRun): Failure | null {
  const { scene } = run.manifest.input; const placement = comparePlacements(scene, run.samples).find(({ result, at }) => result !== 'done' && at); if (!placement?.at) return null;
  const at = placement.at; const away = (item: { x: number; y: number; width: number; depth: number }) => Math.hypot(Math.max(0, Math.abs(item.x - at.x) - item.width / 2), Math.max(0, Math.abs(item.y - at.y) - item.depth / 2));
  const near = placement.result === 'dropped' ? [...scene.obstacles].sort((a, b) => away(a) - away(b))[0]?.id ?? '' : '';
  return { result: placement.result, objectId: placement.objectId, graspedId: placement.graspedId, near, at };
}
export const eventsOf = (run: EvaluationRun) => run.samples.filter(({ data }) => data.event !== 'pose').map(({ data }) => data);
/** Conditions that are not the same in two runs, changed and fixed ones alike. */
export function differences(a: Spec, b: Spec): Array<{ key: string; values: [string, string] }> {
  const flat = (spec: Spec): Record<string, string> => ({
    ...Object.fromEntries(Object.entries(spec.fixed).filter(([key]) => key !== 'parts').map(([key, value]) => [key, String(value)])),
    ...Object.fromEntries(spec.fixed.parts.flatMap((part) => [[`${part.id}.height`, String(part.height)], [`${part.id}.mass`, String(part.mass)], [`${part.id}.role`, part.role], [`${part.id}.target`, part.targetId]])),
    ...Object.fromEntries(spec.changed.map(({ key, value }) => [key, String(value)])),
  });
  const [first, second] = [flat(a), flat(b)];
  return [...new Set([...Object.keys(first), ...Object.keys(second)])].filter((key) => first[key] !== second[key]).map((key) => ({ key, values: [first[key] ?? '—', second[key] ?? '—'] }));
}

const parsePart = (value: unknown): Part => { const item = fields(value, 'part', ['id', 'role', 'shape', 'height', 'mass', 'targetId']); return { id: label(item.id, 'part'), role: oneOf(item.role, 'role', ['object', 'obstacle']), shape: oneOf(item.shape, 'shape', ['box', 'cylinder']), height: item.height === null ? null : between(item.height, 'height', 0, 1000), mass: item.mass === null ? null : between(item.mass, 'mass', 0, 100), targetId: text(item.targetId, 'target') }; };
function parseFixed(value: unknown): Fixed {
  const item = fields(value, 'fixed conditions', ['scene', 'mmPerUnit', 'calibration', 'robot', 'policy', 'tolerance', 'pickNoise', 'seed', 'samplesPerSecond', 'parts']);
  return { scene: text(item.scene, 'scene'), mmPerUnit: between(item.mmPerUnit, 'scale', 0, 1000), calibration: between(item.calibration, 'scale version', 1, 1e6), robot: oneOf(item.robot, 'robot', robots.map(({ id }) => id)), policy: oneOf(item.policy, 'policy', ['by-id', 'taught']), tolerance: between(item.tolerance, 'tolerance', 0, 1000), pickNoise: between(item.pickNoise, 'position noise', 0, 1000), seed: between(item.seed, 'seed', 0, 4294967295), samplesPerSecond: between(item.samplesPerSecond, 'sample rate', 1, 60), parts: list(item.parts, 'parts', 80, parsePart) };
}
export function parseSpec(value: unknown): Spec {
  const item = fields(value, 'conditions', ['contract', 'variantId', 'changed', 'fixed']); if (item.contract !== 1) throw new Error('No valid contract version.');
  return { contract: 1, variantId: label(item.variantId, 'variant'), changed: list(item.changed, 'changed conditions', 320, (entry) => { const change = fields(entry, 'changed condition', ['key', 'value']); return { key: label(change.key, 'condition'), value: between(change.value, 'value', -10_000, 10_000) }; }), fixed: parseFixed(item.fixed) };
}
/** `report` is written for readers of the file; it is always counted again from the runs. */
export function parseEvaluationDocument(value: unknown): EvaluationDocument {
  const item = fields(value, 'evaluation', ['name', 'drawings', 'fixed', 'ranges', 'variants', 'nextVariant', 'report']);
  return {
    name: text(item.name, 'name', 500), drawings: Object.fromEntries(Object.entries(fields(item.drawings, 'drawings', Object.keys(item.drawings ?? {}))).map(([key, entry]) => { const drawing = fields(entry, 'drawing', ['name', 'svg']); return [key, { name: text(drawing.name, 'drawing name', 500), svg: text(drawing.svg, 'drawing', 5_000_000) }]; })), fixed: parseFixed(item.fixed),
    ranges: list(item.ranges, 'ranges', 320, (entry) => { const range = fields(entry, 'range', ['partId', 'field', 'from', 'to', 'steps']); return { partId: label(range.partId, 'part'), field: oneOf(range.field, 'condition', variedFields), from: between(range.from, 'range', -10_000, 10_000), to: between(range.to, 'range', -10_000, 10_000), steps: between(range.steps, 'steps', 0, 1000) }; }),
    variants: list(item.variants, 'variants', evaluationLimits.variants, (entry) => { const variant = fields(entry, 'variant', ['id', 'values', 'origin', 'basis']); return { id: label(variant.id, 'variant'), values: Object.fromEntries(Object.entries(fields(variant.values, 'values', Object.keys(variant.values ?? {}))).map(([key, number]) => [key, between(number, 'value', -10_000, 10_000)])), origin: oneOf(variant.origin, 'origin', ['range', 'person', 'suggested']), basis: list(variant.basis, 'basis', 10, (id) => text(id, 'basis')) }; }),
    nextVariant: between(item.nextVariant, 'next variant', 1, 1e6),
  };
}
export function parseEvaluationInput(value: unknown): EvaluationInput {
  const item = fields(value, 'run input', ['spec', 'scene', 'trouble']);
  return { spec: parseSpec(item.spec), scene: parseTabletopInput(item.scene), ...(item.trouble === undefined ? {} : { trouble: oneOf<FakeTrouble>(item.trouble, 'fault', ['none', 'silent', 'lost', 'gaps', 'repeats', 'crash']) }) };
}
