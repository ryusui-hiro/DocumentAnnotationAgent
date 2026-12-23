import { compactText } from './elementPicking';
import { humanReviewed, placeholderLabels, type PaperBlock } from './paperOcrTypes';
import type { NormalizedTextBox } from './types';

/** Annotations of one page that say the same thing about the same place (Issue #40). Nothing is merged without a person asking for it. */
const overlap = 0.6;
function sharedArea(a: NormalizedTextBox, b: NormalizedTextBox): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x); const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const both = Math.max(0, width) * Math.max(0, height); return both / (a.width * a.height + b.width * b.height - both);
}
const named = (block: PaperBlock) => { const label = block.label?.trim() ?? ''; return placeholderLabels.has(label) ? '' : compactText(label); };
function alike(a: PaperBlock, b: PaperBlock): boolean {
  // Two decisions of a person are both meant, and different shapes are different marks.
  if (humanReviewed(a) && humanReviewed(b) || a.shape || b.shape || sharedArea(a.bbox, b.bbox) < overlap) return false;
  const texts = [compactText(a.extractedText), compactText(b.extractedText)]; const labels = [named(a), named(b)];
  // Two labels on one place are two findings, such as a value and the limit it breaks.
  return !(texts[0] && texts[1] && texts[0] !== texts[1]) && !(labels[0] && labels[1] && labels[0] !== labels[1]);
}

/** Groups of IDs, each with two or more members. */
export function findDuplicates(blocks: readonly PaperBlock[]): string[][] {
  const groups: PaperBlock[][] = [];
  // Joining only blocks that match every member keeps a chain of neighbours from becoming one.
  for (const block of blocks) { if (block.link || block.provisional) continue; const group = groups.find((items) => items.every((item) => alike(item, block))); if (group) group.push(block); else groups.push([block]); }
  return groups.filter((group) => group.length > 1).map((group) => group.map((block) => block.id));
}

/**
 * One annotation out of several. What a person decided wins, then an answer without doubt, then the longer excerpt. Empty fields are filled
 * from the others and notes are joined. Merging says that two answers are the same, not that they are right, so the review state stays.
 */
export function mergeBlocks(blocks: readonly PaperBlock[], ids: ReadonlySet<string>): PaperBlock[] {
  const group = blocks.filter((block) => ids.has(block.id) && !block.link); if (group.length < 2) return [...blocks];
  const rank = (block: PaperBlock) => humanReviewed(block) ? 3 : block.editedByHuman || block.source === 'manual' ? 2 : block.uncertain || block.provisional ? 0 : 1;
  const order = [...group].sort((a, b) => rank(b) - rank(a) || b.extractedText.length - a.extractedText.length); const keep = order[0]!;
  const first = (name: 'extractedText' | 'latex') => order.map((block) => block[name]).find(Boolean);
  const label = order.find(named)?.label ?? keep.label; const note = [...new Set(order.map((block) => block.note?.trim()).filter(Boolean))].join('\n').slice(0, 5000);
  const merged: PaperBlock = { ...keep, ...(label === undefined ? {} : { label }), ...(note || keep.note !== undefined ? { note } : {}), extractedText: first('extractedText') ?? '', latex: first('latex') ?? null };
  const gone = new Set(group.filter((block) => block !== keep).map((block) => block.id)); const joined = new Set<string>();
  return blocks.flatMap((block) => {
    if (block === keep) return [merged];
    if (gone.has(block.id)) return [];
    if (!block.link) return [block];
    const link = { from: gone.has(block.link.from) ? keep.id : block.link.from, to: gone.has(block.link.to) ? keep.id : block.link.to }; const ends = [link.from, link.to].sort().join('\n');
    if (link.from === link.to || joined.has(ends)) return [];
    joined.add(ends); return [link.from === block.link.from && link.to === block.link.to ? block : { ...block, link }];
  });
}
