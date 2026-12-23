import { matchSnippet, searchAnnotations, type AnnotationMatch } from './annotationEditing';
import { elementName, sourceName, type PageElements } from './pageElements';
import type { PaperPageResult } from './paperOcrTypes';
import { findPositionedTextTargets } from './textTarget';
import type { NormalizedTextBox } from './types';

/** A place on a page, found by its printed text or by the id of an element. Everything runs on the open document; nothing is sent. */
export type RegionMatch = { pageNumber: number; bbox: NormalizedTextBox; field: 'text' | 'element'; snippet: string; element: string };
export const regionLimits = { perPage: 20, total: 100 } as const;
const plain = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase();

/** `Feedback!B2`, `B2` and `cell-text-2-2` all name one cell. Ids must match whole, or B2 would also find B20. */
const named = (name: string | undefined, query: string) => Boolean(name) && (plain(name!) === query || plain(name!).endsWith(`!${query}`));

export function searchRegions(pages: ReadonlyMap<number, PageElements>, query: string): RegionMatch[] {
  const wanted = plain(query); if (!wanted) return [];
  const matches: RegionMatch[] = [];
  for (const [pageNumber, elements] of [...pages].sort(([a], [b]) => a - b)) {
    for (const element of elements) {
      if (named(element.elementId, wanted) || named(sourceName(element), wanted)) matches.push({ pageNumber, bbox: element.boundingBox, field: 'element', snippet: element.text, element: elementName(element) });
    }
    for (const target of findPositionedTextTargets(elements, query, regionLimits.perPage)) {
      const element = elements.find((item) => item.lineNumber === target.lineStart);
      const context = elements.filter((item) => item.lineNumber >= target.lineStart && item.lineNumber <= target.lineEnd).map((item) => item.text).join(' ');
      matches.push({ pageNumber, bbox: target.boundingBox, field: 'text', snippet: matchSnippet(context, query), element: element ? elementName(element) : '' });
    }
    if (matches.length >= regionLimits.total) break;
  }
  return matches.slice(0, regionLimits.total);
}

/** Annotations first: a person's own words are usually what they look for. */
export const searchDocument = (annotated: PaperPageResult[], pages: ReadonlyMap<number, PageElements>, query: string): { annotations: AnnotationMatch[]; regions: RegionMatch[] } => ({ annotations: searchAnnotations(annotated, query), regions: searchRegions(pages, query) });

/** The part of the page to show beside a result: the place with some room around it, as offsets and scale for a CSS background. */
export function cropView(bbox: NormalizedTextBox, page: { width: number; height: number }, frame: { width: number; height: number }) {
  const scale = Math.min(frame.width / (bbox.width * page.width * 1.3), frame.height / (bbox.height * page.height * 1.6), 2);
  const width = page.width * scale; const height = page.height * scale;
  const offset = (centre: number, size: number, room: number) => Math.min(0, Math.max(room - size, room / 2 - centre * size));
  return { width, height, x: offset(bbox.x + bbox.width / 2, width, frame.width), y: offset(bbox.y + bbox.height / 2, height, frame.height) };
}
