import assert from 'node:assert/strict';
import test from 'node:test';
import type { PreviewReport } from 'document-svg';
import { PagedDocumentAdapter } from './documentAdapter';
import { documentLayout, pageLayoutHash } from './layoutIdentity';
import { staticLayoutHash } from '../src/staticDocuments';

const report = {
  converter: 'document-svg', version: '2.3.0', sourceFormat: 'PDF', pageCount: 2,
  pages: [
    { number: 1, widthPoints: 612, heightPoints: 792, warningCount: 0, warnings: [], svg: '<svg><text x="40" y="80">Termination fee</text></svg>' },
    { number: 2, widthPoints: 612, heightPoints: 792, warningCount: 0, warnings: [], svg: '<svg><text x="40" y="81">Termination fee</text></svg>' },
  ],
} as unknown as PreviewReport;

test('layout hashes tell apart pages that differ only in where text is drawn', () => {
  const [first, second] = documentLayout(report).pages;
  assert.match(first!.layoutHash, /^[0-9a-f]{32}$/);
  assert.notEqual(first!.layoutHash, second!.layoutHash);
  assert.equal(pageLayoutHash(report.pages[0]!.svg), first!.layoutHash);
  assert.deepEqual(documentLayout(report).converter, { name: 'document-svg', version: '2.3.0' });
});

test('the browser importer hashes pages the same way as the server', async () => {
  for (const page of report.pages) assert.equal(await staticLayoutHash(page.svg), pageLayoutHash(page.svg));
});

test('annotation JSON exports record the converter and each page layout', async () => {
  const adapter = new PagedDocumentAdapter('contract.pdf', report, 'doc-1');
  const exported = JSON.parse((await adapter.export({ format: 'annotations-json' })).buffer.toString('utf8'));
  assert.deepEqual(exported.document.converter, { name: 'document-svg', version: '2.3.0' });
  assert.deepEqual(exported.document.pages.map((page: { pageNumber: number }) => page.pageNumber), [1, 2]);
  assert.equal(exported.document.pages[0].layoutHash, pageLayoutHash(report.pages[0]!.svg));
});
