import { createFakeRunner, digest, isFinished, type Runner, type RunRecord } from '../runs/runs';
import { evaluateBinding, formatNumber } from '../widgets/scene';

export type EquipmentKind = 'pressure' | 'level' | 'digital';
/** One line of the equipment ledger. Names may repeat; the id never does. */
export type Equipment = { id: string; name: string; kind: EquipmentKind; unit: string; min: number | null; max: number | null; staleAfterSeconds: number };
/** Which part of the drawing stands for which equipment. A candidate shows no value until a person confirms it. */
export type Link = { elementId: string; equipmentId: string; revision: number; confirmed: boolean; x: number; y: number };
export type Observation = {
  id: string; equipmentId: string; requestId: string | null;
  /** Versions of the drawing and of the link that the observation was asked for or sent under. */
  drawing: string; binding: string;
  capturedAt: number; receivedAt: number; clock: 'synced' | 'unknown';
  source: 'sensor' | 'image'; method: string; calibration: string;
  value: number | null; unit: string; readable: boolean;
  image: { id: string; capturedAt: number; data: string } | null;
  /** Made up by a fixture or a fake, whatever the value looks like. */
  fake?: boolean;
  /** Came back for a request about something else. */
  misfiled?: boolean;
};
export type View = { drawing: string; equipment: Equipment[]; links: Link[]; observations: Observation[]; now: number; connected: boolean | null };
export type Snapshot = View & { id: string; svg: string; requests: Array<{ id: string; equipmentId: string; purpose: Purpose; phase: Phase }>; digest: string };
export type ObservationDocument = Pick<View, 'drawing' | 'equipment' | 'links' | 'observations'> & { name: string; svg: string; snapshots: Snapshot[] };

export const observationLimit = 5000;
/** Files a stream's observation. A repeat changes nothing; the oldest are let go past the limit. */
export const fileObservation = (observations: Observation[], item: Observation) => observations.some(({ id }) => id === item.id) ? observations : [...observations, item].slice(-observationLimit);

export type Place = 'current' | 'other-drawing' | 'other-binding' | 'other-request' | 'unknown-equipment';
/** Where an observation belongs. Only `current` ones may be shown as the state of the equipment. */
export function placeOf(view: View, item: Observation): Place {
  if (item.misfiled) return 'other-request';
  if (!view.equipment.some(({ id }) => id === item.equipmentId)) return 'unknown-equipment';
  if (item.drawing !== view.drawing) return 'other-drawing';
  return view.links.some((link) => link.equipmentId === item.equipmentId && String(link.revision) === item.binding) ? 'current' : 'other-binding';
}

export type Flag = 'unlinked' | 'unconfirmed' | 'none' | 'missing' | 'unreadable' | 'unit' | 'low' | 'high' | 'conflict' | 'clock' | 'stale' | 'image-time' | 'disconnected';
/** A clock that runs ahead of the time of receipt can't be used for ordering either. */
const timed = (item: Observation) => item.clock === 'synced' && item.capturedAt <= item.receivedAt + 5000;
const newestFirst = (a: Observation, b: Observation) => Number(timed(b)) - Number(timed(a)) || (timed(a) ? b.capturedAt - a.capturedAt : 0) || b.receivedAt - a.receivedAt || (a.id < b.id ? 1 : -1);

/** What is wrong with one observation by itself. Units and limits use the widget rule, so no second rule lives here. */
export function judge(equipment: Equipment, item: Observation): Flag[] {
  const flags: Flag[] = [];
  const { status } = evaluateBinding({ id: 'v', elementId: 'v', key: 'v', kind: 'number', unit: equipment.unit, ...(equipment.min === null ? {} : { min: equipment.min }), ...(equipment.max === null ? {} : { max: equipment.max }) }, { v: { value: item.value, unit: item.unit } });
  if (!item.readable) flags.push('unreadable');
  else if (item.value === null) flags.push('missing');
  else if (status === 'unit-mismatch') flags.push('unit');
  else if (status === 'out-of-range') flags.push(equipment.min !== null && item.value < equipment.min ? 'low' : 'high');
  if (!timed(item)) flags.push('clock');
  if (item.image && Math.abs(item.image.capturedAt - item.capturedAt) > 1000) flags.push('image-time');
  return flags;
}

export type Reading = { flags: Flag[]; latest: Observation | null; previous: Observation | null };
/** The state of one piece of equipment. No flags means a fresh, readable value in the right unit and within limits. */
export function readingOf(view: View, equipmentId: string): Reading {
  const equipment = view.equipment.find(({ id }) => id === equipmentId); const link = view.links.find((item) => item.equipmentId === equipmentId);
  if (!equipment || !link) return { flags: ['unlinked'], latest: null, previous: null };
  if (!link.confirmed) return { flags: ['unconfirmed'], latest: null, previous: null };
  const [latest, previous] = view.observations.filter((item) => item.equipmentId === equipmentId && placeOf(view, item) === 'current').sort(newestFirst);
  const lost: Flag[] = view.connected === false ? ['disconnected'] : [];
  if (!latest) return { flags: ['none', ...lost], latest: null, previous: null };
  const flags = judge(equipment, latest);
  if (previous && timed(latest) && timed(previous) && previous.capturedAt === latest.capturedAt && previous.value !== latest.value) flags.push('conflict');
  if (timed(latest) && view.now - latest.capturedAt > equipment.staleAfterSeconds * 1000) flags.push('stale');
  return { flags: [...flags, ...lost], latest, previous: previous ?? null };
}
export const valueText = (item: Observation | null) => !item || item.value === null || !item.readable ? '—' : `${formatNumber(item.value)} ${item.unit || '?'}`;

/** Parts whose id contains a ledger id, such as `gauge-pi-101` for PI-101. Only a proposal: a person confirms each one. */
export function candidateLinks(equipment: Equipment[], elementIds: string[], old: Link[]): Link[] {
  const plain = (value: string) => `-${value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-`;
  return equipment.flatMap(({ id }) => {
    const before = old.find((link) => link.equipmentId === id);
    const matches = before && elementIds.includes(before.elementId) ? [before.elementId] : elementIds.filter((elementId) => plain(elementId).includes(plain(id)));
    return matches.length === 1 ? [{ elementId: matches[0]!, equipmentId: id, revision: (before?.revision ?? 0) + 1, confirmed: false, x: 0, y: 0 }] : [];
  });
}
/** Ties a part to a piece of equipment. Each has one partner, and the new revision keeps late results of the old link out. */
export function linkTo(links: Link[], equipmentId: string, elementId: string, revision: number): Link[] {
  return [...links.filter((link) => link.equipmentId !== equipmentId && link.elementId !== elementId), { elementId, equipmentId, revision, confirmed: true, x: 0, y: 0 }];
}

export type Purpose = 'same-angle' | 'front' | 'closer' | 'thermal';
export const purposes: Purpose[] = ['same-angle', 'front', 'closer', 'thermal'];
/** What the fake robot does wrong, so failures can be tried. */
export type RobotFault = 'none' | 'not-received' | 'cut' | 'blocked' | 'other-equipment';
export const robotFaults: RobotFault[] = ['none', 'not-received', 'cut', 'blocked', 'other-equipment'];
export type RequestInput = { requestId: string; equipment: Equipment; purpose: Purpose; basis: { id: string; readable: boolean } | null; fault: RobotFault };
export type RequestSample = { stage: 'accepted' | 'moving' | 'captured'; observation: Observation | null };
export type RequestRun = RunRecord<RequestInput, RequestSample>;
/** Finds the equipment on its own map from the id; positions in the drawing are never sent. */
export type Robot = Runner<RequestInput, RequestSample> & { refuses: (equipmentId: string, purpose: Purpose) => 'purpose' | 'place' | null };

/** Observations returned by requests, under the versions their request was made with. */
export function resultsOf(runs: readonly RequestRun[]): Observation[] {
  return runs.flatMap(({ manifest, samples }) => samples.flatMap(({ data: { observation } }) => observation ? [{
    ...observation, drawing: manifest.versions.drawing ?? '', binding: manifest.versions.binding ?? '',
    ...(observation.requestId !== manifest.runId || observation.equipmentId !== manifest.input.equipment.id ? { misfiled: true } : {}),
  }] : []));
}
export const allObservations = (stream: Observation[], runs: readonly RequestRun[]) => resultsOf(runs).reduce((all, item) => all.some(({ id }) => id === item.id) ? all : [...all, item], stream);

export type Phase = 'queued' | 'sent' | 'waiting' | 'unconfirmed' | 'waiting-lost' | 'cancelling' | 'done' | 'no-result' | 'other-result' | 'not-done' | 'error';
/** `unconfirmed`: nobody knows whether it arrived. `waiting-lost`: it was accepted, and the result is still out there. */
export function phaseOf(run: RequestRun): Phase {
  const results = resultsOf([run]);
  if (run.status === 'passed') return results.some((item) => !item.misfiled) ? 'done' : results.length ? 'other-result' : 'no-result';
  if (run.status === 'failed' || run.status === 'cancelled') return 'not-done';
  if (run.status === 'disconnected') return run.samples.length ? 'waiting-lost' : 'unconfirmed';
  return run.status === 'running' ? 'waiting' : run.status;
}
/** An open request for the same picture. It has to end, or be sent again under its own id, before a new one is made. */
export const openRequest = (runs: readonly RequestRun[], equipmentId: string, purpose: Purpose) => runs.find((run) => !isFinished(run) && run.manifest.input.equipment.id === equipmentId && run.manifest.input.purpose === purpose);

/** Freezes what is on screen, with the pictures behind it. Later data can't change it. */
export async function takeSnapshot(view: View, svg: string, runs: readonly RequestRun[], id: string = crypto.randomUUID()): Promise<Snapshot> {
  const observations = view.equipment.flatMap((item) => { const { latest, previous } = readingOf(view, item.id); return [latest, previous].filter((value) => value !== null); });
  const content = structuredClone({ id, svg, drawing: view.drawing, equipment: view.equipment, links: view.links, observations, now: view.now, connected: view.connected, requests: runs.map((run) => ({ id: run.manifest.runId, equipmentId: run.manifest.input.equipment.id, purpose: run.manifest.input.purpose, phase: phaseOf(run) })) });
  return { ...content, digest: await digest(content) };
}
export async function snapshotIntact({ digest: expected, ...content }: Snapshot) { return await digest(content) === expected; }
/** A snapshot as a document of its own, for sharing it without the rest. */
export const snapshotDocument = (name: string, snapshot: Snapshot): ObservationDocument => ({ name, svg: snapshot.svg, drawing: snapshot.drawing, equipment: snapshot.equipment, links: snapshot.links, observations: snapshot.observations, snapshots: [snapshot] });

/** Draws the picture the made-up reading was "read from". */
export function gaugeImage(kind: EquipmentKind, reading: { value: number | null; unit: string; max: number | null }, options: { caption: string; tilt?: boolean; glare?: boolean }): string {
  const share = Math.min(1, Math.max(0, (reading.value ?? (reading.max ?? 100) * 0.5) / ((reading.max ?? 100) * 1.25)));
  const angle = (-225 + 270 * share) * Math.PI / 180; const escape = (value: string) => value.replace(/[&<>"]/gu, (character) => `&#${character.charCodeAt(0)};`);
  const face = kind === 'pressure' ? `<circle cx="120" cy="78" r="58" fill="#fff" stroke="#444" stroke-width="5"/>${Array.from({ length: 11 }, (_, index) => { const at = (-225 + 27 * index) * Math.PI / 180; return `<path d="M${120 + 46 * Math.cos(at)} ${78 + 46 * Math.sin(at)}L${120 + 53 * Math.cos(at)} ${78 + 53 * Math.sin(at)}" stroke="#444" stroke-width="2"/>`; }).join('')}<path d="M120 78L${120 + 42 * Math.cos(angle)} ${78 + 42 * Math.sin(angle)}" stroke="#b4532a" stroke-width="4"/><text x="120" y="118" text-anchor="middle" font-size="13">${escape(reading.unit)}</text>`
    : kind === 'level' ? `<rect x="96" y="18" width="48" height="120" rx="8" fill="#fff" stroke="#444" stroke-width="5"/><rect x="99" y="${135 - 114 * Math.min(1, (reading.value ?? 50) / 100)}" width="42" height="${114 * Math.min(1, (reading.value ?? 50) / 100)}" fill="#7fa6bd"/>${[0, 25, 50, 75, 100].map((mark) => `<text x="152" y="${139 - 1.14 * mark}" font-size="12">${mark}</text>`).join('')}`
      : `<rect x="50" y="40" width="140" height="70" rx="6" fill="#23302b"/><text x="120" y="86" text-anchor="middle" font-size="30" font-family="monospace" fill="#a8e6c1">${reading.value === null ? '' : escape(`${reading.value}`)}</text><text x="184" y="104" text-anchor="end" font-size="12" fill="#a8e6c1">${escape(reading.unit)}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 180" font-family="sans-serif"><rect width="240" height="180" fill="#d9d7d0"/><g${options.tilt ? ' transform="translate(34 6) skewX(-14) scale(.92 1)"' : ''}>${face}</g>${options.glare ? '<path d="M60 0H200L150 160H20Z" fill="#fff" opacity=".93"/>' : ''}<text x="8" y="172" font-size="12" fill="#444">EXAMPLE ${escape(options.caption)}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** A deterministic robot in this tab. Same request, same picture; only the clock comes from outside. */
export function createRobot(options: { stepMs?: number; now?: () => number; unreachable?: string[] } = {}): Robot & { started: string[] } {
  const now = options.now ?? Date.now;
  const refuses: Robot['refuses'] = (equipmentId, purpose) => options.unreachable?.includes(equipmentId) ? 'place' : purpose === 'thermal' ? 'purpose' : null;
  const base = createFakeRunner<RequestInput, RequestSample>({
    id: 'fake-robot', version: '1', stepMs: options.stepMs ?? 700,
    check: ({ equipment, purpose }) => { const reason = refuses(equipment.id, purpose); return reason === 'place' ? [`This robot has no map position for ${equipment.id}.`] : reason ? ['This robot can’t take that kind of picture.'] : []; },
    simulate: ({ requestId, equipment, purpose, basis, fault }) => {
      const stages: RequestSample[] = [{ stage: 'accepted', observation: null }, { stage: 'moving', observation: null }];
      if (fault === 'blocked') return { samples: stages, outcome: 'failed', reason: 'The way to the equipment was blocked.' };
      const at = now(); const low = equipment.min ?? 0; const high = equipment.max ?? 100;
      // The angle that hid the reading before hides it again.
      const readable = !(basis && !basis.readable && purpose === 'same-angle');
      const value = readable ? Math.round((low + (high - low) * 0.55) * 10) / 10 : null; const id = `${requestId.slice(0, 8)}-1`;
      const equipmentId = fault === 'other-equipment' ? `${equipment.id}-B` : equipment.id;
      return { outcome: 'passed', samples: [...stages, { stage: 'captured', observation: {
        id, equipmentId, requestId, drawing: '', binding: '', capturedAt: at, receivedAt: at, clock: 'synced', source: 'image', method: 'fake-reader 1', calibration: 'example-cal-1', value, unit: equipment.unit, readable, fake: true,
        image: { id: `${id}-img`, capturedAt: at, data: gaugeImage(equipment.kind, { value, unit: equipment.unit, max: equipment.max }, { caption: equipmentId, tilt: purpose === 'same-angle', glare: !readable }) },
      } }] };
    },
    faults: ({ fault }) => fault === 'cut' ? { loseAfter: 1 } : {},
  });
  const dropped = new Set<string>();
  return { ...base, refuses, start(manifest, listener) {
    if (manifest.input.fault !== 'not-received' || dropped.has(manifest.runId)) return base.start(manifest, listener);
    dropped.add(manifest.runId);
    const timer = setTimeout(() => listener.closed('The connection was lost.'), options.stepMs ?? 700);
    return () => clearTimeout(timer);
  } };
}

/** Where observations come from. The host writes one for its own equipment; the returned function unsubscribes. */
export type ObservationSource = (sink: { next: (item: Observation) => void; lost: () => void }) => () => void;
/** Replays fixture observations. Every new subscription starts from the beginning, as a reconnecting feed may do. */
export const createFakeSource = (items: Array<{ afterMs: number; item: Observation }>): ObservationSource => (sink) => {
  const timers = items.map(({ afterMs, item }) => setTimeout(() => sink.next(structuredClone(item)), afterMs));
  return () => timers.forEach(clearTimeout);
};

const text = (value: unknown, name: string, max = 200) => { if (typeof value !== 'string' || value.length > max) throw new Error(`The file has no valid ${name}.`); return value; };
const number = (value: unknown, name: string) => { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`The file has no valid ${name}.`); return value; };
const flag = (value: unknown, name: string) => { if (typeof value !== 'boolean') throw new Error(`The file has no valid ${name}.`); return value; };
const oneOf = <T extends string>(value: unknown, options: readonly T[], name: string): T => { if (!options.includes(value as T)) throw new Error(`The file has no valid ${name}.`); return value as T; };
const record = (value: unknown, name: string) => { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`The file has no valid ${name}.`); return value as Record<string, unknown>; };
const list = <T>(value: unknown, name: string, parse: (item: unknown) => T, max = observationLimit) => { if (!Array.isArray(value) || value.length > max) throw new Error(`The file has no valid ${name}.`); return value.map(parse); };

export function parseEquipment(value: unknown): Equipment {
  const item = record(value, 'equipment');
  return { id: text(item.id, 'equipment id', 80), name: text(item.name, 'name'), kind: oneOf(item.kind, ['pressure', 'level', 'digital'], 'kind'), unit: text(item.unit, 'unit', 40), min: item.min === null ? null : number(item.min, 'limit'), max: item.max === null ? null : number(item.max, 'limit'), staleAfterSeconds: number(item.staleAfterSeconds, 'freshness') };
}
function parseLink(value: unknown): Link {
  const item = record(value, 'link');
  return { elementId: text(item.elementId, 'part'), equipmentId: text(item.equipmentId, 'equipment id', 80), revision: number(item.revision, 'revision'), confirmed: flag(item.confirmed, 'link'), x: number(item.x, 'position'), y: number(item.y, 'position') };
}
export function parseObservation(value: unknown): Observation {
  const item = record(value, 'observation'); const image = item.image === null ? null : record(item.image, 'picture');
  // Pictures are shown only as <img>, where nothing inside can run or load.
  if (image && !/^data:image\/(png|jpeg|webp|svg\+xml)[;,]/u.test(text(image.data, 'picture', 3_000_000))) throw new Error('The file has no valid picture.');
  return {
    id: text(item.id, 'observation id'), equipmentId: text(item.equipmentId, 'equipment id', 100), requestId: item.requestId === null ? null : text(item.requestId, 'request id'), drawing: text(item.drawing, 'drawing version'), binding: text(item.binding, 'link version'),
    capturedAt: number(item.capturedAt, 'time'), receivedAt: number(item.receivedAt, 'time'), clock: oneOf(item.clock, ['synced', 'unknown'], 'clock'), source: oneOf(item.source, ['sensor', 'image'], 'source'), method: text(item.method, 'method'), calibration: text(item.calibration, 'calibration'),
    value: item.value === null ? null : number(item.value, 'value'), unit: text(item.unit, 'unit', 40), readable: flag(item.readable, 'reading'),
    image: image && { id: text(image.id, 'picture id'), capturedAt: number(image.capturedAt, 'time'), data: image.data as string }, ...(item.fake === true ? { fake: true } : {}), ...(item.misfiled === true ? { misfiled: true } : {}),
  };
}
function parseBase(item: Record<string, unknown>) {
  const equipment = list(item.equipment, 'equipment', parseEquipment, 500);
  if (new Set(equipment.map(({ id }) => id)).size !== equipment.length) throw new Error('Two pieces of equipment have the same id.');
  return { svg: text(item.svg, 'drawing', 5_000_000), drawing: text(item.drawing, 'drawing version'), equipment, links: list(item.links, 'links', parseLink, 500), observations: list(item.observations, 'observations', parseObservation) };
}
const phases: Phase[] = ['queued', 'sent', 'waiting', 'unconfirmed', 'waiting-lost', 'cancelling', 'done', 'no-result', 'other-result', 'not-done', 'error'];
function parseSnapshot(value: unknown): Snapshot {
  const item = record(value, 'snapshot');
  return { id: text(item.id, 'snapshot id'), ...parseBase(item), now: number(item.now, 'time'), connected: item.connected === null ? null : flag(item.connected, 'connection'), digest: text(item.digest, 'digest'),
    requests: list(item.requests, 'requests', (entry) => { const request = record(entry, 'request'); return { id: text(request.id, 'request id'), equipmentId: text(request.equipmentId, 'equipment id', 80), purpose: oneOf(request.purpose, purposes, 'purpose'), phase: oneOf(request.phase, phases, 'phase') }; }) };
}
export function parseObservationDocument(value: unknown): ObservationDocument {
  const item = record(value, 'document');
  return { name: text(item.name, 'name'), ...parseBase(item), snapshots: list(item.snapshots, 'snapshots', parseSnapshot, 100) };
}
export function parseRequestInput(value: unknown): RequestInput {
  const item = record(value, 'request'); const basis = item.basis === null ? null : record(item.basis, 'request');
  return { requestId: text(item.requestId, 'request id'), equipment: parseEquipment(item.equipment), purpose: oneOf(item.purpose, purposes, 'purpose'), basis: basis && { id: text(basis.id, 'observation id'), readable: flag(basis.readable, 'reading') }, fault: oneOf(item.fault, robotFaults, 'fault') };
}
export function parseRequestSample(value: unknown): RequestSample {
  const item = record(value, 'request step');
  return { stage: oneOf(item.stage, ['accepted', 'moving', 'captured'], 'request step'), observation: item.observation === null ? null : parseObservation(item.observation) };
}

/** Turns the fixture file into a document and a stream, with ages counted back from `now`. */
export function readExample(value: unknown, svg: string, drawing: string, now: number, name: (names: Record<'ja' | 'en' | 'zh-CN', string>) => string) {
  const file = record(value, 'example') as { equipment: Array<Omit<Equipment, 'name'> & { name: Record<'ja' | 'en' | 'zh-CN', string>; elementId: string; candidate?: boolean }>; observations: Array<{ id: string; equipmentId: string; value: number | null; unit: string; ageSeconds: number; afterSeconds?: number; binding?: string; clock?: 'unknown'; source?: 'sensor'; unreadable?: boolean }> };
  const equipment = file.equipment.map((item) => parseEquipment({ ...item, name: name(item.name) }));
  const document: ObservationDocument = { name: 'observation-plant', svg, drawing, equipment, observations: [], snapshots: [], links: file.equipment.map((item) => ({ elementId: item.elementId, equipmentId: item.id, revision: 1, confirmed: !item.candidate, x: 0, y: 0 })) };
  const items = file.observations.map((item) => {
    const owner = equipment.find(({ id }) => id === item.equipmentId)!; const afterMs = (item.afterSeconds ?? 0) * 1000; const capturedAt = now + afterMs - item.ageSeconds * 1000; const sensor = item.source === 'sensor';
    return { afterMs, item: parseObservation({
      id: item.id, equipmentId: item.equipmentId, requestId: null, drawing, binding: item.binding ?? '1', capturedAt, receivedAt: capturedAt + 800, clock: item.clock ?? 'synced', source: item.source ?? 'image', method: sensor ? 'example-sensor 1' : 'example-reader 1', calibration: 'example-cal-1', value: item.value, unit: item.unit, readable: !item.unreadable, fake: true,
      image: sensor ? null : { id: `${item.id}-img`, capturedAt, data: gaugeImage(owner.kind, { value: item.value, unit: item.unit, max: owner.max }, { caption: `${item.equipmentId} ${item.id}`, tilt: item.unreadable, glare: item.unreadable }) },
    }) };
  });
  return { document, source: createFakeSource(items) };
}
