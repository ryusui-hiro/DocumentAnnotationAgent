/** Measures grounding, search, partial edits and the dataset split on the synthetic documents in public/demos. No model is called. */
import { readFile } from 'node:fs/promises';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { convertDocumentBuffer } from '../server/documentConversion';
import { applyPatch, diffSvg, type PatchOp } from '../src/assets/partialEdit';
import { drawn, elementsIn, paintedElements, readSvg, type Dom } from '../src/assets/svgAsset';
import { splitDocuments, splits } from '../src/datasetExport';
import { flagUngrounded, readPageElements } from '../src/pageElements';
import type { PaperBlock } from '../src/paperOcrTypes';
import { searchRegions } from '../src/regionSearch';

const dom = { parser: new DOMParser({ onError: () => undefined }), serializer: new XMLSerializer() } as unknown as Dom;
const plain = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const rows: Array<[string, string, string]> = []; const share = (part: number, whole: number) => `${part} / ${whole}`;
const reasons = { elsewhere: 'e', ambiguous: 'a', not_printed: 'n' };

for (const name of ['product-hunt-termination-contract.pdf', 'customer-feedback-demo.xlsx']) {
  const report = await convertDocumentBuffer(name, await readFile(`public/demos/${name}`), 30);
  const pages = new Map(report.pages.map((page, index) => [index + 1, readPageElements(page.svg)] as const));
  const totals = { right: 0, rightFlagged: 0, moved: 0, movedFlagged: 0, invented: 0, inventedFlagged: 0, found: 0, searched: 0 }; let slowest = 0;
  for (const [pageNumber, page] of pages) {
    const elements = page.filter((element) => plain(element.text).length >= 4);
    const flagged = (text: string, at: typeof elements[number]) => flagUngrounded([{ id: 'x', type: 'region', bbox: at.boundingBox, extractedText: text, latex: null, uncertain: false, uncertaintyReason: '', source: 'ai' } satisfies PaperBlock], page, reasons)[0]!.uncertain;
    elements.forEach((element, index) => {
      totals.right += 1; totals.rightFlagged += Number(flagged(element.text, element));
      // The same words on another line: the farthest one, so the boxes don't touch.
      const other = [...elements].sort((a, b) => Math.abs(b.boundingBox.y - element.boundingBox.y) - Math.abs(a.boundingBox.y - element.boundingBox.y))[0]!;
      if (!plain(other.text).includes(plain(element.text)) && Math.abs(other.boundingBox.y - element.boundingBox.y) > 0.05) { totals.moved += 1; totals.movedFlagged += Number(flagged(element.text, other)); }
      totals.invented += 1; totals.inventedFlagged += Number(flagged(`Invented finding ${index} qz`, element));
      const started = performance.now(); const matches = searchRegions(pages, element.text.trim().slice(0, 40)); slowest = Math.max(slowest, performance.now() - started);
      totals.searched += 1; const y = element.boundingBox.y + element.boundingBox.height / 2; totals.found += Number(matches.some((match) => match.pageNumber === pageNumber && y >= match.bbox.y - 0.01 && y <= match.bbox.y + match.bbox.height + 0.01));
    });
  }
  rows.push([name, 'Correct quote, correct box: sent to review', share(totals.rightFlagged, totals.right)], [name, 'Correct quote, box on another line: sent to review', share(totals.movedFlagged, totals.moved)], [name, 'Invented quote: sent to review', share(totals.inventedFlagged, totals.invented)], [name, 'Search finds the line on its page', share(totals.found, totals.searched)], [name, 'Slowest search', `${slowest.toFixed(1)} ms`]);

  let [outside, outsideFlagged, inside, insideFlagged, refusedOps, refusedAll] = [0, 0, 0, 0, 0, 0];
  for (const page of report.pages) {
    const source = dom.serializer.serializeToString(readSvg(page.svg, dom).root); const ids = [...drawn(readSvg(source, dom).root)].filter((element) => paintedElements.has(element.localName)).map((element) => element.getAttribute('id')!).filter(Boolean);
    for (let index = 0; index + 1 < ids.length && index < 24; index += 1) {
      const scope = new Set([ids[index]!]); const change = (id: string) => { const { root } = readSvg(source, dom); [...elementsIn(root)].find((element) => element.getAttribute('id') === id)!.setAttribute('opacity', '0.5'); return dom.serializer.serializeToString(root); };
      outside += 1; outsideFlagged += Number(diffSvg(source, change(ids[index + 1]!), scope, dom).some((item) => !item.inside));
      inside += 1; insideFlagged += Number(diffSvg(source, change(ids[index]!), scope, dom).some((item) => !item.inside));
      const op: PatchOp = { id: ids[index + 1]!, op: 'remove' }; const result = applyPatch(source, 'r', { expectedRevision: 'r', ops: [op] }, scope, dom); refusedOps += 1; refusedAll += Number(result.refused.length === 1 && diffSvg(source, result.svg, scope, dom).length === 0);
    }
  }
  rows.push([name, 'One element outside the choice changed: flagged', share(outsideFlagged, outside)], [name, 'Only the chosen element changed: flagged', share(insideFlagged, inside)], [name, 'Patch for an element that was not chosen: refused, drawing unchanged', share(refusedAll, refusedOps)]);
}
let leaked = 0; let trials = 0;
for (let count = 1; count <= 200; count += 1) { const keys = Array.from({ length: count }, (_, index) => `document-${count}-${index}`); const result = splitDocuments(keys, { train: 80, validation: 10, test: 10 }); trials += count; leaked += splits.reduce((sum, split) => sum + result[split].length, 0) - new Set(splits.flatMap((split) => result[split])).size; }
rows.push(['1 to 200 generated documents', 'Document in two splits', share(leaked, trials)]);
console.log('| Document | Measured | Result |\n| --- | --- | --- |'); for (const row of rows) console.log(`| ${row.join(' | ')} |`);
