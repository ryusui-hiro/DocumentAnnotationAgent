import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutChanged, layoutOf, relocatePages } from './libraryLayout';
import { sanitizeEntry, type LibraryEntry } from './desktopLibrary';
import type { ConvertedDocument } from './types';
import type { PaperPageResult } from './paperOcrTypes';
import { readPageElements } from './pageElements';

const doc = {fileType:'xlsx', pageCount:1, converter:{name:'document-svg',version:'2.5.0'}, pages:[{pageNumber:1,layoutHash:'new'}]} as ConvertedDocument;
const old: PaperPageResult = {
  pageNumber:2,sourcePageNumber:2,model:'m',provider:'p',generatedAt:'then',status:'complete',warnings:[],
  blocks:['123,802','unknown','repeated'].map(text=>({id:text,type:'text',bbox:{x:0,y:0,width:0.1,height:0.1},extractedText:text,latex:null,uncertain:false,uncertaintyReason:''})),
};
const entry: LibraryEntry = {id:'id',fileName:'stats.xlsx',updatedAt:1,sourceHash:'hash',pageCount:2,worksheets:'visible',instruction:'',labelRules:[],pages:[old]};
test('detects a change of layout even if the page count stays the same', () => {
  assert.ok(layoutChanged(entry,doc));
  const saved = {...entry,pageCount:1,layout:layoutOf(doc)};
  assert.ok(!layoutChanged(saved,doc));
  assert.ok(layoutChanged(saved,{...doc,pages:[{...doc.pages[0],layoutHash:'other'}]}));
  assert.ok(layoutChanged({...saved,layout:undefined},doc));
});
test('only unambiguous matches transfer to a new page, pending review; archived coordinates stay intact', () => {
  const lines = readPageElements('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><text x="100" y="110">123,802</text><text x="140" y="170">repeated</text><text x="170" y="210">repeated</text></svg>');
  const pages = relocatePages([old],new Map([[1,lines]]),'Check');
  assert.equal(pages.length,1);
  assert.equal(pages[0].pageNumber,1);
  assert.deepEqual(pages[0].blocks.map(block=>block.id),['123,802']);
  assert.equal(pages[0].blocks[0].uncertain,true);
  assert.ok(pages[0].blocks[0].bbox.x>0);
  const stored = sanitizeEntry({...entry,layout:layoutOf(doc),pageCount:1,pages,previousLayouts:[{updatedAt:1,pageCount:2,pages:[old]}]});
  assert.deepEqual(stored.previousLayouts?.[0].pages,[old]);
  assert.equal(old.blocks[0].bbox.x,0);
});

test('keeps legacy scans and unchanged renderings even across converter versions', () => {
  const saved = { ...entry, pageCount: 1 };
  assert.equal(layoutChanged(saved, { ...doc, fileType: 'pdf' }), false);
  assert.equal(layoutChanged(entry, { ...doc, fileType: 'pdf' }), true);
  const previous = layoutOf({ ...doc, converter: { name: 'document-svg', version: '2.4.0' } });
  assert.equal(layoutChanged({ ...saved, layout: previous }, doc), false);
  assert.equal(layoutChanged({ ...saved, layout: 'broken' }, doc), true);
});

test('keeps moved annotations independently editable after two pages become one', () => {
  const lines = readPageElements('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><text x="10" y="30">London</text><text x="20" y="100">Paris</text></svg>');
  const pages = ['London', 'Paris'].map((extractedText, i) => ({
    ...old, pageNumber: i + 1, blocks: [{ ...old.blocks[0], id: 'same', extractedText }],
  }));
  const result = relocatePages(pages, new Map([[1, lines]]), 'Check');
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].blocks.map(block => block.extractedText), ['London', 'Paris']);
  assert.equal(new Set(result[0].blocks.map(block => block.id)).size, 2);
});
