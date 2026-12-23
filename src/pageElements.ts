import type { PaperBlock } from './paperOcrTypes';
import { extractPositionedTextBlocks, findPositionedTextTargets, type PositionedTextBlock } from './textTarget';
import type { NormalizedTextBox } from './types';

/** Elements of one page as the converter wrote them. Pages that are pictures have none, and ids are never invented. */
export type PageElements = PositionedTextBlock[];
export const readPageElements = (svg: string): PageElements => extractPositionedTextBlocks(svg, 1000);

/** A cell or shape in the original file. PDF converters only name a font there, which says nothing about the place. */
export const sourceName = (element: PositionedTextBlock) => element.sourceId && !element.sourceId.startsWith('page:') ? element.sourceId : '';
export const elementName = (element: PositionedTextBlock) => sourceName(element) || element.elementId || '';

/** Ignores spaces, hyphens and width variants, which differ between a transcription and the text of a page. */
const compact = (value: string) => value.normalize('NFKC').replace(/[\s\p{Pd}\u00ad]+/gu, '').toLocaleLowerCase();
const slack = 0.004;
const inside = (element: PositionedTextBlock, box: NormalizedTextBox) => {
  const x = element.boundingBox.x + element.boundingBox.width / 2; const y = element.boundingBox.y + element.boundingBox.height / 2;
  return x >= box.x - slack && x <= box.x + box.width + slack && y >= box.y - slack && y <= box.y + box.height + slack;
};
const touches = (element: PositionedTextBlock, box: NormalizedTextBox) => element.boundingBox.x < box.x + box.width && element.boundingBox.x + element.boundingBox.width > box.x
  && element.boundingBox.y + element.boundingBox.height * 0.3 < box.y + box.height && element.boundingBox.y + element.boundingBox.height * 0.7 > box.y;

/**
 * `element`: the box holds text elements and they agree with the excerpt. `geometry`: only the position is known, as on a scan.
 * The rest contradict the page: the excerpt is printed `elsewhere`, in several other places (`ambiguous`), or not at all (`not_printed`).
 */
export type Grounding = { state: 'element' | 'geometry' | 'elsewhere' | 'ambiguous' | 'not_printed'; elements: PageElements };

export function groundBlock(block: Pick<PaperBlock, 'bbox' | 'extractedText' | 'type'>, page: PageElements): Grounding {
  const excerpt = compact(block.extractedText); const matches = (elements: PageElements) => {
    const text = compact(elements.map((element) => element.text).join(' '));
    if (text.includes(excerpt)) return true;
    // Table rows and captions are transcribed in another order than the page stores them.
    const words = block.extractedText.split(/\s+/u).map(compact).filter(Boolean); const found = words.filter((word) => text.includes(word)).join('').length;
    return words.length > 1 && found >= excerpt.length * 0.8;
  };
  const held = page.filter((element) => inside(element, block.bbox));
  if (!excerpt) return { state: held.length ? 'element' : 'geometry', elements: held };
  // Line boxes overlap a little, so a neighbour with other text can fall inside. Only what the excerpt speaks of is kept.
  const spoken = (elements: PageElements) => { const own = elements.filter((element) => { const text = compact(element.text); return text && (excerpt.includes(text) || text.includes(excerpt)); }); return own.length && matches(own) ? own : elements; };
  if (held.length && matches(held)) return { state: 'element', elements: spoken(held) };
  // A box around part of a long line does not reach the middle of that line.
  const near = page.filter((element) => inside(element, block.bbox) || touches(element, block.bbox));
  if (near.length && matches(near)) return { state: 'element', elements: spoken(near) };
  const places = compact(page.map((element) => element.text).join(' ')).split(excerpt).length - 1;
  if (places) return { state: places > 1 ? 'ambiguous' : 'elsewhere', elements: [] };
  // Figures and formulas are often drawn as outlines, so missing text proves nothing there.
  if (!near.length || block.type === 'figure' || block.type === 'equation') return { state: 'geometry', elements: held };
  return { state: 'not_printed', elements: [] };
}

/** Sends a model's annotations back to a person when the page contradicts them. Work a person did is not touched. */
export function flagUngrounded(blocks: PaperBlock[], page: PageElements, reasons: Record<'elsewhere' | 'ambiguous' | 'not_printed', string>): PaperBlock[] {
  return blocks.map((block) => {
    if (block.source !== 'ai' || block.editedByHuman) return block;
    const { state } = groundBlock(block, page);
    if (state === 'element' || state === 'geometry') return block;
    return { ...block, uncertain: true, uncertaintyReason: [reasons[state], block.uncertaintyReason].filter(Boolean).join(' ').slice(0, 1000) };
  });
}

/** The characters inside a dragged box, one line per element, so half a line can be marked. Null where the page has no text. */
export function markText(box: NormalizedTextBox, page: PageElements): { boxes: NormalizedTextBox[]; text: string } | null {
  const lines = page.filter((element) => touches(element, box)).flatMap((element) => {
    const characters = Array.from(element.text); const marked = characters.flatMap((character, index) => { const at = element.characterBoxes?.[index] ?? (characters.length === 1 ? element.boundingBox : undefined); const middle = at && at.x + at.width / 2; return at && middle! >= box.x && middle! <= box.x + box.width ? [{ character, at }] : []; });
    const text = marked.map((item) => item.character).join('').trim(); if (!text) return [];
    const left = Math.min(...marked.map((item) => item.at.x)); const right = Math.max(...marked.map((item) => item.at.x + item.at.width));
    return [{ text, box: { x: left, y: element.boundingBox.y, width: right - left, height: element.boundingBox.height } }];
  });
  return lines.length ? { boxes: lines.map((line) => line.box), text: lines.map((line) => line.text).join('\n') } : null;
}

/** Where a quote stands on a page now. Null when it is missing or stands in more than one place. */
export function findQuote(quote: string, page: PageElements): NormalizedTextBox | null {
  const [first, second] = quote.trim() ? findPositionedTextTargets(page, quote, 2) : [];
  return first && !second && first.occurrences === 1 ? first.boundingBox : null;
}
