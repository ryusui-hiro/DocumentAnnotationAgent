import type { Annotation, AnnotationCandidate, ConvertedPage } from './types';

/** Page number → layout hash, as saved with a workspace. */
export type PageLayouts = Record<string, string>;

export const LAYOUT_CHANGED_REASON = 'This page now renders differently than when the annotation was saved, so check that its position still fits.';

export function pageLayoutMap(pages: ReadonlyArray<Pick<ConvertedPage, 'pageNumber' | 'layoutHash'>> | undefined): PageLayouts {
  const layouts: PageLayouts = {};
  for (const page of pages ?? []) if (page.layoutHash) layouts[String(page.pageNumber)] = page.layoutHash;
  return layouts;
}

/** Pages whose saved and current layout hashes are both known and differ. A missing hash is not treated as a change. */
export function changedLayoutPages(saved: unknown, current: PageLayouts): Set<number> {
  const changed = new Set<number>();
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return changed;
  for (const [page, hash] of Object.entries(saved as Record<string, unknown>)) {
    const now = current[page];
    if (typeof hash === 'string' && now && hash !== now && Number.isInteger(Number(page))) changed.add(Number(page));
  }
  return changed;
}

/**
 * Annotations restored onto a page that renders differently go back to review instead of being shown as settled.
 * Their content and human-review history are kept; only the position is marked as needing a check.
 */
export function flagAnnotationsOnChangedPages(annotations: Annotation[], candidates: AnnotationCandidate[], changed: ReadonlySet<number>) {
  if (!changed.size) return { annotations, candidates, flagged: 0 };
  const flag = <T extends Annotation>(item: T): T => item.reason?.startsWith(LAYOUT_CHANGED_REASON)
    ? { ...item, requiresReview: true }
    : { ...item, requiresReview: true, reason: item.reason ? `${LAYOUT_CHANGED_REASON} ${item.reason}` : LAYOUT_CHANGED_REASON };
  const moved = annotations.filter((item) => changed.has(item.pageNumber)).map(flag);
  return {
    annotations: annotations.filter((item) => !changed.has(item.pageNumber)),
    candidates: [...candidates.map((item) => changed.has(item.pageNumber) ? flag(item) : item), ...moved],
    flagged: moved.length + candidates.filter((item) => changed.has(item.pageNumber)).length,
  };
}
