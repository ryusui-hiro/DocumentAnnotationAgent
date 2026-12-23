import assert from 'node:assert/strict';
import test from 'node:test';
import { readPageElements } from './pageElements';
import { cropView, searchRegions } from './regionSearch';

const pages = new Map([
  [2, readPageElements('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 612 792"><text id="p2-a" x="60" y="100" font-size="12">Either party may end this</text><text id="p2-b" x="60" y="116" font-size="12">agreement on ３０ days notice.</text></svg>')],
  [1, readPageElements('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 612 792"><g data-source-id="Data!B2"><text id="cell-2" x="60" y="60">82</text></g><g data-source-id="Data!B20"><text id="cell-20" x="60" y="90">B2 spare</text></g></svg>')],
]);

test('finds printed text across lines and widths, in page order', () => {
  const [match] = searchRegions(pages, 'this agreement on 30 DAYS');
  assert.equal(match!.pageNumber, 2); assert.equal(match!.element, 'p2-a'); assert.match(match!.snippet, /this agreement on 30 days/u);
  assert.ok(match!.bbox.y < 100 / 792 && match!.bbox.y + match!.bbox.height > 105 / 792);
  assert.deepEqual(searchRegions(pages, '  '), []); assert.deepEqual(searchRegions(pages, 'absent'), []);
});

test('an element id matches whole, so B2 is not B20', () => {
  assert.deepEqual(searchRegions(pages, 'b2').map((item) => [item.field, item.element, item.snippet]), [['element', 'Data!B2', '82'], ['text', 'Data!B20', 'B2 spare']]);
  assert.deepEqual(searchRegions(pages, 'cell-20').map((item) => item.element), ['Data!B20']);
});

test('the crop keeps the place in the frame, also at the edge of the page', () => {
  for (const bbox of [{ x: 0, y: 0, width: 0.1, height: 0.02 }, { x: 0.9, y: 0.97, width: 0.1, height: 0.03 }, { x: 0.1, y: 0.4, width: 0.8, height: 0.3 }]) {
    const view = cropView(bbox, { width: 612, height: 792 }, { width: 120, height: 60 });
    const left = bbox.x * view.width + view.x; const top = bbox.y * view.height + view.y;
    assert.ok(left >= -0.01 && top >= -0.01 && left + bbox.width * view.width <= 120.01 && top + bbox.height * view.height <= 60.01);
  }
});
