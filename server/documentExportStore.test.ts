import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocumentExportStore } from './documentExportStore';
import { createPrivateRecordStore } from './privateRecordStore';

test('stores download-ready exports encrypted and returns only bounded metadata to the Agent', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'annotation-studio-export-'));
  try {
    const store = createDocumentExportStore(createPrivateRecordStore(directory));
    const buffer = Buffer.from('Private export payload.');
    const descriptor = await store.put('doc-123', 'contracts/source.pdf', {
      format: 'annotations-json', fileName: 'source-annotations.json', contentType: 'application/json', buffer,
      annotationsExported: 3, skipped: [{ annotationId: 'private-id', label: 'PRIVATE', reason: 'not exported' }],
    });
    assert.equal(descriptor.fileName, 'source-annotations.json');
    assert.equal(descriptor.annotationsExported, 3);
    assert.equal(descriptor.skippedCount, 1);
    assert.equal('buffer' in descriptor, false);
    assert.equal('contentType' in descriptor, false);
    const storedText = await readFile(join(directory, 'document-exports', `${descriptor.id}.json`), 'utf8');
    assert.equal(storedText.includes(buffer.toString()), false, 'export bytes are encrypted at rest');
    assert.deepEqual((await store.get(descriptor.id))?.buffer, buffer);
    assert.equal(await store.get('not-an-export-id'), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('downloading at the export limit does not evict an unexpired export', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'annotation-studio-export-limit-'));
  try {
    const store = createDocumentExportStore(createPrivateRecordStore(directory));
    const baseTime = Date.now();
    let nextTime = baseTime;
    t.mock.method(Date, 'now', () => nextTime);
    const buffer = Buffer.from('Confirmed annotations.');
    const result = {
      format: 'annotations-json' as const, fileName: 'notes.json', contentType: 'application/json',
      buffer, annotationsExported: 1, skipped: [],
    };
    const oldest = await store.put('doc-1', 'source.pdf', result);
    for (let ordinal = 1; ordinal < 32; ordinal++) {
      nextTime = baseTime + ordinal;
      await store.put('doc-1', 'source.pdf', result);
    }

    // The download handler prunes before looking up the selected export.
    await store.prune();
    assert.deepEqual((await store.get(oldest.id))?.buffer, buffer);

    // A new write still evicts the oldest entry to reserve its slot.
    nextTime++;
    const newest = await store.put('doc-1', 'source.pdf', result);
    assert.equal(await store.get(oldest.id), null);
    assert.deepEqual((await store.get(newest.id))?.buffer, buffer);

    // Read-time maintenance still removes expired entries.
    nextTime = newest.expiresAt;
    await store.prune();
    assert.equal(await store.get(newest.id), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
