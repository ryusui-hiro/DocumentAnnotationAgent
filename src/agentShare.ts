import type { PaperBlock, PaperOcrDemo, PaperPageResult } from './paperOcrTypes';

/** Mirrors the API's sync response; the server module is not imported so the browser bundle stays free of Node code. */
export type AgentChange =
  | { seq: number; kind: 'add'; annotation: { id: string; pageNumber: number; bbox: PaperBlock['bbox']; label: string; note: string; excerpt: string; needsReview: boolean } }
  | { seq: number; kind: 'remove'; annotationId: string };

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** The app's annotations as the agent sees them. Streaming results that are not final yet are marked for review. */
export function annotationsForAgent(session: PaperOcrDemo) {
  return session.pages.flatMap((page) => page.blocks.filter((block) => !block.link).map((block) => ({
    id: block.id,
    pageNumber: page.pageNumber,
    bbox: { x: unit(block.bbox.x), y: unit(block.bbox.y), width: unit(block.bbox.width), height: unit(block.bbox.height) },
    label: block.label?.trim() || block.type,
    note: block.note ?? '',
    excerpt: block.extractedText,
    needsReview: Boolean(block.uncertain || block.provisional),
    editedByHuman: Boolean(block.editedByHuman),
    source: block.source ?? 'ai' as const,
  })));
}

/**
 * Applies agent changes in order. Repeating a change has no effect, and nothing a person edited or confirmed is removed.
 * reviewReason explains annotations the agent asked a person to check.
 */
export function applyAgentChanges(session: PaperOcrDemo, changes: readonly AgentChange[], reviewReason: string): PaperOcrDemo {
  let pages = session.pages;
  for (const change of changes) {
    if (change.kind === 'remove') {
      pages = pages.map((page) => page.blocks.some((block) => removable(block, change.annotationId)) ? { ...page, blocks: page.blocks.filter((block) => !removable(block, change.annotationId)) } : page);
      continue;
    }
    const { annotation } = change;
    if (!session.document.pages.some((page) => page.pageNumber === annotation.pageNumber)) continue;
    if (pages.some((page) => page.blocks.some((block) => block.id === annotation.id))) continue;
    const page: PaperPageResult = pages.find((item) => item.pageNumber === annotation.pageNumber)
      ?? { pageNumber: annotation.pageNumber, sourcePageNumber: session.paper.sourcePages[annotation.pageNumber - 1] ?? annotation.pageNumber, blocks: [], warnings: [], model: '', provider: '', generatedAt: '', status: 'manual' };
    const block: PaperBlock = {
      id: annotation.id, type: 'region', bbox: annotation.bbox, label: annotation.label, note: annotation.note, extractedText: annotation.excerpt, latex: null,
      uncertain: annotation.needsReview, uncertaintyReason: annotation.needsReview ? reviewReason : '', source: 'ai', agent: true, provisional: false,
    };
    const next = { ...page, status: page.status === 'unprocessed' ? 'manual' as const : page.status, blocks: [...page.blocks, block] };
    pages = [...pages.filter((item) => item.pageNumber !== next.pageNumber), next].sort((a, b) => a.pageNumber - b.pageNumber);
  }
  return pages === session.pages ? session : { ...session, pages };
}

const removable = (block: PaperBlock, id: string) => block.id === id && Boolean(block.agent) && !block.editedByHuman;
