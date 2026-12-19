const graphemes = new Intl.Segmenter();

/** Bound the original text, not the search key used for lookup. */
export function pageSearchExcerpt(line: string, key: string, index: number, length: number, limit: number, pdf = false) {
  if (line.length <= limit) return line;
  const segments = graphemes.segment(line);
  let start = index;
  let end = index + length;
  // For example, 'İ' can lowercase to 'i' plus a combining dot.
  // In PDF keys, NFC composition or whitespace folding can cancel that
  // expansion elsewhere, so equal total lengths do not guarantee equal offsets.
  if (key.length !== line.length || (pdf && (line.normalize('NFC') !== line || /\s{2}/u.test(line)))) {
    let offset = 0;
    let afterSpace = false;
    for (const part of segments) {
      let value = part.segment;
      if (pdf) {
        value = value.normalize('NFC').replace(/\s+/gu, ' ');
        const endsInSpace = value.endsWith(' ');
        if (afterSpace && value.startsWith(' ')) value = value.slice(1);
        afterSpace = endsInSpace;
      }
      const next = offset + value.toLocaleLowerCase().length;
      if (offset <= index && index < next) start = part.index;
      if (next >= index + length) {
        end = part.index + part.segment.length;
        break;
      }
      offset = next;
    }
  }

  const context = Math.max(0, Math.floor((limit - (end - start)) / 2));
  let left = Math.min(line.length - limit, Math.max(0, start - context));
  let right = left + limit;
  const first = segments.containing(left)!;
  const last = segments.containing(right - 1)!;
  // Trim partial context graphemes, but never discard a hit inside an
  // oversized cluster. Always keep the final slice on code point boundaries.
  if (first.index < left) left = Math.min(start, first.index + first.segment.length);
  if (last.index + last.segment.length > right) right = Math.max(Math.min(end, right), last.index);
  if (/[\uDC00-\uDFFF]/.test(line[left]!)) left++;
  if (/[\uD800-\uDBFF]/.test(line[right - 1]!)) right--;
  return line.slice(left, right);
}
