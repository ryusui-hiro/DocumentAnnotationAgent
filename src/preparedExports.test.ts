import assert from 'node:assert/strict';
import test from 'node:test';
import { mergePreparedDocumentExports, preparedExportsForSource, readCurrentPreparedExports, restorePreparedDocumentExports } from './preparedExports';
import { writeWorkspaceState } from './workspaceState';

const valid = {
  id: '1780000000000_123e4567-e89b-12d3-a456-426614174000',
  documentId: 'session-1', sourceDocumentName: 'contracts/sample.pdf', fileName: 'sample-annotations.csv',
  format: 'annotations-csv' as const, annotationsExported: 3, skippedCount: 0, expiresAt: Date.now() + 60_000,
};

test('restores only well-formed unexpired export descriptors for the requested document', () => {
  const restored = restorePreparedDocumentExports([valid, { ...valid, id: 'bad-id' }, { ...valid, sourceDocumentName: 'other.pdf' }, { ...valid, expiresAt: Date.now() - 1 }], 'contracts/sample.pdf');
  assert.equal(restored.length, 1);
  assert.equal(restored[0]?.id, valid.id);
  assert.deepEqual(restorePreparedDocumentExports('{invalid-json'), []);
});

test('merges export descriptors by token and discards expired entries', () => {
  const current = [{ ...valid, expiresAt: Date.now() + 30_000 }];
  const replacement = { ...valid, fileName: 'sample-annotated.pdf' };
  const added = { ...valid, id: '1780000000001_123e4567-e89b-12d3-a456-426614174001' };
  const merged = mergePreparedDocumentExports(current, [replacement, added, { ...valid, id: 'expired', expiresAt: Date.now() - 1 }]);
  assert.equal(merged.length, 2);
  assert.equal(merged.find((artifact) => artifact.id === valid.id)?.fileName, 'sample-annotated.pdf');
});

test('same-name replacements cannot list, save, or choose an earlier source artifact', () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
  const fileName = valid.sourceDocumentName;
  const sourceA = 'a'.repeat(64);
  const sourceB = 'b'.repeat(64);
  const old = { ...valid, sourceHash: sourceA };
  const next = { ...valid, sourceHash: sourceB, documentId: 'session-b', id: '1780000000001_123e4567-e89b-12d3-a456-426614174001' };
  writeWorkspaceState(storage, fileName, sourceA, { sourceHash: sourceA, preparedExports: [old] });
  assert.deepEqual(readCurrentPreparedExports(storage, [old], fileName, sourceB), []);
  assert.deepEqual(preparedExportsForSource([old], fileName, sourceB), []);
  assert.deepEqual(readCurrentPreparedExports(storage, [old], fileName), []);
  // Even if an older app saved mixed descriptors into B, don't reveal A.
  writeWorkspaceState(storage, fileName, sourceB, { sourceHash: sourceB, preparedExports: [old, valid, next] });
  assert.deepEqual(readCurrentPreparedExports(storage, [old, next], fileName, sourceB), [next]);
  // The original source reopens as a different live session with the same hash.
  assert.deepEqual(readCurrentPreparedExports(storage, [], fileName, sourceA), [old]);
  assert.deepEqual(readCurrentPreparedExports(storage, [old], 'other/report.pdf', sourceA), []);
});
