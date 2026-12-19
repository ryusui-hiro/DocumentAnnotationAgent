import { createHash } from 'node:crypto';
import type { PreviewReport } from 'document-svg';

/**
 * Identifies the exact rendering an annotation was placed on. The source hash says which file;
 * this says which converter output, because a new converter can move text on the same file.
 */
export function pageLayoutHash(svg: string) {
  return createHash('sha256').update(svg).digest('hex').slice(0, 32);
}

export function documentLayout(report: PreviewReport) {
  return {
    converter: { name: report.converter, version: report.version },
    pages: report.pages.map((page) => ({ pageNumber: page.number, layoutHash: pageLayoutHash(page.svg) })),
  };
}
