import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { applySave, SESSION_CONTRACT, sessionLimits, type AnnotationSession, type SaveResult, type SessionAnnotation } from '../../src/embed/session';
import type { DocumentAnnotationRecord } from '../../src/types';
import { pageLayoutHash } from '../layoutIdentity';
import type { DocumentSource, OpenDocument } from './documentTools';
import { defineTool, type McpView } from './protocol';

/** The annotation editor offered as an MCP Apps view (Issue #43). It is built by `npm run build:annotator`. */
export const VIEW_URI = 'ui://astra-annotator/page';
export const SAVE_TOOL = 'save_page_annotations';
const builtView = new URL('../../dist-annotator/mcp-view.html', import.meta.url);

export const annotationView = (file: URL = builtView): McpView => ({
  uri: VIEW_URI, name: 'Page annotations', description: 'One page with its annotations, to select, correct, confirm and save them.',
  html: () => readFile(file, 'utf8').catch(() => { throw new Error('The annotation view is not built. Run "npm run build:annotator" in the Astra Annotator folder to use it.'); }),
});

type PageState = { revision: number; seen: string; answered: Map<string, SaveResult> };
const states = new WeakMap<OpenDocument, Map<number, PageState>>();

const pageRecords = (document: OpenDocument, page: number) => document.annotations.list()
  .filter(({ target }) => target.kind === 'page' ? target.page === page : target.kind === 'slide' && target.slide === page);

function toSessionAnnotation(document: OpenDocument, record: DocumentAnnotationRecord, layoutHash: string): SessionAnnotation[] {
  const { target } = record;
  if (target.kind !== 'page' && target.kind !== 'slide') return [];
  const { x, y, width, height } = target.boundingBox;
  const bbox = { x, y, width: Math.min(width, 1 - x), height: Math.min(height, 1 - y) };
  if (bbox.width <= 0 || bbox.height <= 0) return [];
  const note = record.note ?? ''; const excerpt = record.excerpt ?? '';
  const tooLong = record.label.length > sessionLimits.label || note.length > sessionLimits.note || excerpt.length > sessionLimits.text;
  return [{
    id: record.id, type: 'region', bbox, label: record.label.slice(0, sessionLimits.label), note: note.slice(0, sessionLimits.note), extractedText: excerpt.slice(0, sessionLimits.text), latex: null,
    uncertain: record.status === 'needs_review', uncertaintyReason: '', provisional: false, editedByHuman: Boolean(record.reviewedByHuman), source: record.source === 'manual' ? 'manual' : 'ai', layoutHash,
    // Text cut for display must not be saved back over the full text.
    ...(tooLong || document.annotations.locked?.(record) ? { locked: true } : {}),
  }];
}

/** The page as the editor sees it. Whoever changed the annotations, their revision goes up. */
function currentSession(document: OpenDocument, pageNumber: number): { session: AnnotationSession; state: PageState } {
  const page = document.report.pages.find((item) => item.number === pageNumber);
  if (!page) throw new Error(`Page ${pageNumber} does not exist.`);
  const layoutHash = pageLayoutHash(page.svg);
  const annotations = pageRecords(document, pageNumber).flatMap((record) => toSessionAnnotation(document, record, layoutHash)).slice(0, sessionLimits.annotations);
  const seen = createHash('sha256').update(JSON.stringify(annotations)).digest('hex');
  const pages = states.get(document) ?? new Map<number, PageState>(); states.set(document, pages);
  // Starting from the clock keeps a revision from before a document was shared again from matching a new one.
  const state = pages.get(pageNumber) ?? { revision: Date.now(), seen, answered: new Map() }; pages.set(pageNumber, state);
  if (state.seen !== seen) { state.seen = seen; state.revision += 1; }
  return {
    state,
    session: {
      contract: SESSION_CONTRACT, documentId: document.id, title: document.fileName.slice(0, 500), image: '', revision: state.revision, annotations, capabilities: { edit: true, review: true },
      page: { sourceHash: document.sourceHash, layoutHash, pageNumber, width: page.widthPoints, height: page.heightPoints },
    },
  };
}

/** `renderPage` supplies a PNG: the document's own SVG never reaches the view. */
export type RenderPage = (document: OpenDocument, pageNumber: number, width: number) => Promise<Buffer>;
export async function viewSession(document: OpenDocument, pageNumber: number, renderPage: RenderPage): Promise<AnnotationSession> {
  const image = `data:image/png;base64,${(await renderPage(document, pageNumber, 1600)).toString('base64')}`;
  return { ...currentSession(document, pageNumber).session, image };
}

function toRecord(document: OpenDocument, pageNumber: number, item: SessionAnnotation, before?: DocumentAnnotationRecord): DocumentAnnotationRecord {
  const bbox = { ...item.bbox, width: Math.min(item.bbox.width, 1 - item.bbox.x), height: Math.min(item.bbox.height, 1 - item.bbox.y) };
  const label = item.label ?? ''; const note = item.note || undefined; const excerpt = item.extractedText || undefined;
  const old = before && (before.target.kind === 'page' || before.target.kind === 'slide') ? before.target.boundingBox : undefined;
  const moved = !old || (['x', 'y', 'width', 'height'] as const).some((key) => Math.abs(old[key] - bbox[key]) > 1e-9);
  const changed = moved || before!.label !== label || (before!.note || undefined) !== note;
  return {
    ...(before ?? { id: item.id, documentId: document.id, sourceHash: document.sourceHash, reviewPriority: 'medium' }),
    target: !moved ? before!.target : document.report.sourceFormat.toLowerCase() === 'pptx' ? { kind: 'slide', slide: pageNumber, boundingBox: bbox } : { kind: 'page', page: pageNumber, boundingBox: bbox },
    label, note, excerpt, evidence: excerpt ?? label, explanation: note ?? label,
    status: item.uncertain ? 'needs_review' : before && changed ? 'corrected' : 'approved', requiresReview: item.uncertain,
    source: before?.source ?? 'manual', reviewedByHuman: true,
  };
}

/** Called by the view, not by the model: MCP Apps hosts hide app-only tools from the agent. */
export const saveTool = (source: DocumentSource, renderPage: RenderPage) => defineTool({
  name: SAVE_TOOL,
  title: 'Save page annotations',
  description: 'Used by the annotation view to save what the person changed on one page.',
  input: z.looseObject({ contract: z.literal(SESSION_CONTRACT), requestId: z.string().min(1).max(200), documentId: z.string().min(1).max(300), pageNumber: z.number().int().min(1), sourceHash: z.string(), layoutHash: z.string(), expectedRevision: z.number().int(), changes: z.array(z.unknown()).max(sessionLimits.annotations) }),
  ui: { visibility: ['app'] },
  run: async (request) => {
    const document = source.get(request.documentId);
    const { session, state } = currentSession(document, request.pageNumber);
    let { session: next, result } = applySave(session, request, state.answered);
    if (result.status === 'saved' && next !== session) {
      const before = new Map(session.annotations.map((item) => [item.id, item])); const records = new Map(pageRecords(document, request.pageNumber).map((record) => [record.id, record]));
      const kept = new Set(next.annotations.map((item) => item.id));
      for (const id of before.keys()) if (!kept.has(id)) document.annotations.remove(id);
      for (const item of next.annotations) if (before.get(item.id) !== item) document.annotations.add(toRecord(document, request.pageNumber, item, records.get(item.id)));
      const stored = currentSession(document, request.pageNumber).session;
      result = { status: 'saved', revision: stored.revision, annotations: stored.annotations };
      state.answered.set(request.requestId, result);
      if (state.answered.size > 100) state.answered.delete(state.answered.keys().next().value!);
    } else if (result.status === 'conflict') result = { status: 'conflict', session: await viewSession(document, request.pageNumber, renderPage) };
    return { content: [{ type: 'text', text: `Page ${request.pageNumber}: ${result.status}${result.status === 'rejected' ? ` (${result.reason})` : ''}.` }], structuredContent: result };
  },
});
