import type { ExtractionRow } from './extractionFields';

export type AnalysisSource = {
  id: number;
  documentId: string;
  page: number;
  blockId: string;
  fileName: string;
  sourceHash: string;
  sourcePageNumber: number;
  field: string;
  value: string;
  note?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  auto: boolean;
};

/** Covers x and width each rounded to four decimals. Larger overflow is a bad location. */
const EDGE = 2e-4;

export function pageBox(x: number, y: number, width: number, height: number) {
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const axis = (start: number, size: number) => {
    const end = start + size;
    if (start < -EDGE || end > 1 + EDGE) return null;
    if (start >= 0 && end <= 1) return { start, size };
    const from = Math.max(0, start);
    const length = Math.min(1, end) - from;
    return length > 0 ? { start: from, size: length } : null;
  };
  const h = axis(x, width);
  const v = axis(y, height);
  return h && v ? { x: h.start, y: v.start, width: h.size, height: v.size } : null;
}

export function toSources(rows: ExtractionRow[]): AnalysisSource[] {
  return rows.flatMap((r) => {
    const { field, value, sourcePageNumber, x, y, width, height } = r;
    if (r.record !== 'value' || r.fieldStatus !== 'found' || r.reviewStatus === 'needs_review' || r.error) return [];
    if (r.pageStatus !== 'complete' && r.pageStatus !== 'manual') return [];
    if (!field?.trim() || !value?.trim() || !r.blockId || !r.sourceHash || !r.reviewStatus) return [];
    if (sourcePageNumber === null || !Number.isSafeInteger(sourcePageNumber) || sourcePageNumber < 1) return [];
    if (x === null || y === null || width === null || height === null) return [];
    const box = pageBox(x, y, width, height);
    if (!box) return [];
    return [
      {
        id: 0,
        documentId: r.documentId,
        page: r.pageNumber ?? sourcePageNumber,
        blockId: r.blockId,
        fileName: r.fileName,
        sourceHash: r.sourceHash,
        sourcePageNumber,
        field,
        value,
        note: r.note || undefined,
        ...box,
        auto: r.reviewStatus === 'auto',
      },
    ];
  });
}
