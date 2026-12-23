import { isPartial, digest, type RunRecord } from '../runs/runs';
import { between, comparePlacements, fields, flipTurn, label, list, oneOf, parseTabletopInput, round, sceneProblems, text, toTable, type FakeTrouble, type Placement, type SceneProblem, type TabletopInput, type TabletopObstacle, type TabletopRobot, type TabletopSample } from '../runs/tabletop';
import { prepareSvg } from '../widgets/svgDocument';

export type Box = { x: number; y: number; width: number; height: number };
export type Boxes = Readonly<Record<string, Box>>;
export type Role = 'instruction' | 'observation' | 'goal';
export const roles: Role[] = ['instruction', 'observation', 'goal'];
/** A number and where it came from. An unknown stays unknown until a person or a document gives it. */
export type Fact = { value: number | null; source: 'document' | 'estimate' | 'person' | 'unknown' };
export type Part = { id: string; shape: 'box' | 'cylinder'; height: Fact; mass: Fact };
export type Done = { kind: 'position'; tolerance: number } | { kind: 'look'; text: string } | { kind: 'none' };
export type Card = {
  id: string; partId: string; action: 'place' | 'fasten';
  /** `goal` follows the drawing of the finished state. `fixed` keeps its own numbers, in drawing units and clockwise degrees. */
  target: { kind: 'goal' } | { kind: 'fixed'; x: number; y: number; yaw: number };
  after: string[]; start: string; done: Done; open: string;
  evidence: { source: string; elementId: string; quote: string } | null;
  origin: 'candidate' | 'person';
  /** Fields a person set. A new candidate never replaces them. */
  edited: CardField[];
};
export type CardField = 'partId' | 'action' | 'target' | 'after' | 'start' | 'done' | 'open' | 'evidence';
export type StoryDocument = {
  name: string; drawings: Record<string, { name: string; svg: string }>; sources: Record<Role, string>;
  observation: { id: string; at: string }; mmPerUnit: number; calibration: number;
  trayId: string; trayWall: Fact; parts: Part[]; cards: Card[]; dismissed: string[]; plan: number;
};
export type StoryInput = { plan: number; cards: Card[]; skipped: Array<{ cardId: string; problems: CardProblem[] }>; omitted: string[]; observation: { id: string; at: string }; mmPerUnit: number; scene: TabletopInput; trouble?: FakeTrouble };
export type StoryRun = RunRecord<StoryInput, TabletopSample>;
export const storyKind = 'astra-storyboard';
export const storyRobot: TabletopRobot = { id: 'point-gripper-60', payload: 0.5, gripForce: 20, opening: 60, reach: 15, speed: 200, carryHeight: 80 };
const unknown: Fact = { value: null, source: 'unknown' };

export const newStory = (name: string): StoryDocument => ({ name, drawings: {}, sources: { instruction: '', observation: '', goal: '' }, observation: { id: '', at: '' }, mmPerUnit: 1, calibration: 1, trayId: '', trayWall: unknown, parts: [], cards: [], dismissed: [], plan: 1 });
/** Puts a drawing in one place. A new observation gets its own id and time, even when the picture is the same. */
export async function withDrawing(document: StoryDocument, role: Role, name: string, svg: string, now = new Date(), id: string = crypto.randomUUID()): Promise<StoryDocument> {
  const key = (await digest(svg)).slice(0, 16);
  return { ...document, drawings: { ...document.drawings, [key]: { name, svg } }, sources: { ...document.sources, [role]: key }, ...(role === 'observation' ? { observation: { id, at: now.toISOString() } } : {}) };
}

export type Drawing = { bounds: Box; ids: string[]; round: string[]; lines: Array<{ elementId: string; text: string }> };
export function readDrawing(svg: string, parser: Pick<DOMParser, 'parseFromString'>): Drawing {
  const { root, elements } = prepareSvg(svg, parser); const view = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number);
  const size = (name: string) => Number.parseFloat(root.getAttribute(name) ?? '') || 0;
  const [x, y, width, height] = view?.length === 4 ? view as [number, number, number, number] : [0, 0, size('width') || 300, size('height') || 150];
  const all = [...elements];
  return { bounds: { x, y, width, height }, ids: all.map(([id]) => id), round: all.filter(([, element]) => element.localName === 'circle').map(([id]) => id), lines: all.filter(([, element]) => element.localName === 'text').map(([elementId, element]) => ({ elementId, text: (element.textContent ?? '').replace(/\s+/gu, ' ').trim() })) };
}

/** What candidates were made from. When any of it has changed since, they are not used. */
export type Basis = Record<Role, string> & { observationId: string; calibration: number };
export const basisOf = (document: StoryDocument): Basis => ({ ...document.sources, observationId: document.observation.id, calibration: document.calibration });
export type ProposalRequest = { basis: Basis; lines: Drawing['lines']; round: string[]; observed: Boxes; goal: Boxes };
export type Proposal = { basis: Basis; trayId: string; trayWall: Fact; parts: Part[]; cards: Card[] };
/** Suggests cards. A model could stand behind this; the one here follows fixed rules and costs nothing. */
export interface CardProvider { readonly id: string; propose(request: ProposalRequest): Promise<Proposal> }

const near = (a: number, b: number) => Math.abs(a - b) <= 0.5;
const contains = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
const mentions = (line: string, id: string) => new RegExp(`(^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}($|[^\\w-])`, 'u').test(line);
const numberIn = (line: string, pattern: RegExp): Fact => { const match = pattern.exec(line); return match ? { value: Number(match[1]), source: 'document' } : unknown; };
/** A part is something with the same id in both drawings that has moved. Text that names it becomes its evidence. */
export function proposeByRules({ basis, lines, round: rounds, observed, goal }: ProposalRequest): Proposal {
  const moved = Object.keys(observed).filter((id) => goal[id] && !(near(goal[id].x, observed[id]!.x) && near(goal[id].y, observed[id]!.y)));
  const trays = Object.keys(goal).filter((id) => observed[id] && !moved.includes(id) && moved.length > 0 && moved.every((part) => contains(goal[id]!, goal[part]!)));
  const area = (id: string) => goal[id]!.width * goal[id]!.height; const trayId = trays.sort((a, b) => area(a) - area(b))[0] ?? '';
  const partIds = moved.filter((id) => !lines.some(({ elementId }) => elementId === id) && lines.some(({ text: line }) => mentions(line, id)));
  const named = partIds.length ? partIds : moved;
  const isStep = (line: string) => /^\s*\d+[.)．]/u.test(line);
  const parts = named.map((id): Part => { const facts = lines.filter(({ text: line }) => !isStep(line) && mentions(line, id)).map(({ text: line }) => line).join(' '); return { id, shape: rounds.includes(id) ? 'cylinder' : 'box', height: numberIn(facts, /(?:height|高さ)\s*(\d+(?:\.\d+)?)\s*mm/iu), mass: ((fact) => fact.value === null ? { value: null, source: 'estimate' as const } : { ...fact, value: fact.value / 1000 })(numberIn(facts, /(\d+(?:\.\d+)?)\s*g\b/u)) }; });
  const cards: Card[] = [];
  const make = (partId: string, action: Card['action'], line?: Drawing['lines'][number]): void => {
    const id = `${action}-${partId}`; if (cards.some((card) => card.id === id)) return;
    const tolerance = line && /(?:within|±)\s*(\d+(?:\.\d+)?)\s*mm|(\d+(?:\.\d+)?)\s*mm\s*以内/iu.exec(line.text);
    const done: Done = tolerance ? { kind: 'position', tolerance: Number(tolerance[1] ?? tolerance[2]) } : line && /check|confirm|確認/iu.test(line.text) ? { kind: 'look', text: line.text.replace(/^.*?(?=check|confirm)/iu, '') } : { kind: 'none' };
    cards.push({ id, partId, action, target: { kind: 'goal' }, after: cards.length ? [cards.at(-1)!.id] : [], start: '', done, open: '', evidence: line ? { source: basis.instruction, elementId: line.elementId, quote: line.text } : null, origin: 'candidate', edited: [] });
  };
  for (const line of lines.filter(({ text: value }) => isStep(value))) {
    // The first part a step names is the one it moves.
    const partId = named.filter((id) => mentions(line.text, id)).sort((a, b) => line.text.indexOf(a) - line.text.indexOf(b))[0];
    if (partId) make(partId, /fasten|tighten|screw|締め|固定/iu.test(line.text) ? 'fasten' : 'place', line);
  }
  for (const id of named) make(id, 'place');
  return { basis, trayId, trayWall: numberIn(lines.map(({ text: line }) => line).join(' '), /(?:wall height|壁の高さ)\s*(\d+(?:\.\d+)?)\s*mm/iu), parts, cards };
}
export const ruleProvider = (delayMs = 400): CardProvider => ({ id: 'rules-1', propose: async (request) => { await new Promise((resolve) => setTimeout(resolve, delayMs)); return proposeByRules(request); } });

const mergeFact = (old: Fact | undefined, next: Fact) => old && (old.source === 'person' || (old.source === 'document' && next.source !== 'document')) ? old : next;
/** Takes candidates in without losing what a person changed or the evidence a card had. Null: made from something older. */
export function mergeProposal(document: StoryDocument, proposal: Proposal): StoryDocument | null {
  const now = basisOf(document);
  if ((Object.keys(now) as Array<keyof Basis>).some((key) => now[key] !== proposal.basis[key])) return null;
  const parts = proposal.parts.map((part) => { const old = document.parts.find(({ id }) => id === part.id); return { ...part, height: mergeFact(old?.height, part.height), mass: mergeFact(old?.mass, part.mass) }; });
  const fresh = proposal.cards.filter(({ id }) => !document.dismissed.includes(id));
  const kept = document.cards.map((card) => {
    const next = fresh.find(({ id }) => id === card.id);
    if (!next) return card.origin === 'person' || card.edited.length ? card : null;
    return { ...next, ...Object.fromEntries(card.edited.map((field) => [field, card[field]])), evidence: card.edited.includes('evidence') ? card.evidence : next.evidence ?? card.evidence, origin: card.origin, edited: card.edited };
  }).filter((card): card is Card => card !== null);
  const cards = [...kept, ...fresh.filter(({ id }) => !document.cards.some((card) => card.id === id))]; const ids = new Set(cards.map(({ id }) => id));
  // An order a person set stays as it is, even when it now points at nothing: the card then says so.
  return { ...document, trayId: proposal.trayId, trayWall: mergeFact(document.trayWall, proposal.trayWall), parts: [...parts, ...document.parts.filter((old) => cards.some(({ partId }) => partId === old.id) && !parts.some(({ id }) => id === old.id))], cards: cards.map((card) => card.edited.includes('after') ? card : { ...card, after: card.after.filter((id) => ids.has(id)) }) };
}
export const editCard = (document: StoryDocument, cardId: string, patch: Partial<Pick<Card, CardField>>): StoryDocument => ({ ...document, cards: document.cards.map((card) => card.id !== cardId ? card : { ...card, ...patch, edited: [...new Set([...card.edited, ...Object.keys(patch) as CardField[]])] }) });

export type CardProblem = 'not-found' | 'no-target' | 'duplicate' | 'cycle' | 'after-missing' | 'no-done' | 'no-height' | 'unsupported' | 'waits' | Exclude<SceneProblem['code'], 'too-long'>;
export type Planned = { card: Card; problems: CardProblem[]; from: { x: number; y: number } | null; to: { x: number; y: number; yaw: number } | null };
const middle = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
/** 0.6 g/cm³, about that of wood. Shown as an estimate wherever it is used. */
const estimatedMass = (width: number, depth: number, height: number) => Math.max(0.001, round(width * depth * height * 0.6e-6));

export function massOf(document: StoryDocument, partId: string, box: Box | undefined): number | null {
  const part = document.parts.find(({ id }) => id === partId); if (!part) return null;
  return part.mass.value ?? (box && part.height.value ? estimatedMass(box.width * document.mmPerUnit, box.height * document.mmPerUnit, part.height.value) : null);
}

/** The dry run: which object each card means, where it goes, in what order, and why a card can't be done. */
export function planStory(document: StoryDocument, observed: Boxes, goal: Boxes, bounds: Box): { cards: Planned[]; scene: TabletopInput | null; omitted: string[] } {
  const mm = document.mmPerUnit; const { cards } = document; const known = new Map(cards.map((card) => [card.id, card]));
  const reaches = (from: Card, id: string, seen = new Set<string>()): boolean => from.after.some((next) => next === id || (!seen.has(next) && (seen.add(next), known.has(next) && reaches(known.get(next)!, id, seen))));
  const order: Card[] = []; const waiting = [...cards];
  while (waiting.length) { const index = waiting.findIndex((card) => card.after.every((id) => !known.has(id) || order.some((other) => other.id === id))); order.push(...waiting.splice(Math.max(0, index), 1)); }
  const tray = observed[document.trayId]; const goalTray = goal[document.trayId];
  const planned = order.map((card): Planned => {
    const problems: CardProblem[] = []; const from = observed[card.partId]; const aim = goal[card.partId]; const part = document.parts.find(({ id }) => id === card.partId);
    if (!from || !part) problems.push('not-found');
    if (card.target.kind === 'goal' && !aim) problems.push('no-target');
    if (card.action === 'place' && cards.some((other) => other !== card && other.action === 'place' && other.partId === card.partId)) problems.push('duplicate');
    if (reaches(card, card.id)) problems.push('cycle');
    if (card.after.some((id) => !known.has(id))) problems.push('after-missing');
    if (card.done.kind === 'none' || (card.done.kind === 'look' && !card.done.text.trim()) || (card.done.kind === 'position' && !(card.done.tolerance > 0))) problems.push('no-done');
    if (card.action !== 'place') problems.push('unsupported'); else if (part && part.height.value === null) problems.push('no-height');
    let to: Planned['to'] = null;
    if (card.target.kind === 'fixed') to = { x: card.target.x, y: card.target.y, yaw: card.target.yaw };
    else if (aim && from) {
      // The tray may stand somewhere else than in the drawing of the finished state.
      const shift = tray && goalTray ? { x: tray.x - goalTray.x, y: tray.y - goalTray.y } : { x: 0, y: 0 }; const centre = middle(aim);
      const turned = !near(from.width, from.height) && near(from.width, aim.height) && near(from.height, aim.width);
      to = { x: round(centre.x + shift.x), y: round(centre.y + shift.y), yaw: turned ? 90 : 0 };
    }
    return { card, problems, from: from ? middle(from) : null, to };
  });
  const omitted: string[] = [];
  const objects: TabletopInput['objects'] = document.parts.flatMap((part) => {
    const box = observed[part.id]; const height = part.height.value;
    if (!box) return [];
    if (!height) { omitted.push(part.id); return []; }
    const [width, depth] = [round(box.width * mm), round(box.height * mm)];
    return [{ id: part.id, shape: part.shape, width, depth, height, mass: massOf(document, part.id, box)!, friction: 0.5, ...toTable(middle(box), mm), yaw: 0 }];
  });
  const obstacles: TabletopObstacle[] = [];
  if (tray && document.trayWall.value) {
    const wall = 4; const at = toTable(middle(tray), mm); const [width, depth] = [tray.width * mm, tray.height * mm]; const height = document.trayWall.value;
    for (const [side, x, y, w, d] of [['left', -(width + wall) / 2, 0, wall, depth], ['right', (width + wall) / 2, 0, wall, depth], ['top', 0, (depth + wall) / 2, width + 2 * wall, wall], ['bottom', 0, -(depth + wall) / 2, width + 2 * wall, wall]] as const) obstacles.push({ id: `${document.trayId}/${side}`, x: round(at.x + x), y: round(at.y + y), width: round(w), depth: round(d), height, yaw: 0 });
  } else if (document.trayId) omitted.push(document.trayId);
  const build = (): TabletopInput => ({
    contract: 1, table: { ...toTable(middle(bounds), mm), width: round(bounds.width * mm), depth: round(bounds.height * mm) }, robot: storyRobot, objects, obstacles, samplesPerSecond: 10,
    operations: planned.filter(({ problems }) => !problems.length).map(({ card, from, to }) => ({ operationId: card.id, objectId: card.partId, pick: toTable(from!, mm), place: { ...toTable(to!, mm), yaw: flipTurn(to!.yaw) }, tolerance: card.done.kind === 'position' ? card.done.tolerance : 10, maxTurn: 10 })),
  });
  // A card that can't run stops every card that comes after it.
  const settle = () => { for (const item of planned) if (!item.problems.length && item.card.after.some((id) => planned.find(({ card }) => card.id === id)?.problems.length)) item.problems.push('waits'); };
  settle();
  for (const { code, ids } of sceneProblems(build())) for (const item of planned) if (code !== 'too-long' && item.card.action === 'place' && (item.card.partId === ids[0] || (code === 'overlap' && item.card.partId === ids[1])) && !item.problems.includes(code)) item.problems.push(code);
  settle();
  const scene = build();
  return { cards: planned, scene: scene.operations.length ? scene : null, omitted };
}

export function storyInput(document: StoryDocument, plan: ReturnType<typeof planStory>, runId: string, trouble?: FakeTrouble): StoryInput {
  if (!plan.scene) throw new Error('No card can be run.');
  // The operation belongs to this run only, so sending it again can't repeat the movement and a new run is told apart.
  const scene = { ...plan.scene, operations: plan.scene.operations.map((operation) => ({ ...operation, operationId: `${runId}:${operation.operationId}` })) };
  return { plan: document.plan, cards: plan.cards.map(({ card }) => card), skipped: plan.cards.filter(({ problems }) => problems.length).map(({ card, problems }) => ({ cardId: card.id, problems })), omitted: plan.omitted, observation: document.observation, mmPerUnit: document.mmPerUnit, scene, ...(trouble && trouble !== 'none' ? { trouble } : {}) };
}
export const storyVersions = (document: StoryDocument) => ({ plan: String(document.plan), ...document.sources, observationId: document.observation.id, calibration: String(document.calibration) });
/** Whether a run answers for what is on screen now. An older plan, observation or scale does not. */
export const runApplies = (run: StoryRun, document: StoryDocument) => Object.entries(storyVersions(document)).every(([key, value]) => run.manifest.versions[key] === value);
/** Every edit after a run makes the next plan revision; the run keeps the one it was started with. */
export const revise = (before: StoryDocument, next: StoryDocument, runs: readonly StoryRun[]): StoryDocument => ({ ...next, plan: Math.max(before.plan, ...runs.map(({ manifest }) => manifest.input.plan + 1)) });

export type CardResult = { card: Card; status: 'done' | 'failed' | 'unconfirmed' | 'blocked' | 'not-run' | 'unknown'; problems: CardProblem[]; placement: Placement | null };
/** What the run says about each card. "Not possible" and "done but nobody saw whether it worked" stay apart. */
export function cardResults(run: StoryRun): CardResult[] {
  const { cards, skipped, scene } = run.manifest.input; const placements = comparePlacements(scene, run.samples);
  return cards.map((card) => {
    const blocked = skipped.find(({ cardId }) => cardId === card.id);
    if (blocked) return { card, status: 'blocked', problems: blocked.problems, placement: null };
    const placement = placements.find(({ operationId }) => operationId.endsWith(`:${card.id}`))!;
    const status = placement.result === 'done' ? card.done.kind === 'position' && !isPartial(run) ? 'done' : 'unconfirmed' : placement.result === 'unknown' ? 'unknown' : placement.result === 'not-run' ? 'not-run' : 'failed';
    return { card, status, problems: [], placement };
  });
}

const fact = (value: unknown): Fact => { const item = fields(value, 'value', ['value', 'source']); return { value: item.value === null ? null : between(item.value, 'value', 0.0001, 10_000), source: oneOf(item.source, 'source', ['document', 'estimate', 'person', 'unknown']) }; };
const parseObservation = (value: unknown) => { const item = fields(value, 'observation', ['id', 'at']); return { id: text(item.id, 'observation id'), at: text(item.at, 'observation time') }; };
const editable: CardField[] = ['partId', 'action', 'target', 'after', 'start', 'done', 'open', 'evidence'];
export function parseCard(value: unknown): Card {
  const item = fields(value, 'card', ['id', ...editable, 'origin', 'edited']);
  const target = fields(item.target, 'target', ['kind', 'x', 'y', 'yaw']); const done = fields(item.done, 'completion condition', ['kind', 'tolerance', 'text']); const evidence = item.evidence === null ? null : fields(item.evidence, 'evidence', ['source', 'elementId', 'quote']);
  const kind = oneOf(done.kind, 'completion condition', ['position', 'look', 'none']);
  return {
    id: label(item.id, 'card id'), partId: text(item.partId, 'part'), action: oneOf(item.action, 'action', ['place', 'fasten']),
    target: oneOf(target.kind, 'target', ['goal', 'fixed']) === 'goal' ? { kind: 'goal' } : { kind: 'fixed', x: between(target.x, 'target', -1e5, 1e5), y: between(target.y, 'target', -1e5, 1e5), yaw: between(target.yaw, 'target', -360, 360) },
    after: list(item.after, 'order', 100, (id) => text(id, 'order')), start: text(item.start, 'start condition', 1000), open: text(item.open, 'open question', 1000),
    done: kind === 'position' ? { kind, tolerance: between(done.tolerance, 'tolerance', 0, 1000) } : kind === 'look' ? { kind, text: text(done.text, 'completion condition', 1000) } : { kind },
    evidence: evidence && { source: text(evidence.source, 'evidence'), elementId: text(evidence.elementId, 'evidence'), quote: text(evidence.quote, 'evidence', 5000) },
    origin: oneOf(item.origin, 'origin', ['candidate', 'person']), edited: list(item.edited, 'edited fields', editable.length, (field) => oneOf(field, 'edited field', editable)),
  };
}
export function parseStoryDocument(value: unknown): StoryDocument {
  const item = fields(value, 'storyboard', ['name', 'drawings', 'sources', 'observation', 'mmPerUnit', 'calibration', 'trayId', 'trayWall', 'parts', 'cards', 'dismissed', 'plan']);
  const drawings = Object.entries(fields(item.drawings, 'drawings', Object.keys(item.drawings ?? {}))).map(([key, entry]) => { const drawing = fields(entry, 'drawing', ['name', 'svg']); return [key, { name: text(drawing.name, 'drawing name', 500), svg: text(drawing.svg, 'drawing', 5_000_000) }] as const; });
  const sources = fields(item.sources, 'sources', roles);
  return {
    name: text(item.name, 'name', 500), drawings: Object.fromEntries(drawings), sources: { instruction: text(sources.instruction, 'source'), observation: text(sources.observation, 'source'), goal: text(sources.goal, 'source') },
    observation: parseObservation(item.observation), mmPerUnit: between(item.mmPerUnit, 'scale', 0, 1000), calibration: between(item.calibration, 'scale version', 1, 1e6), trayId: text(item.trayId, 'tray'), trayWall: fact(item.trayWall),
    parts: list(item.parts, 'parts', 100, (entry) => { const part = fields(entry, 'part', ['id', 'shape', 'height', 'mass']); return { id: text(part.id, 'part'), shape: oneOf(part.shape, 'shape', ['box', 'cylinder']), height: fact(part.height), mass: fact(part.mass) }; }),
    cards: list(item.cards, 'cards', 100, parseCard), dismissed: list(item.dismissed, 'removed cards', 1000, (id) => text(id, 'removed card')), plan: between(item.plan, 'plan version', 1, 1e6),
  };
}
const problemCodes: CardProblem[] = ['not-found', 'no-target', 'duplicate', 'cycle', 'after-missing', 'no-done', 'no-height', 'unsupported', 'waits', 'overlap', 'off-table', 'target-blocked', 'too-heavy', 'too-wide'];
export function parseStoryInput(value: unknown): StoryInput {
  const item = fields(value, 'run input', ['plan', 'cards', 'skipped', 'omitted', 'observation', 'mmPerUnit', 'scene', 'trouble']);
  const input: StoryInput = {
    plan: between(item.plan, 'plan version', 1, 1e6), cards: list(item.cards, 'cards', 100, parseCard), observation: parseObservation(item.observation), mmPerUnit: between(item.mmPerUnit, 'scale', 0, 1000), scene: parseTabletopInput(item.scene), omitted: list(item.omitted, 'left out parts', 100, (id) => text(id, 'part')),
    skipped: list(item.skipped, 'skipped cards', 100, (entry) => { const part = fields(entry, 'skipped card', ['cardId', 'problems']); return { cardId: text(part.cardId, 'card'), problems: list(part.problems, 'problems', 20, (code) => oneOf(code, 'problem', problemCodes)) }; }),
    ...(item.trouble === undefined ? {} : { trouble: oneOf<FakeTrouble>(item.trouble, 'fault', ['none', 'silent', 'lost', 'gaps', 'repeats', 'crash']) }),
  };
  if (input.cards.some(({ id }) => !input.skipped.some(({ cardId }) => cardId === id) && !input.scene.operations.some(({ operationId }) => operationId.endsWith(`:${id}`)))) throw new Error('A run has a card without a result.');
  return input;
}
