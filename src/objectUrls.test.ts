import assert from 'node:assert/strict';
import test from 'node:test';
import { createObjectUrlOwner } from './objectUrls';

test('an owner passes the blob by reference and revokes each URL once', (t) => {
  const blobs: unknown[] = [];
  const revoked: string[] = [];
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => `blob:null/${blobs.push(blob)}`);
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  const owner = createObjectUrlOwner();
  const file = new Blob(['video']);
  const urls = [owner.open(file), owner.open(file)];
  assert.equal(blobs[0], file);
  assert.deepEqual(revoked, []);
  owner.releaseAll();
  owner.releaseAll();
  assert.deepEqual(revoked, urls);
});
