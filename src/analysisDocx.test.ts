import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { analysisDocx } from './analysisDocx';

test('the report keeps evidence rows together without joining separate citations', async () => {
  const title = '全国と東京都の総人口比較（2024年10月1日現在）';
  const report = {title, model: 'fixture', sections: [{heading: '出典の確認', text: '比較', citations: [1, 2]}]};
  const sources = [1, 2].map(id => ({id, fileName: 'table.xlsx', sourceHash: 'abc', sourcePageNumber: id,
    field: '人口', value: '123,802', note: id === 1 ? '単位は千人' : undefined, x: 0.1, y: 0.2, width: 0.2, height: 0.1}));
  const zip = await JSZip.loadAsync(await (await analysisDocx(report, sources)).arrayBuffer());
  const doc = new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'), 'application/xml');
  assert.equal(doc.getElementsByTagName('w:t').item(0)?.textContent, title);
  const tables = Array.from(doc.getElementsByTagName('w:tbl'));
  assert.equal(tables.length, 2);
  for (const table of tables) {
    const rows = Array.from(table.getElementsByTagName('w:tr'));
    assert.ok(rows.length >= 6);
    assert.match(table.textContent ?? '', /123,802/);
    rows.forEach((row, i) => {
      assert.equal(row.getElementsByTagName('w:cantSplit').length, 1);
      assert.equal(row.getElementsByTagName('w:keepNext').length, i === rows.length - 1 ? 0 : 2);
    });
  }
});
