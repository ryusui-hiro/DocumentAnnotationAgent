import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { preview, type PreviewReport } from 'document-svg';
import { previewRasterImage, rasterImageExtensions } from './imagePreview';

export const documentExtensions = new Set(['.pdf', '.docx', '.pptx', '.xlsx']);
export const convertibleExtensions = new Set([...documentExtensions, ...rasterImageExtensions]);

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
    return await preview(inputPath, {
      maxInputBytes: maxUploadMb * 1024 * 1024,
      maxPages: 120,
      maxSvgBytes: 32 * 1024 * 1024,
      maxTotalSvgBytes: 128 * 1024 * 1024,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
