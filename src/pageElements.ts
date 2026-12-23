import { compactText, sourceName, touches, type PageElements } from './elementPicking';
import type { PaperBlock } from './paperOcrTypes';
import { extractPositionedTextBlocks, findPositionedTextTargets, type PositionedTextBlock } from './textTarget';
import type { NormalizedTextBox } from './types';

export { sourceName, type PageElements };

/** Elements of one page as the converter wrote them. Pages that are pictures have none, and ids are never invented. */
export const readPageElements = (svg: string): PageElements => extractPositionedTextBlocks(svg, 1000);

export const elementName = (element: PositionedTextBlock) => sourceName(element) || element.elementId || '';

const slack = 0.004;
const inside = (element: PositionedTextBlock, box: NormalizedTextBox) => {
  const x = element.boundingBox.x + element.boundingBox.width / 2; const y = element.boundingBox.y + element.boundingBox.height / 2;
  return x >= box.x - slack && x <= box.x + box.width + slack && y >= box.y - slack && y <= box.y + box.height + slack;
};
/**
 * `element`: the box holds text elements and they agree with the excerpt. `geometry`: only the position is known, as on a scan.
 * The rest contradict the page: the excerpt is printed `elsewhere`, in several other places (`ambiguous`), or not at all (`not_printed`).
 */
export type Grounding = { state: 'element' | 'geometry' | 'elsewhere' | 'ambiguous' | 'not_printed'; elements: PageElements };

export function groundBlock(block: Pick<PaperBlock, 'bbox' | 'extractedText' | 'type'>, page: PageElements): Grounding {
  const excerpt = compactText(block.extractedText); const matches = (elements: PageElements) => {
    const text = compactText(elements.map((element) => element.text).join(' '));
    if (text.includes(excerpt)) return true;
    // Table rows and captions are transcribed in another order than the page stores them.
    const words = block.extractedText.split(/\s+/u).map(compactText).filter(Boolean); const found = words.filter((word) => text.includes(word)).join('').length;
    return words.length > 1 && found >= excerpt.length * 0.8;
  };
  const held = page.filter((element) => inside(element, block.bbox));
  if (!excerpt) return { state: held.length ? 'element' : 'geometry', elements: held };
  // Line boxes overlap a little, so a neighbour with other text can fall inside. Only what the excerpt speaks of is kept.
  const spoken = (elements: PageElements) => { const own = elements.filter((element) => { const text = compactText(element.text); return text && (excerpt.includes(text) || text.includes(excerpt)); }); return own.length && matches(own) ? own : elements; };
  if (held.length && matches(held)) return { state: 'element', elements: spoken(held) };
  // A box around part of a long line does not reach the middle of that line.
  const near = page.filter((element) => inside(element, block.bbox) || touches(element, block.bbox));
  if (near.length && matches(near)) return { state: 'element', elements: spoken(near) };
  const places = compactText(page.map((element) => element.text).join(' ')).split(excerpt).length - 1;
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

/** Where a quote stands on a page now. Null when it is missing or stands in more than one place. */
export function findQuote(quote: string, page: PageElements): NormalizedTextBox | null {
  const [first, second] = quote.trim() ? findPositionedTextTargets(page, quote, 2) : [];
  return first && !second && first.occurrences === 1 ? first.boundingBox : null;
}
