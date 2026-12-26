import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { preview, type PreviewReport } from 'document-svg';
import { centerAcrossPreview, fitCenteredHeadings } from './centerAcross';
import { previewRasterImage, rasterImageExtensions } from './imagePreview';

export const documentExtensions = new Set(['.pdf', '.docx', '.pptx', '.xlsx']);
export const convertibleExtensions = new Set([...documentExtensions, ...rasterImageExtensions]);

/** Pages kept in one session. */
export const maxOpenPages = 120;
/** Pages converted to find the first ones of a longer document. */
const maxConvertedPages = 1000;

/** The converter's refusal of a document with too many pages, slides or sheets, in the words of each format. */
export function isPageLimitError(error: unknown) {
  return error instanceof Error && /^safety limit exceeded: \w+ (?:contains \d+ (?:pages|slides)|prints \d+ sheets|pagination exceeds \d+ pages)/i.test(error.message);
}

/** The report of a document's first pages, with a warning that says how many are missing. */
export function firstPages(report: PreviewReport, count: number): PreviewReport {
  if (report.pages.length <= count) return report;
  const total = report.pageCount;
  return {
    ...report,
    pageCount: count,
    pages: report.pages.slice(0, count),
    warnings: [`全${total}ページのうち、先頭の${count}ページだけを開きました。残りの${total - count}ページは、検索・注釈・確認の対象になりません。 / Only the first ${count} of ${total} pages are open; the other ${total - count} are not searched, annotated or reviewed.`, ...report.warnings],
    needsReview: true,
  };
}

/** Converts one document or still image into self-contained SVG pages with the same limits as uploads. */
export async function convertDocumentBuffer(originalName: string, content: Buffer, maxUploadMb: number): Promise<PreviewReport> {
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
    let original: PreviewReport;
    try {
      original = await preview(inputPath, { ...limits, maxPages: maxOpenPages });
    } catch (error) {
      if (!isPageLimitError(error)) throw error;
      // Long documents open at their first pages rather than not at all.
      original = firstPages(await preview(inputPath, { ...limits, maxPages: maxConvertedPages }), maxOpenPages);
    }
    if (extension !== '.xlsx') return original;
    const adjusted = await centerAcrossPreview(content);
    if (adjusted === content || adjusted.length > limits.maxInputBytes) return original;
    try {
      await writeFile(inputPath, adjusted);
      const result = await preview(inputPath, { ...limits, maxPages: maxConvertedPages });
      for (const page of result.pages) page.svg = fitCenteredHeadings(page.svg);
      return firstPages(result, maxOpenPages);
    } catch { return original; }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
