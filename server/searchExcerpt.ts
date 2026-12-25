const graphemes = new Intl.Segmenter();

/** Bound the original text around the match from `start` to `end`. */
export function pageSearchExcerpt(line: string, start: number, end: number, limit: number) {
  if (line.length <= limit) return line;
  const segments = graphemes.segment(line);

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
