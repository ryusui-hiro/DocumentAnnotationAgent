import type { PositionedTextBlock } from './textTarget';
import type { NormalizedTextBox } from './types';

/** Choosing text elements with a pointer. Kept apart from reading them, so the page surface doesn't load an SVG parser. */
export type PageElements = PositionedTextBlock[];
/** A cell or shape in the original file. PDF converters only name a font there, which says nothing about the place. */
export const sourceName = (element: PositionedTextBlock) => element.sourceId && !element.sourceId.startsWith('page:') ? element.sourceId : '';

/** Ignores spaces, hyphens and width variants, which differ between a transcription and the text of a page. */
export const compactText = (value: string) => value.normalize('NFKC').replace(/[\s\p{Pd}\u00ad]+/gu, '').toLocaleLowerCase();

export const touches = (element: PositionedTextBlock, box: NormalizedTextBox) => element.boundingBox.x < box.x + box.width && element.boundingBox.x + element.boundingBox.width > box.x
  && element.boundingBox.y + element.boundingBox.height * 0.3 < box.y + box.height && element.boundingBox.y + element.boundingBox.height * 0.7 > box.y;

/** What can be chosen at one point: the texts there, smallest first, and all texts of a cell or shape that holds several. */
export type ElementChoice = { name: string; elements: PageElements };
export function elementsAt(point: { x: number; y: number }, page: PageElements): ElementChoice[] {
  const area = ({ boundingBox: box }: PositionedTextBlock) => box.width * box.height;
  const hits = page.filter(({ boundingBox: box }) => point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height).sort((a, b) => area(a) - area(b));
  const groups = [...new Set(hits.map(sourceName).filter(Boolean))].map((name) => ({ name, elements: page.filter((element) => sourceName(element) === name) })).filter((group) => group.elements.length > 1);
  return [...hits.map((element) => ({ name: element.text, elements: [element] })), ...groups];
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
