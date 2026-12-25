import { rgb } from 'pdf-lib';
import { appendPdfTextComment, loadEditablePdf } from './pdfAnnotation';
import type { ConvertedDocument, DocumentAnnotationRecord, NormalizedTextBox } from './types';

type StaticPdfSource = {
  document: ConvertedDocument;
  sourceBuffer: Uint8Array;
  pdfTransforms?: number[][];
};

const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });

function isValidBox(box: NormalizedTextBox): boolean {
  return Boolean(box) && [box.x, box.y, box.width, box.height].every(Number.isFinite)
    && box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0
    && box.x + box.width <= 1.000001 && box.y + box.height <= 1.000001;
}

/** Export browser-only review marks without flattening or replacing the source PDF. */
export async function exportStaticPdf(source: StaticPdfSource, records: DocumentAnnotationRecord[]): Promise<Response> {
  if (source.document.fileType !== 'pdf') throw failure('Native Office export requires a document API server. Use Annotated PDF, PNG or structured exports in browser mode.', 501);
  if (!Array.isArray(records) || records.length > 500) throw failure('The annotation list is invalid or too large.');
  const pdf = await loadEditablePdf(source.sourceBuffer);
  for (const record of records) {
    if (record.documentId !== source.document.documentId || record.sourceHash && record.sourceHash !== source.document.sourceHash) throw failure('An annotation belongs to a different source document.', 409);
    if (['needs_review', 'rejected'].includes(record.status)) continue;
    if (record.target.kind !== 'page') throw failure('PDF export requires page annotations.');
    const { page: pageNumber, boundingBox, fragments } = record.target;
    const page = pdf.getPages()[pageNumber - 1];
    const meta = source.document.pages[pageNumber - 1];
    if (!page || !meta) throw failure('An annotation is outside this document.');
    if (!isValidBox(boundingBox)) throw failure('An annotation rectangle is invalid.');
    if (fragments !== undefined && (!Array.isArray(fragments) || fragments.length > 32 || fragments.some((fragment) => !isValidBox(fragment)))) {
      throw failure('An annotation text fragment is invalid or the list is too large.');
    }
    const boxes = fragments?.length ? fragments : [boundingBox];
    const [a, b, c, d, e, f] = source.pdfTransforms?.[pageNumber - 1] ?? [1, 0, 0, -1, 0, meta.height];
    const determinant = a * d - b * c;
    if (!Number.isFinite(determinant) || determinant === 0) throw failure('PDF page transform is invalid.');
    const point = (x: number, y: number) => {
      const u = x * meta.width - e;
      const v = y * meta.height - f;
      return { x: (d * u - c * v) / determinant, y: (-b * u + a * v) / determinant };
    };
    const rectangle = ({ x, y, width, height }: NormalizedTextBox) => {
      const corners = [point(x, y), point(x + width, y), point(x, y + height), point(x + width, y + height)];
      const left = Math.min(...corners.map((p) => p.x));
      const bottom = Math.min(...corners.map((p) => p.y));
      return {
        x: left, y: bottom,
        width: Math.max(...corners.map((p) => p.x)) - left,
        height: Math.max(...corners.map((p) => p.y)) - bottom,
      };
    };
    const color = /^#[a-f0-9]{6}$/i.test(record.color ?? '') ? record.color! : '#368379';
    const [red, green, blue] = [1, 3, 5].map((i) => Number.parseInt(color.slice(i, i + 2), 16) / 255);
    const rects = boxes.map(rectangle);
    for (const rect of rects) page.drawRectangle({ ...rect, borderColor: rgb(red, green, blue), borderWidth: 1.4 });
    appendPdfTextComment(page, { id: record.id, label: record.label, note: record.note, explanation: record.explanation, evidence: record.evidence, status: record.status, rect: rects[0], color: { red, green, blue } });
  }
  return new Response(Uint8Array.from(await pdf.save()).buffer, { headers: { 'Content-Type': 'application/pdf', 'X-Document-Export-Skipped': '0' } });
}
