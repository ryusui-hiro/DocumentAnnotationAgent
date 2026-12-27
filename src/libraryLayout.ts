import type { ConvertedDocument } from './types';
import type { PaperPageResult } from './paperOcrTypes';
import type { LibraryEntry } from './desktopLibrary';
import type { PageElements } from './pageElements';
import { findPositionedTextTargets } from './textTarget';
import { withBox } from './shapes';

export function layoutOf(doc: ConvertedDocument): string {
  return JSON.stringify([doc.converter?.name, doc.converter?.version, ...doc.pages.map(page => page.layoutHash)]);
}

export function layoutChanged(entry: LibraryEntry, doc: ConvertedDocument) {
  if (entry.pageCount !== doc.pageCount) return true;
  // The caller has checked the file hash. Legacy PDFs and raster images
  // have fixed page geometry, including scans without a searchable text layer.
  if (!entry.layout) return /^(docx|pptx|xlsx)$/i.test(doc.fileType);
  if (entry.layout === layoutOf(doc)) return false;
  // A converter version bump alone need not invalidate a hand-drawn region.
  try {
    const saved: unknown = JSON.parse(entry.layout);
    if (Array.isArray(saved) && saved.length === doc.pageCount + 2 &&
        doc.pages.length === doc.pageCount && doc.pages.every((page, i) => page.layoutHash && saved[i + 2] === page.layoutHash)) return false;
  } catch { /* Invalid layout records must go back to review. */ }
  return true;
}

/** A changed page number or an old rectangle is not evidence. Only carry over
 * text found exactly once across the new pages, pending human confirmation.
 * The complete old results are archived separately, including handwritten shapes. */
export function relocatePages(old: PaperPageResult[], elements: ReadonlyMap<number, PageElements>, reason: string) {
  const pages = new Map<number, PaperPageResult>();
  for (const page of old) {
    for (const block of page.blocks) {
      if (!block.extractedText.trim() || block.shape) continue;
      const matches = [];
      for (const [number, lines] of elements) {
        for (const target of findPositionedTextTargets(lines, block.extractedText, 2)) matches.push({ number, target });
        if (matches.length > 1) break;
      }
      if (matches.length !== 1 || matches[0].target.occurrences !== 1) continue;
      const { number, target } = matches[0];
      const result = pages.get(number) ?? {
        pageNumber: number, sourcePageNumber: number, status: 'manual' as const,
        blocks: [], warnings: [reason], generatedAt: '', provider: '', model: '',
        extractionFields: page.extractionFields,
      } satisfies PaperPageResult;
      if (JSON.stringify(result.extractionFields) !== JSON.stringify(page.extractionFields)) result.extractionFields = undefined;
      const relocated = withBox(block, target.boundingBox);
      const run = block.run ?? (block.source === 'ai' && page.model
        ? { provider: page.provider, model: page.model, generatedAt: page.generatedAt, route: page.route } : undefined);
      const restored: PaperPageResult = { ...result, blocks: [...result.blocks, {
        ...relocated, run,
        id: result.blocks.some(item => item.id === block.id) ? crypto.randomUUID() : block.id,
        uncertain: true, uncertaintyReason: [reason, block.uncertaintyReason].filter(Boolean).join(' '),
      }] };
      pages.set(number, restored);
    }
  }
  return [...pages.values()].sort((a,b) => a.pageNumber-b.pageNumber);
}
