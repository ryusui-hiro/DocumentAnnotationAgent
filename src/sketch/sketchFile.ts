import { digest, readRunFile, writeRunFile } from '../runs/runs';
import { parseExecutorEvent, type SketchRun } from './executor';
import { centreOf, currentOf, observationFor, parseSession, referenceOf, SketchError, type ImageData, type PlanInput, type Sketch, type SketchSession } from './sketch';

export const sketchFileKind = 'astra-robot-sketch';
const bytesOf = (image: ImageData) => image.mediaType === 'image/svg+xml' ? new TextEncoder().encode(image.data) : Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => { let text = ''; for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000)); return btoa(text); };
export const imageBlob = (image: ImageData) => new Blob([bytesOf(image)], { type: image.mediaType });
export async function contentHash(image: ImageData): Promise<string> {
  return `sha256:${[...new Uint8Array(await crypto.subtle.digest('SHA-256', bytesOf(image)))].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Everything about one session: a list of its images (named even when the image is missing), the event log, the plans and the runs. */
export function writeSketchFile(session: SketchSession, runs: readonly SketchRun[]): string {
  const { display: _display, proposals: _proposals, ...document } = session;
  const manifest = session.observations.map((item) => ({ ...referenceOf(item), width: item.width, height: item.height, source: item.source, image: item.image ? 'included' : 'missing' }));
  return writeRunFile(sketchFileKind, { schemaVersion: '0.1', manifest, ...document }, runs);
}

async function readDocument(value: unknown): Promise<SketchSession> {
  const session = parseSession(value);
  for (const item of session.observations) if (item.image && await contentHash(item.image).catch(() => '') !== item.contentHash) throw new SketchError('image-differs', item.id);
  const saved = (value as { sketches?: unknown }).sketches;
  if (!Array.isArray(saved) || await digest(saved) !== await digest(session.sketches)) throw new SketchError('plan-differs');
  return session;
}
export async function readSketchFile(text: string): Promise<{ session: SketchSession; runs: SketchRun[] }> {
  if (text.trimStart().startsWith('<')) return readSketchSvg(text);
  const file = await readRunFile(text, sketchFileKind, { document: (value) => value, input: (value) => value as PlanInput, sample: parseExecutorEvent });
  const session = await readDocument(file.document);
  if (file.runs.some((run) => run.manifest.input?.sessionId !== session.id || !Array.isArray(run.manifest.input.moves) || !Array.isArray(run.manifest.input.primitives))) throw new SketchError('unreadable', 'runs');
  return { session, runs: file.runs };
}

const escape = (value: string) => value.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
/** One plan on its image as a picture any viewer shows. The plan itself travels inside, so it opens here again; the runs do not. */
export function writeSketchSvg(session: SketchSession, sketch: Sketch, nameOf: (id: string) => string = (id) => id): string {
  const now = currentOf(sketch); const observation = observationFor(session, now.reference);
  if (!observation) throw new SketchError('image-missing', now.reference.id);
  const { width, height, image } = observation; const unit = Math.max(width, height) / 200;
  const place = (id: string) => { const item = now.primitives.find((other) => other.id === id); return item ? centreOf(item) : null; };
  const label = (id: string, x: number, y: number) => `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${unit * 5}" fill="#1f6f66" stroke="#fff" stroke-width="${unit}" paint-order="stroke">${escape(nameOf(id))}</text>`;
  const shapes = [
    ...now.relations.flatMap((item) => { const a = place(item.from); const b = place(item.to); return a && b ? [`<path d="M${a.join(' ')} L${b.join(' ')}" fill="none" stroke="#1f6f66" stroke-width="${unit}" marker-end="url(#head)"/>`] : []; }),
    ...now.primitives.map((item) => item.kind === 'box' ? `<rect x="${item.xyxy[0]}" y="${item.xyxy[1]}" width="${item.xyxy[2] - item.xyxy[0]}" height="${item.xyxy[3] - item.xyxy[1]}" fill="none" stroke="#1f6f66" stroke-width="${unit}"/>${label(item.id, item.xyxy[0], item.xyxy[1] - unit)}` : item.kind === 'point' ? `<circle cx="${item.xy[0]}" cy="${item.xy[1]}" r="${unit * 1.6}" fill="#fff" stroke="#1f6f66" stroke-width="${unit}"/>${label(item.id, item.xy[0] + unit * 3, item.xy[1])}` : ''),
  ];
  // One plan, as its own first event: an SVG is one moment, not the history.
  const { sketchId, name } = sketch;
  const created = { eventId: `svg-${sketchId}-${now.revision}`, at: now.at, type: 'sketch.created' as const, sketchId, name, revision: now.revision, reference: now.reference, displayAssetRevision: session.display.revision, primitives: now.primitives, relations: now.relations, by: now.by };
  const { display: _display, proposals: _proposals, ...rest } = session;
  const document = { ...rest, initialDisplay: session.display, observations: [{ ...observation, image: null }], events: [created], sketches: [{ sketchId, name, revisions: [{ revision: now.revision, parent: null, reference: now.reference, displayAssetRevision: session.display.revision, primitives: now.primitives, relations: now.relations, by: now.by, at: now.at }], current: now.revision, redo: [] }] };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><metadata id="astra-robot-sketch">${toBase64(new TextEncoder().encode(JSON.stringify(document)))}</metadata><defs><marker id="head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#1f6f66"/></marker></defs>${image ? `<image id="observation" width="${width}" height="${height}" href="data:${image.mediaType};base64,${toBase64(bytesOf(image))}"/>` : ''}${shapes.join('')}</svg>`;
}
export const isSketchSvg = (text: string) => /<metadata id="astra-robot-sketch">/u.test(text);
async function readSketchSvg(text: string): Promise<{ session: SketchSession; runs: SketchRun[] }> {
  const body = /<metadata id="astra-robot-sketch">([A-Za-z0-9+/=]+)<\/metadata>/u.exec(text)?.[1];
  if (!body) throw new SketchError('not-a-sketch');
  const utf8 = (base64: string) => new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
  let value: { observations: Array<{ image: unknown }> };
  try { value = JSON.parse(utf8(body)); } catch { throw new SketchError('unreadable', 'metadata'); }
  const image = /<image id="observation"[^>]* href="data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)"/u.exec(text);
  if (image && value.observations?.[0]) value.observations[0].image = { mediaType: image[1], data: image[1] === 'image/svg+xml' ? utf8(image[2]!) : image[2] };
  return { session: await readDocument(value), runs: [] };
}
