import type { PaperBlock, PaperPageResult } from './paperOcrTypes';
import type { NormalizedTextBox } from './types';

/** Smallest box a person can shrink an annotation to; matches the drawing threshold in the workspace. */
export const MIN_BOX_SIZE = 0.008;

export type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se';
export type AnnotationMatchField = 'label' | 'note' | 'extractedText' | 'latex';
export interface AnnotationMatch {
  pageNumber: number;
  /** Position of the block in its page, used for the 1-based number shown on the page. */
  index: number;
  block: PaperBlock;
  field: AnnotationMatchField;
  snippet: string;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase();
const searchFields: AnnotationMatchField[] = ['label', 'note', 'extractedText', 'latex'];

/** Short single-line excerpt centred on the first hit so the result list stays scannable. */
export function matchSnippet(text: string, query: string, radius = 36): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  const at = normalize(flat).indexOf(normalize(query.trim()));
  if (at < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + query.trim().length + radius);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/**
 * Finds annotations across every page whose label, note, source excerpt or LaTeX contains the query.
 * Matching is case-insensitive and NFKC-normalised so full-width and half-width text match each other.
 * Each block appears once, under the first field that matches.
 */
export function searchAnnotations(pages: PaperPageResult[], query: string): AnnotationMatch[] {
  const needle = normalize(query.trim());
  if (!needle) return [];
  const matches: AnnotationMatch[] = [];
  for (const page of [...pages].sort((a, b) => a.pageNumber - b.pageNumber)) {
    page.blocks.forEach((block, index) => {
      const field = searchFields.find((name) => normalize(block[name] ?? '').includes(needle));
      if (field) matches.push({ pageNumber: page.pageNumber, index, block, field, snippet: matchSnippet(block[field] ?? '', query) });
    });
  }
  return matches;
}

/** Moves a box by a page-relative offset while keeping the whole box on the page. */
export function moveBox(box: NormalizedTextBox, dx: number, dy: number): NormalizedTextBox {
  return {
    ...box,
    x: Math.min(1 - box.width, Math.max(0, box.x + dx)),
    y: Math.min(1 - box.height, Math.max(0, box.y + dy)),
  };
}

/** Drags one corner of a box; the opposite corner stays fixed and the box never collapses or leaves the page. */
export function resizeBox(box: NormalizedTextBox, handle: ResizeHandle, dx: number, dy: number, minSize = MIN_BOX_SIZE): NormalizedTextBox {
  let left = box.x; let top = box.y; let right = box.x + box.width; let bottom = box.y + box.height;
  if (handle === 'nw' || handle === 'sw') left = Math.min(clamp01(left + dx), right - minSize);
  else right = Math.max(clamp01(right + dx), left + minSize);
  if (handle === 'nw' || handle === 'ne') top = Math.min(clamp01(top + dy), bottom - minSize);
  else bottom = Math.max(clamp01(bottom + dy), top + minSize);
  left = Math.max(0, left); top = Math.max(0, top); right = Math.min(1, right); bottom = Math.min(1, bottom);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Puts a deleted block back where it was, unless a block with the same id has been added since. */
export function restoreBlock(page: PaperPageResult, block: PaperBlock, index: number): PaperPageResult {
  if (page.blocks.some((item) => item.id === block.id)) return page;
  const blocks = [...page.blocks];
  blocks.splice(Math.min(Math.max(0, index), blocks.length), 0, block);
  return { ...page, blocks };
}

/** Confirms the listed blocks the same way the per-annotation Confirm button does. */
export function confirmBlocks(page: PaperPageResult, ids: ReadonlySet<string>): PaperPageResult {
  return { ...page, blocks: page.blocks.map((block) => ids.has(block.id) ? { ...block, uncertain: false, provisional: false, uncertaintyReason: '', editedByHuman: true } : block) };
}

/** Puts earlier copies of blocks back by id; blocks deleted since then stay deleted. */
export function revertBlocks(page: PaperPageResult, previous: readonly PaperBlock[]): PaperPageResult {
  const byId = new Map(previous.map((block) => [block.id, block]));
  return { ...page, blocks: page.blocks.map((block) => byId.get(block.id) ?? block) };
}
