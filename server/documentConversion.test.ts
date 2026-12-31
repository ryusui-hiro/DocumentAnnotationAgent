import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument } from 'pdf-lib';
import { convertDocumentBuffer, isPageLimitError, maxOpenPages, previewTotalPageCount } from './documentConversion';

async function pdfWithPages(count: number) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont('Helvetica');
  for (let page = 1; page <= count; page += 1) pdf.addPage([200, 100]).drawText(`Page ${page}`, { x: 20, y: 40, size: 12, font });
  return Buffer.from(await pdf.save());
}

test('a document longer than the page limit opens at its first pages and says so', async () => {
  const report = await convertDocumentBuffer('long.pdf', await pdfWithPages(maxOpenPages + 5), 10);
  assert.equal(report.pageCount, maxOpenPages);
  assert.equal(report.totalPageCount, 125);
  assert.equal(previewTotalPageCount(report), 125);
  const legacy = { ...report }; delete legacy.totalPageCount;
  assert.equal(previewTotalPageCount(legacy), 125);
  assert.equal(report.pages.length, maxOpenPages);
  assert.equal(report.needsReview, true);
  assert.match(report.warnings[0]!, /全125ページのうち、先頭の120ページ.*first 120 of 125 pages/);
  assert.match(report.pages.at(-1)!.svg, /120/);
});

test('a document within the limit opens whole, and other refusals stay errors', async () => {
  const report = await convertDocumentBuffer('short.pdf', await pdfWithPages(2), 10);
  assert.equal(report.pageCount, 2);
  assert.equal(previewTotalPageCount(report), 2);
  assert.deepEqual(report.warnings, []);
  await assert.rejects(convertDocumentBuffer('broken.pdf', Buffer.from('not a pdf'), 10));
});

test('the page limit is known by the words of every format', () => {
  for (const message of ['PDF contains 184 pages; maximum is 120', 'PPTX contains 130 slides; maximum is 120', 'XLSX prints 121 sheets; maximum is 120', 'XLSX pagination exceeds 120 pages', 'DOCX pagination exceeds 120 pages']) {
    assert.equal(isPageLimitError(new Error(`safety limit exceeded: ${message}`)), true, message);
  }
  assert.equal(isPageLimitError(new Error('safety limit exceeded: input is 60 MiB')), false);
});
