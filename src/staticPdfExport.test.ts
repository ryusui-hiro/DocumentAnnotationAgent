import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, degrees } from 'pdf-lib';
import { loadEditablePdf } from './pdfAnnotation';
import { exportStaticPdf } from './staticPdfExport';
import type { ConvertedDocument, DocumentAnnotationRecord } from './types';

const boundingBox = { x: 0.1, y: 0.1, width: 0.8, height: 0.5 };
const fragments = [{ x: 0.1, y: 0.1, width: 0.3, height: 0.1 }, { x: 0.6, y: 0.5, width: 0.3, height: 0.1 }];
const annotation: DocumentAnnotationRecord = {
  id: 'finding', documentId: 'fixture', target: { kind: 'page', page: 1, boundingBox, fragments },
  status: 'approved', label: 'Pressure', evidence: '80 kPa and 110 kPa', explanation: '', reviewPriority: 'medium',
};

async function fixture(rotated = false) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([100, 100]);
  if (rotated) page.setRotation(degrees(90));
  page.drawText('keep', { x: 50, y: 65 });
  const document: ConvertedDocument = {
    documentId: 'fixture', fileName: 'fixture.pdf', fileType: 'pdf', pageCount: 1, elapsedMs: 0,
    pages: [{ pageNumber: 1, width: 100, height: 100, warnings: [], warningCount: 0 }], warnings: [], needsReview: false, demo: false,
  };
  return {
    document, sourceBuffer: await pdf.save(),
    ...(rotated ? { pdfTransforms: [[0, 1, 1, 0, 0, 0]] } : {}),
  };
}

async function readMarks(response: Response) {
  const pdf = await PDFDocument.load(await response.arrayBuffer());
  const page = pdf.getPages()[0];
  const streams = page.node.Contents() as PDFArray;
  const contents = Array.from({ length: streams.size() }, (_, i) =>
    new TextDecoder().decode(decodePDFRawStream(streams.lookup(i, PDFRawStream)).decode())).join('\n');
  const boxes = [...contents.matchAll(/1 0 0 1 ([\d.]+) ([\d.]+) cm\n1 0 0 1 0 0 cm\n1 0 0 1 0 0 cm\n0 0 m\n0 ([\d.]+) l\n([\d.]+) [\d.]+ l/g)]
    .map(([, x, y, height, width]) => [x, y, width, height].map((value) => Math.round(Number(value) * 100) / 100));
  const notes = page.node.Annots()!;
  assert.equal(notes.size(), 1);
  const note = notes.lookup(0, PDFDict);
  const rect = note.lookup(PDFName.of('Rect'), PDFArray).asArray().map((value) => Math.round(Number(value.toString()) * 100) / 100);
  return { boxes, rect, rotation: page.getRotation().angle };
}

test('browser PDF export preserves disjoint fragments and one editable note', async () => {
  const output = await readMarks(await exportStaticPdf(await fixture(), [annotation]));
  assert.deepEqual(output.boxes, [[10, 80, 30, 10], [60, 40, 30, 10]]);
  assert.deepEqual(output.rect, [10, 80, 40, 90]);

  const rotated = await readMarks(await exportStaticPdf(await fixture(true), [annotation]));
  assert.deepEqual(rotated.boxes, [[10, 10, 10, 30], [50, 60, 10, 30]]);
  assert.deepEqual(rotated.rect, [10, 10, 20, 40]);
  assert.equal(rotated.rotation, 90);
});

test('browser export falls back only for absent or empty fragments and rejects invalid geometry', async () => {
  const source = await fixture();
  for (const optional of [{}, { fragments: [] }]) {
    const output = await readMarks(await exportStaticPdf(source, [{ ...annotation, target: { kind: 'page', page: 1, boundingBox, ...optional } }]));
    assert.deepEqual(output.boxes, [[10, 40, 80, 50]]);
  }
  await assert.rejects(exportStaticPdf(source, [{
    ...annotation, target: { kind: 'page', page: 1, boundingBox, fragments: [{ ...fragments[0], width: NaN }] },
  }]), { message: /text fragment is invalid/ });
});

test('a PDF that restricts changes is not exported, and the message says what to do instead', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 100]);
  // Any /Encrypt entry marks the file as protected, whatever it allows.
  const bytes = Buffer.from(Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1')
    .replace(/trailer\s*<</, 'trailer\n<<\n/Encrypt << /Filter /Standard /V 1 /R 2 /P -44 >>'), 'latin1');
  await assert.rejects(loadEditablePdf(bytes), (error: Error & { status?: number }) => {
    assert.equal(error.status, 422);
    assert.match(error.message, /変更が制限.*JSON か CSV.*restricts changes/);
    return true;
  });
  // Broken files keep their own error.
  await assert.rejects(loadEditablePdf(Buffer.from('%PDF-1.7 nothing')), (error: Error & { status?: number }) => error.status === undefined);
});
