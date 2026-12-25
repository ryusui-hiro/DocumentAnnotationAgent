/**
 * Text folded for looking a word up, with where each character came from.
 *
 * Documents write the same word in several ways: full-width Latin, half-width
 * kana, `㈱`, a variation selector after a kanji, a radical such as `⻑` that
 * some PDF fonts give for `長`, or spaces put between kanji to spread them.
 * The folded text is only compared; what is shown stays the original.
 */
export type FoldedText = {
  text: string;
  /** For each UTF-16 unit of `text`, the range of the original it came from. */
  starts: number[];
  ends: number[];
};

const graphemes = new Intl.Segmenter();

// Radicals that NFKC leaves alone and that PDF fonts give in place of the kanji.
const radicals = new Map(Object.entries({
  '⺟': '母', '⺠': '民', '⻁': '虎', '⻄': '西', '⻆': '角', '⻑': '長', '⻔': '門', '⻘': '青', '⻚': '頁', '⻛': '風',
  '⻜': '飛', '⻝': '食', '⻢': '馬', '⻣': '骨', '⻤': '鬼', '⻥': '魚', '⻦': '鳥', '⻨': '麦', '⻩': '黄', '⻫': '斉',
  '⻭': '歯', '⻯': '竜', '⻲': '亀',
}));

const cjk = /[\u3001-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u{20000}-\u{3ffff}]/u;
const variationSelectors = /[\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

export function isCjk(character: string | undefined) {
  return character !== undefined && cjk.test(character);
}

export function foldForSearch(value: string): FoldedText {
  const pieces: Array<{ text: string; start: number; end: number }> = [];
  for (const { segment, index } of graphemes.segment(value)) {
    const folded = segment.normalize('NFKC').replace(variationSelectors, '').toLocaleLowerCase();
    const text = /^\s*$/u.test(folded) ? (folded ? ' ' : '') : [...folded].map((character) => radicals.get(character) ?? character).join('');
    if (!text || (text === ' ' && (!pieces.length || pieces.at(-1)!.text === ' '))) continue;
    pieces.push({ text, start: index, end: index + segment.length });
  }
  if (pieces.at(-1)?.text === ' ') pieces.pop();
  let text = '';
  const starts: number[] = [];
  const ends: number[] = [];
  pieces.forEach((piece, index) => {
    // A space beside a kanji or kana is layout, not a word boundary.
    if (piece.text === ' ' && (isCjk([...pieces[index - 1]!.text].at(-1)) || isCjk([...pieces[index + 1]!.text][0]))) return;
    text += piece.text;
    for (let unit = 0; unit < piece.text.length; unit += 1) {
      starts.push(piece.start);
      ends.push(piece.end);
    }
  });
  return { text, starts, ends };
}
