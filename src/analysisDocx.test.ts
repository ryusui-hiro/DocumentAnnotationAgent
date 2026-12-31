import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { analysisDocx,experimentDocx } from './analysisDocx';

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

const read = async (blob: Blob) => {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return new DOMParser().parseFromString(await zip.file('word/document.xml')!.async('string'), 'application/xml');
};
const reportFor = (citations: number[]) =>
  ({title: '実験レポート', model: 'fixture', sections: [{heading: '結果', text: '比較', citations}]});

test('experiment reports contain only cited items, literal text and no invented location', async () => {
  const doc = await read(await experimentDocx(reportFor([2, 2]), [
    {id: 1, field: '未引用', value: '999', source: 'other.csv'},
    {id: 2, field: '温度 <A&B>', value: '\u000025℃ </w:t>\uD800𠮷野', source: 'run "1".csv'},
  ]));
  const text = doc.documentElement?.textContent ?? '';
  assert.equal(doc.getElementsByTagName('w:tbl').length, 1);
  for (const expected of ['[2] 温度 <A&B>', '25℃ </w:t>𠮷野', 'run "1".csv', 'AI の解釈は仮説です。'])
    assert.ok(text.includes(expected), expected);
  assert.doesNotMatch(text, /未引用|999|other\.csv|ページ|座標|ソースハッシュ/);
});

test('oversized notes can cross pages without losing text', async () => {
  for (const value of ['長い測定メモ。'.repeat(900), '短い行\n'.repeat(80)]) {
    const doc = await read(await experimentDocx(reportFor([1]), [{id: 1, field: '観察', value, source: 'run.csv'}]));
    const rows = Array.from(doc.getElementsByTagName('w:tr'));
    assert.deepEqual(rows.map(r => r.getElementsByTagName('w:cantSplit').length), [1, 0, 1]);
    assert.deepEqual(rows.map(r => r.getElementsByTagName('w:keepNext').length), [2, 0, 0]);
    assert.ok(rows[1].textContent?.endsWith(value.replace(/\n/g, '')));
  }
});

test('Word keeps the analysis date, coverage and review status', async () => {
  const at = '2020-01-02T12:00:00Z';
  const experiment = await read(await experimentDocx(reportFor([1]),
    [{id: 1, field: '温度', value: '25', source: 'run.csv'}], {at, sent: 1, total: 4}));
  const text = experiment.documentElement?.textContent ?? '';
  assert.match(text, /分析日 2020年1月[23]日/);
  assert.match(text, /4件中1件/);

  const source = {id: 1, fileName: 'a.pdf', sourceHash: 'h', sourcePageNumber: 12, field: '人口', value: '10',
    x: 0, y: 0, width: 1, height: 1};
  const unreviewed = await read(await analysisDocx(reportFor([1]), [{...source, auto: true}], at));
  assert.match(unreviewed.documentElement?.textContent ?? '', /人の確認なし/);
  const reviewed = await read(await analysisDocx(reportFor([1]), [{...source, auto: false}], at));
  assert.doesNotMatch(reviewed.documentElement?.textContent ?? '', /人の確認なし/);
});
