import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { preview, type PreviewReport } from 'document-svg';
import { previewRasterImage, rasterImageExtensions } from './imagePreview';

export const documentExtensions = new Set(['.pdf', '.docx', '.pptx', '.xlsx']);
export const convertibleExtensions = new Set([...documentExtensions, ...rasterImageExtensions]);

/** Pages kept in one session. */
export const maxOpenPages = 120;
/** The total converter pagination before a deliberate first-page slice; not a page count guessed from warnings. */
export type BoundedPreviewReport = PreviewReport & { totalPageCount?: number };
/** Pages converted to find the first ones of a longer document. */
const maxConvertedPages = 1000;

/** Older persisted reports used only the exact app-generated first-page warning. */
export function previewTotalPageCount(report: BoundedPreviewReport): number {
  if (Number.isSafeInteger(report.totalPageCount) && report.totalPageCount! >= report.pageCount) return report.totalPageCount!;
  const legacy = /^全(\d+)ページのうち、先頭の(\d+)ページだけを開きました。残りの(\d+)ページは、検索・注釈・確認の対象になりません。 \/ Only the first \2 of \1 pages are open; the other \3 are not searched, annotated or reviewed\.$/u.exec(report.warnings?.[0] ?? '');
  if (legacy) {
    const [total, open, missing] = legacy.slice(1).map(Number);
    if (Number.isSafeInteger(total) && open === report.pageCount && missing > 0 && total === open + missing) return total;
  }
  return report.pageCount;
}


/** The converter's refusal of a document with too many pages, slides or sheets, in the words of each format. */
export function isPageLimitError(error: unknown) {
  return error instanceof Error && /^safety limit exceeded: \w+ (?:contains \d+ (?:pages|slides)|prints \d+ sheets|pagination exceeds \d+ pages)/i.test(error.message);
}

/** The report of a document's first pages, with a warning that says how many are missing. */
export function firstPages(report: BoundedPreviewReport, count: number): BoundedPreviewReport {
  if (report.pages.length <= count) return report;
  const total = previewTotalPageCount(report);
  return {
    ...report,
    pageCount: count,
    totalPageCount: total,
    pages: report.pages.slice(0, count),
    warnings: [`全${total}ページのうち、先頭の${count}ページだけを開きました。残りの${total - count}ページは、検索・注釈・確認の対象になりません。 / Only the first ${count} of ${total} pages are open; the other ${total - count} are not searched, annotated or reviewed.`, ...report.warnings],
    needsReview: true,
  };
}

/** Converts one document or still image into self-contained SVG pages with the same limits as uploads. */
export async function convertDocumentBuffer(originalName: string, content: Buffer, maxUploadMb: number): Promise<BoundedPreviewReport> {
  const extension = extname(originalName).toLowerCase();
  if (!convertibleExtensions.has(extension)) {
    throw Object.assign(new Error('PDF / DOCX / PPTX / XLSX / PNG / JPEG / WebP / TIFF に対応しています。'), { status: 415 });
  }
  if (rasterImageExtensions.has(extension)) return previewRasterImage(originalName, content);

  const directory = await mkdtemp(join(tmpdir(), 'annotation-studio-'));
  const inputPath = join(directory, `upload${extension}`);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(inputPath, content);
    const limits = {
      maxInputBytes: maxUploadMb * 1024 * 1024,
      maxSvgBytes: 32 * 1024 * 1024,
      maxTotalSvgBytes: 128 * 1024 * 1024,
    };
    try {
      return await preview(inputPath, { ...limits, maxPages: maxOpenPages });
    } catch (error) {
      if (!isPageLimitError(error)) throw error;
      // Long documents open at their first pages rather than not at all.
      return firstPages(await preview(inputPath, { ...limits, maxPages: maxConvertedPages }), maxOpenPages);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
