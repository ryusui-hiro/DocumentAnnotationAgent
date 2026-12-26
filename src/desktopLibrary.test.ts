// src/desktopLibrary.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { persistedStatus, sanitizeEntry, sanitizePage, saveEntry, type LibraryEntry } from './desktopLibrary';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

const block: PaperBlock = {
  id: 'b1', type: 'text', bbox: { x: 1, y: 2, width: 3, height: 4 },
  extractedText: 'Hello', latex: null, uncertain: false, uncertaintyReason: '',
  source: 'ai', provisional: true,
  run: { provider: 'p', model: 'm', generatedAt: '2025-01-01T00:00:00Z', route: 'text' },
};
const page: PaperPageResult = {
  pageNumber: 1, sourcePageNumber: 7, blocks: [block], warnings: ['Low contrast'],
  model: 'm', provider: 'p', generatedAt: '2025-01-01T00:00:00Z', route: 'text', status: 'running',
};
const entry: LibraryEntry = {
  id: '3f2b8c1e-5d47-4a90-9b1c-0e6f7a8d9c21', fileName: 'paper.pdf', updatedAt: 1, sourceHash: 'a'.repeat(64),
  pageCount: 1, worksheets: 'visible', instruction: 'Find dates',
  labelRules: [{ name: 'Date', description: 'Any date' }], pages: [page],
};

describe('persistedStatus', () => {
  it('turns an interrupted run into an incomplete one', () => {
    assert.deepEqual(persistedStatus('running'), 'incomplete');
  });

  for (const status of ['unprocessed', 'manual', 'complete', 'incomplete', undefined] as const) it(`keeps ${status}`, () => {
    assert.deepEqual(persistedStatus(status), status);
  });
});

describe('sanitizePage', () => {
  it('keeps provisional findings for review and leaves the input unchanged', () => {
    const before = structuredClone(page);
    assert.deepEqual(sanitizePage(page), { ...page, status: 'incomplete' });
    assert.deepEqual(page, before);
  });

  it('does not add a status to results that have none', () => {
    const { status: _status, ...legacy } = page;
    assert.ok(!Object.hasOwn(sanitizePage(legacy), 'status'));
  });

  it('drops error text', () => {
    assert.ok(!Object.hasOwn(sanitizePage({ ...page, error: 'Invalid key: SECRET' }), 'error'));
  });
});

describe('sanitizeEntry', () => {
  it('keeps every library field', () => {
    assert.deepEqual(sanitizeEntry(entry), { ...entry, pages: [{ ...page, status: 'incomplete' }] });
  });

  it('drops unknown properties at every level', () => {
    const extra = { apiKey: 'SECRET', sessionId: 'SECRET', provenance: { raw: 'SECRET' } };
    const dirty = {
      ...entry, ...extra,
      labelRules: [{ ...entry.labelRules[0], ...extra }],
      pages: [{
        ...page, ...extra,
        blocks: [{ ...block, ...extra, bbox: { ...block.bbox, ...extra }, run: { ...block.run, ...extra } }],
      }],
    } as unknown as LibraryEntry;
    const clean = sanitizeEntry(dirty);
    assert.ok(!JSON.stringify(clean).includes('SECRET'));
    assert.deepEqual(clean, sanitizeEntry(entry));
  });
});

describe('saveEntry', () => {
  it('rejects an ID that is not a UUID before opening the database', async () => {
    await assert.rejects(saveEntry({ ...entry, id: 'paper.pdf' }), /UUID/);
  });
});
