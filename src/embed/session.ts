import { needsReview, paperBlockColors, type PaperBlock, type PaperBlockType } from '../paperOcrTypes';
import { parseRevisions } from '../editHistory';
import { parseShape } from '../shapes';
import type { NormalizedTextBox } from '../types';

/**
 * Contract between the embedded annotation editor and the page that hosts it
 * (Issue #43). The host owns the document, the saved annotations and the revision;
 * the editor owns only unsaved changes. The same functions run in the editor, in
 * the MCP Apps view and, if a host wants them, in the code that stores annotations.
 */
export const SESSION_CONTRACT = 'astra.annotation-session/1';
export const sessionLimits = { annotations: 2000, text: 18_000, label: 120, note: 5000, imageBytes: 20_000_000 } as const;

/** The app's own annotation, plus the page rendering its box was placed on. */
export type SessionAnnotation = PaperBlock & {
  layoutHash?: string;
  /** Shown, but not changeable here, for example because it belongs to someone else. */
  locked?: boolean;
};
export type SessionPage = {
  /** SHA-256 of the original file. */
  sourceHash: string;
  /** Identifies this rendering of the page. The same file can be laid out differently by another converter. */
  layoutHash: string;
  pageNumber: number; width: number; height: number;
};
export type AnnotationSession = {
  contract: typeof SESSION_CONTRACT;
  documentId: string; title: string; page: SessionPage;
  /** URL of the page picture: https, blob, data:image or a path on the host's own origin. */
  image: string;
  revision: number; annotations: SessionAnnotation[];
  /** `review`: confirm or reject suggestions. `edit`: also draw, move, relabel and delete. Omit both for read-only. */
  capabilities: { edit?: boolean; review?: boolean };
};
export type AnnotationChange = { type: 'put'; annotation: SessionAnnotation } | { type: 'remove'; id: string };
export type SaveRequest = {
  contract: typeof SESSION_CONTRACT;
  /** Stays the same when a save is sent again, so a host can answer a repeat without applying it twice. */
  requestId: string;
  documentId: string; sourceHash: string; layoutHash: string; pageNumber: number;
  expectedRevision: number; changes: AnnotationChange[];
};
export type SaveResult =
  | { status: 'saved'; revision: number; annotations: SessionAnnotation[] }
  | { status: 'conflict'; session: AnnotationSession }
  | { status: 'rejected'; reason: 'different_document' | 'different_layout' | 'not_allowed' | 'invalid' };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, limit: number, name: string): string => {
  if (typeof value !== 'string' || value.length > limit) throw new Error(`Invalid ${name}.`);
  return value;
};
const optionalText = (value: unknown, limit: number, name: string) => value === undefined || value === null ? undefined : text(value, limit, name);

function parseBox(value: unknown): NormalizedTextBox {
  if (!isRecord(value)) throw new Error('Invalid bbox.');
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) => value[name]) as number[];
  if (![x, y, width, height].every((item) => typeof item === 'number' && Number.isFinite(item)) || x! < 0 || y! < 0 || width! <= 0 || height! <= 0 || x! + width! > 1.0001 || y! + height! > 1.0001) throw new Error('Invalid bbox: use page coordinates from 0 to 1.');
  return { x: x!, y: y!, width: width!, height: height! };
}

export function parseAnnotation(value: unknown): SessionAnnotation {
  if (!isRecord(value)) throw new Error('Invalid annotation.');
  if (!Object.hasOwn(paperBlockColors, String(value.type))) throw new Error('Invalid annotation type.');
  if (value.id === '__proto__') throw new Error('Invalid id.');
  const label = optionalText(value.label, sessionLimits.label, 'label'); const note = optionalText(value.note, sessionLimits.note, 'note'); const layoutHash = optionalText(value.layoutHash, 200, 'layoutHash');
  const annotation: SessionAnnotation = {
    id: text(value.id, 300, 'id'), type: value.type as PaperBlockType, bbox: parseBox(value.bbox),
    extractedText: optionalText(value.extractedText, sessionLimits.text, 'extractedText') ?? '', latex: optionalText(value.latex, sessionLimits.note, 'latex') ?? null,
    uncertain: value.uncertain === true, uncertaintyReason: optionalText(value.uncertaintyReason, sessionLimits.note, 'uncertaintyReason') ?? '',
    provisional: value.provisional === true, editedByHuman: value.editedByHuman === true,
    ...(value.shape === undefined ? {} : { shape: parseShape(value.shape) }),
    ...(isRecord(value.link) ? { link: { from: text(value.link.from, 300, 'link'), to: text(value.link.to, 300, 'link') } } : {}),
    ...(value.locked === true ? { locked: true } : {}), ...(value.agent === true ? { agent: true } : {}), ...(value.imported === true ? { imported: true } : {}),
    ...(isRecord(value.recipe) && Number.isInteger(value.recipe.revision) ? { recipe: { id: text(value.recipe.id, 300, 'recipe'), revision: Number(value.recipe.revision) } } : {}),
    ...(value.source === 'manual' || value.source === 'ai' || value.source === 'recipe' ? { source: value.source } : {}),
    ...(label === undefined ? {} : { label }), ...(note === undefined ? {} : { note }), ...(layoutHash === undefined ? {} : { layoutHash }),
    ...(value.createdAt === undefined ? {} : { createdAt: text(value.createdAt, 40, 'createdAt') }),
  };
  const revisions = parseRevisions(value.revisions, annotation, parseAnnotation);
  return revisions.length ? { ...annotation, revisions } : annotation;
}

function safeImage(value: unknown): string {
  const image = text(value, sessionLimits.imageBytes, 'image');
  // The picture is only ever shown by <img>, which runs no script inside an SVG; other schemes are still refused.
  if (/^(?:https:|blob:|data:image\/)/iu.test(image) || /^(?:\.{0,2}\/)(?!\/)/u.test(image) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//iu.test(image)) return image;
  throw new Error('Invalid image URL.');
}

/** Checks a session that arrived from a host. Unknown fields are dropped. */
export function parseSession(value: unknown): AnnotationSession {
  if (!isRecord(value) || value.contract !== SESSION_CONTRACT) throw new Error(`This is not an ${SESSION_CONTRACT} session.`);
  const page = value.page; const capabilities = isRecord(value.capabilities) ? value.capabilities : {};
  if (!isRecord(page) || ![page.width, page.height].every((item) => typeof item === 'number' && item > 0 && Number.isFinite(item)) || !Number.isInteger(page.pageNumber)) throw new Error('Invalid page.');
  if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0) throw new Error('Invalid revision.');
  if (!Array.isArray(value.annotations) || value.annotations.length > sessionLimits.annotations) throw new Error('Invalid annotations.');
  const annotations = value.annotations.map(parseAnnotation);
  if (new Set(annotations.map((item) => item.id)).size !== annotations.length) throw new Error('Two annotations have the same id.');
  return {
    contract: SESSION_CONTRACT, documentId: text(value.documentId, 300, 'documentId'), title: text(value.title, 500, 'title'), image: safeImage(value.image),
    page: { sourceHash: text(page.sourceHash, 200, 'sourceHash'), layoutHash: text(page.layoutHash, 200, 'layoutHash'), pageNumber: Number(page.pageNumber), width: Number(page.width), height: Number(page.height) },
    revision: Number(value.revision), annotations, capabilities: { edit: capabilities.edit === true, review: capabilities.review === true || capabilities.edit === true },
  };
}

/** A box placed on another rendering of the page may now cover different text, so it is not shown or exported as settled. */
export const needsPlacement = (annotation: SessionAnnotation, page: SessionPage) => Boolean(annotation.layoutHash && annotation.layoutHash !== page.layoutHash);
export const isSettled = (annotation: SessionAnnotation, page: SessionPage) => !needsReview(annotation) && !needsPlacement(annotation, page);

/** Unsaved work. `base` is the saved annotation the person started from, so a later change by someone else is noticed. */
export type Edit = { annotation: SessionAnnotation | null; base: SessionAnnotation | null };
export type Edits = Readonly<Record<string, Edit>>;
const same = (a: SessionAnnotation | null, b: SessionAnnotation | null) => JSON.stringify(a && parseAnnotation(a)) === JSON.stringify(b && parseAnnotation(b));
const saved = (session: AnnotationSession, id: string) => session.annotations.find((item) => item.id === id) ?? null;

export function edit(edits: Edits, session: AnnotationSession, id: string, annotation: SessionAnnotation | null): Edits {
  const base = edits[id] ? edits[id].base : saved(session, id);
  const next = { ...edits };
  if (same(annotation, base)) delete next[id]; else next[id] = { annotation, base };
  return next;
}

/** What the person sees: saved annotations with their own unsaved work on top. */
export function visibleAnnotations(session: AnnotationSession, edits: Edits): SessionAnnotation[] {
  const known = new Set(session.annotations.map((item) => item.id));
  return [
    ...session.annotations.flatMap((item) => { const mine = edits[item.id]; return mine ? (mine.annotation ? [mine.annotation] : []) : [item]; }),
    ...Object.entries(edits).flatMap(([id, mine]) => !known.has(id) && mine.annotation ? [mine.annotation] : []),
  ];
}

/** Ids where the saved annotation changed after the person started editing it. Saving waits for a choice. */
export const conflicts = (session: AnnotationSession, edits: Edits) => Object.entries(edits).filter(([id, mine]) => !same(saved(session, id), mine.base)).map(([id]) => id);

/** Drops edits that the host has meanwhile saved exactly as they are. */
export const settleEdits = (session: AnnotationSession, edits: Edits): Edits => Object.fromEntries(Object.entries(edits).filter(([id, mine]) => !same(saved(session, id), mine.annotation)));

export function resolveConflict(session: AnnotationSession, edits: Edits, id: string, keep: 'mine' | 'theirs'): Edits {
  const next = { ...edits };
  if (keep === 'theirs') delete next[id]; else if (next[id]) next[id] = { annotation: next[id].annotation, base: saved(session, id) };
  return next;
}

export function saveRequest(session: AnnotationSession, edits: Edits, requestId: string): SaveRequest {
  return {
    contract: SESSION_CONTRACT, requestId, documentId: session.documentId, sourceHash: session.page.sourceHash, layoutHash: session.page.layoutHash, pageNumber: session.page.pageNumber, expectedRevision: session.revision,
    changes: Object.entries(edits).map(([id, mine]) => mine.annotation ? { type: 'put', annotation: mine.annotation } : { type: 'remove', id }),
  };
}

/**
 * Reference implementation of a host's save. Returns the next session together with the answer.
 * `answered` maps request ids to earlier answers, so sending a request again changes nothing.
 */
export function applySave(session: AnnotationSession, value: unknown, answered: ReadonlyMap<string, SaveResult> = new Map()): { session: AnnotationSession; result: SaveResult } {
  const reject = (reason: Extract<SaveResult, { status: 'rejected' }>['reason']) => ({ session, result: { status: 'rejected', reason } as const });
  if (!isRecord(value) || value.contract !== SESSION_CONTRACT || typeof value.requestId !== 'string' || !Array.isArray(value.changes) || value.changes.length > sessionLimits.annotations) return reject('invalid');
  if (value.documentId !== session.documentId || value.sourceHash !== session.page.sourceHash || value.pageNumber !== session.page.pageNumber) return reject('different_document');
  if (value.layoutHash !== session.page.layoutHash) return reject('different_layout');
  const earlier = answered.get(value.requestId);
  if (earlier) return { session, result: earlier };
  if (value.expectedRevision !== session.revision) return { session, result: { status: 'conflict', session } };
  const next = new Map(session.annotations.map((item) => [item.id, item]));
  try {
    for (const change of value.changes as unknown[]) {
      if (!isRecord(change)) return reject('invalid');
      if (change.type === 'remove' && typeof change.id === 'string') {
        // Rejecting a suggestion is part of reviewing; deleting settled work needs the edit capability.
        const target = next.get(change.id);
        if (target?.locked || !session.capabilities.edit && !(session.capabilities.review && target && !isSettled(target, session.page))) return reject('not_allowed');
        next.delete(change.id);
      } else if (change.type === 'put') {
        const annotation = parseAnnotation(change.annotation); const before = next.get(annotation.id);
        if (before?.locked || !session.capabilities.edit && !(session.capabilities.review && before && same({ ...annotation, ...reviewFields(before) }, before))) return reject('not_allowed');
        next.set(annotation.id, annotation);
      } else return reject('invalid');
    }
  } catch { return reject('invalid'); }
  if (next.size > sessionLimits.annotations) return reject('invalid');
  const revision = session.revision + 1; const annotations = [...next.values()];
  return { session: { ...session, revision, annotations }, result: { status: 'saved', revision, annotations } };
}
/** The fields that confirming changes; anything else is an edit. */
const reviewFields = ({ uncertain, uncertaintyReason, provisional, editedByHuman, layoutHash }: SessionAnnotation) => ({ uncertain, uncertaintyReason, provisional, editedByHuman, layoutHash });

export const confirmAnnotation = (annotation: SessionAnnotation, page: SessionPage): SessionAnnotation => ({ ...annotation, uncertain: false, provisional: false, uncertaintyReason: '', editedByHuman: true, layoutHash: page.layoutHash });

/** Adds model suggestions on the host's side. A suggestion never replaces an annotation a person made, edited or confirmed. */
export function mergeSuggestions(session: AnnotationSession, suggestions: SessionAnnotation[], layoutHash: string): AnnotationSession {
  if (layoutHash !== session.page.layoutHash) return session;
  const human = new Set(session.annotations.filter((item) => item.source === 'manual' || item.source === 'recipe' || item.editedByHuman).map((item) => item.id));
  const incoming = suggestions.map(parseAnnotation).filter((item) => !human.has(item.id)).map((item) => ({ ...item, source: 'ai' as const, editedByHuman: false, uncertain: true, layoutHash }));
  if (!incoming.length) return session;
  const ids = new Set(incoming.map((item) => item.id));
  return { ...session, revision: session.revision + 1, annotations: [...session.annotations.filter((item) => !ids.has(item.id)), ...incoming] };
}
