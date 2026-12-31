import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LibraryEntry } from './desktopLibrary';
import { draftKeyOf, updatedEntry } from './useDesktopLibrary';

const a = { instruction: 'A prompt', labelRules: [{ name: 'Date', description: 'Any date' }] };
const b = { instruction: 'B unfinished', labelRules: [{ name: '', description: 'no name yet' }, { name: 'Total', description: '' }] };
const entryB: LibraryEntry = {
  ...b, id: '3f2b8c1e-5d47-4a90-9b1c-0e6f7a8d9c21', fileName: 'b.pdf', updatedAt: 1,
  sourceHash: '', pageCount: 1, worksheets: 'visible', pages: [],
};
const on = (activeId: string | null, draft: typeof a) =>
  ({ activeId, key: draftKeyOf(draft) });

describe('updatedEntry', () => {
  it('saves pages without taking the prompt on screen', () => {
    const pages: LibraryEntry['pages'] = [];
    for (const previous of [on('a', a), on('b', a)]) {
      const next = updatedEntry(entryB, 'b', pages, previous, on('b', a), 2);
      assert.deepEqual(next, { ...entryB, updatedAt: 2 });
      assert.equal(next?.pages, pages);
    }
  });

  it('ignores a switch and the restore that follows it', () => {
    assert.equal(updatedEntry(entryB, 'b', entryB.pages, on('a', a), on('b', a), 2), null);
    assert.equal(updatedEntry(entryB, 'b', entryB.pages, on('b', a), on('b', b), 2), null);
  });

  it('saves an edit only to its owner', () => {
    const edited = { ...b, instruction: 'B edited' };
    assert.deepEqual(updatedEntry(entryB, 'b', entryB.pages, on('b', b), on('b', edited), 2), { ...entryB, ...edited, updatedAt: 2 });
    assert.equal(updatedEntry(entryB, 'b', entryB.pages, on('video-1', b), on('video-1', edited), 2), null);
  });

  it('keeps incomplete labels in order without generated IDs', () => {
    const labelRules = [...b.labelRules].reverse().map((rule, index) => ({ ...rule, id: `ui-${index}` }));
    const next = updatedEntry(entryB, 'b', entryB.pages, on('b', b), on('b', { ...b, labelRules }), 2);
    assert.deepEqual(next?.labelRules, [...b.labelRules].reverse());
  });
});
