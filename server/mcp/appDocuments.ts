import { z } from 'zod';
import type { PreviewReport } from 'document-svg';
import type { DocumentAnnotationRecord } from '../../src/types';
import { PagedDocumentAdapter } from '../documentAdapter';
import type { SpreadsheetDocumentAdapter } from '../spreadsheetAdapter';
import type { DocumentSource, OpenDocument } from './documentTools';

const unit = z.number().min(0).max(1);

/** What the open app sends on every sync: its current annotations and the last agent change it has applied. */
export const agentSyncSchema = z.object({
  cursor: z.number().int().min(0),
  annotations: z.array(z.object({
    id: z.string().min(1).max(300),
    pageNumber: z.number().int().min(1).max(2000),
    bbox: z.object({ x: unit, y: unit, width: unit, height: unit }).strict(),
    label: z.string().max(1000),
    note: z.string().max(20_000),
    excerpt: z.string().max(50_000),
    needsReview: z.boolean(),
    editedByHuman: z.boolean(),
    source: z.enum(['manual', 'ai']),
  }).strict()).max(5000),
}).strict();
export type AgentSyncRequest = z.infer<typeof agentSyncSchema>;

export type AgentChange =
  | { seq: number; kind: 'add'; annotation: { id: string; pageNumber: number; bbox: { x: number; y: number; width: number; height: number }; label: string; note: string; excerpt: string; needsReview: boolean } }
  | { seq: number; kind: 'remove'; annotationId: string };

type SharedDocument = {
  document: OpenDocument;
  snapshot: DocumentAnnotationRecord[];
  /** Agent changes the app has not confirmed yet, oldest first. */
  pending: Array<{ change: AgentChange; record?: DocumentAnnotationRecord }>;
  lastSeq: number;
  syncedAt: number;
};

type AppSession = { id: string; fileName: string; sourceHash: string; report: PreviewReport; spreadsheet?: SpreadsheetDocumentAdapter };

const maxPendingChanges = 1000;

/**
 * Documents the person chose to share from the open app with an agent.
 * The app owns the annotations: it sends its current state, and receives agent changes to apply.
 */
export class AppDocumentShares implements DocumentSource {
  private readonly shares = new Map<string, SharedDocument>();

  constructor(
    private readonly isOpen: (documentId: string) => boolean,
    /** Background tabs run timers about once a minute, so a share outlives several missed syncs. */
    private readonly staleAfterMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  sync(session: AppSession, request: AgentSyncRequest): { cursor: number; changes: AgentChange[] } {
    const share = this.shares.get(session.id) ?? this.create(session, request.cursor);
    share.syncedAt = this.now();
    share.snapshot = request.annotations
      .filter((item) => session.report.pages.some((page) => page.number === item.pageNumber))
      .map((item) => toRecord(share.document, item));
    share.pending = share.pending.filter(({ change }) => change.seq > request.cursor);
    return { cursor: share.lastSeq, changes: share.pending.map(({ change }) => change) };
  }

  stop(documentId: string) {
    return this.shares.delete(documentId);
  }

  get(documentId: string) {
    const share = this.live().find((item) => item.document.id === documentId);
    if (!share) throw new Error(`No shared document has id ${documentId}. Call list_documents; the person shares a document from the open app.`);
    return share.document;
  }

  list() {
    return this.live().map((share) => share.document);
  }

  /** A share the app has stopped syncing is hidden but kept, so changes made just before are not lost if it comes back. */
  private live() {
    for (const id of this.shares.keys()) if (!this.isOpen(id)) this.shares.delete(id);
    return [...this.shares.values()].filter((share) => this.now() - share.syncedAt <= this.staleAfterMs);
  }

  private create(session: AppSession, cursor: number): SharedDocument {
    const pages = new PagedDocumentAdapter(session.fileName, session.report, session.id);
    const share: SharedDocument = {
      document: {
        id: session.id, fileName: session.fileName, extension: '', sourceHash: session.sourceHash, report: session.report, pages,
        ...(session.spreadsheet ? { workbook: session.spreadsheet } : {}),
        annotations: {
          list: () => current(share),
          locked: (record) => !agentOwned(record),
          add: (annotation) => {
            // The app records who decided, and it can't tell a person in an agent's view from the agent: this stays the agent's until confirmed there.
            const id = annotation.id.startsWith('mcp-') ? annotation.id : `mcp-${annotation.id}`;
            if (current(share).some((item) => item.id === id)) share.document.annotations.remove(id);
            const record = pages.annotate({ ...annotation, id, source: 'ai', reviewedByHuman: false, status: annotation.status === 'needs_review' ? 'needs_review' : 'auto' });
            pages.removeAnnotation(record.id);
            const target = record.target;
            if (target.kind !== 'page' && target.kind !== 'slide') throw new Error('Only page regions can be annotated in the app.');
            push(share, (seq) => ({
              record,
              change: {
                seq, kind: 'add', annotation: {
                  id: record.id, pageNumber: target.kind === 'page' ? target.page : target.slide, bbox: target.boundingBox,
                  label: record.label, note: record.note ?? '', excerpt: record.excerpt ?? '', needsReview: record.status === 'needs_review',
                },
              },
            }));
            return record;
          },
          remove: (annotationId) => {
            const record = current(share).find((item) => item.id === annotationId);
            if (!record) return false;
            if (!agentOwned(record)) throw new Error('Only annotations an agent added, and nobody has edited or confirmed, can be removed here.');
            push(share, (seq) => ({ change: { seq, kind: 'remove', annotationId } }));
            return true;
          },
        },
      },
      snapshot: [], pending: [], lastSeq: cursor, syncedAt: this.now(),
    };
    this.shares.set(session.id, share);
    return share;
  }
}

const agentOwned = (record: DocumentAnnotationRecord) => record.id.startsWith('mcp-') && !record.reviewedByHuman;

function push(share: SharedDocument, build: (seq: number) => SharedDocument['pending'][number]) {
  if (share.pending.length >= maxPendingChanges) throw new Error('The app has not picked up earlier changes yet. Check that its window is still open, then retry.');
  share.pending.push(build(++share.lastSeq));
}

/** The app's last known annotations with agent changes it has not confirmed yet applied on top. */
function current(share: SharedDocument) {
  const records = new Map(share.snapshot.map((record) => [record.id, record]));
  for (const { change, record } of share.pending) {
    if (change.kind === 'remove') records.delete(change.annotationId);
    else if (record && !records.has(record.id)) records.set(record.id, record);
  }
  return [...records.values()];
}

function toRecord(document: OpenDocument, item: AgentSyncRequest['annotations'][number]): DocumentAnnotationRecord {
  const slides = document.report.sourceFormat.toLowerCase() === 'pptx';
  return {
    id: item.id, documentId: document.id, sourceHash: document.sourceHash,
    target: slides ? { kind: 'slide', slide: item.pageNumber, boundingBox: item.bbox } : { kind: 'page', page: item.pageNumber, boundingBox: item.bbox },
    label: item.label, note: item.note || undefined, excerpt: item.excerpt || undefined, evidence: item.excerpt || item.label, explanation: item.note || item.label,
    reviewPriority: 'medium', status: item.needsReview ? 'needs_review' : item.source === 'manual' ? 'approved' : item.editedByHuman ? 'corrected' : 'auto',
    requiresReview: item.needsReview, source: item.source, reviewedByHuman: item.editedByHuman,
  };
}
