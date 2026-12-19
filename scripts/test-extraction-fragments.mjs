// Run with: node scripts/test-extraction-fragments.mjs (Playwright Chromium).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'vite';

const server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false } });
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const sourceHash = 'b'.repeat(64);
  const doc = { documentId: 'fixture', fileName: 'selection.pdf', fileType: 'pdf', sourceHash,
    pageCount: 1, pages: [{ pageNumber: 1, width: 100, height: 100 }] };
  const annotation = { id: 'mark', pageNumber: 1, label: 'Two lines', note: 'Only the selected lines', color: '#247c7c',
    source: 'manual', x: .1, y: .1, width: .8, height: .5,
    fragments: [{ x: .1, y: .1, width: .3, height: .1 }, { x: .6, y: .5, width: .3, height: .1 }] };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100">'
    + '<rect width="100" height="100" fill="white"/><rect x="10" y="10" width="30" height="10" fill="red"/>'
    + '<rect x="60" y="50" width="30" height="10" fill="blue"/><rect x="48" y="33" width="4" height="4" fill="lime"/></svg>';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo') return route.fulfill({ json: doc });
    if (url.pathname === '/api/health') return route.fulfill({ json: {} });
    if (url.pathname === '/api/documents/fixture/pages/1.svg') return route.fulfill({ contentType: 'image/svg+xml', body: svg });
    if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
    return route.abort();
  });
  await page.addInitScript(({ doc, annotation }) => {
    localStorage.setItem('annotation-studio:annotations:' + doc.fileName,
      JSON.stringify({ version: 2, sourceHash: doc.sourceHash, annotations: [annotation] }));
  }, { doc, annotation });
  await page.goto(origin + '/?view=advanced');
  await page.locator('.annotation-box').first().click({ timeout: 20000 });
  const download = async name => {
    await page.locator('.export-menu-toggle').click();
    const [result] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }),
      page.getByRole('menuitem', { name, exact: true }).click({timeout: 6000})]);
    return readFile(await result.path());
  };
  const pixels = async bytes => {
    const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height], [80, 50]);
    return data;
  };
  for (const context of [false, true]) {
    const png = await download(context ? 'PNG including surroundings' : 'Save selected region as PNG');
    const archive = await JSZip.loadAsync(await download(context ? 'ZIP including surroundings' : 'Extract all confirmed regions (ZIP)'));
    const manifest = JSON.parse(await archive.file('manifest.json').async('string'));
    assert.equal(manifest.document.sourceHash, sourceHash);
    const entry = manifest.annotations[0];
    assert.deepEqual(entry.fragments, annotation.fragments);
    const data = await pixels(png);
    assert.deepEqual(await pixels(await archive.file(entry.image).async('nodebuffer')), data);
    for (let y = 0; y < 50; y++) for (let x = 0; x < 80; x++) {
      const offset = (y * 80 + x) * 4;
      const expected = y < 10 && x < 30 ? [255, 0, 0, 255] : y >= 40 && x >= 50 ? [0, 0, 255, 255]
        : !context ? [0, 0, 0, 0] : x >= 38 && x < 42 && y >= 23 && y < 27 ? [0, 255, 0, 255] : [255, 255, 255, 255];
      assert.deepEqual([...data.subarray(offset, offset + 4)], expected, 'pixel ' + x + ',' + y);
    }
    assert.deepEqual(entry.crop, { mode: context ? 'context' : 'fragments', rasterWidth: 100, rasterHeight: 100,
      left: 10, top: 10, width: 80, height: 50 });
  }
  // A quarter-turn is already baked into the display raster. No second transform.
  const controls = await page.evaluate(async () => {
    const { cropAnnotationImage, loadExtractionImage } = await import('/src/extraction.ts');
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20">'
      + '<g transform="translate(40 0) rotate(90)"><rect width="10" height="30" fill="red" opacity="0.5"/></g></svg>';
    const image = await loadExtractionImage('data:image/svg+xml,' + encodeURIComponent(source));
    const region = { x: 0, y: 0, width: 1, height: 1 };
    const pieces = [{ x: .255, y: -.1, width: .5, height: .6 }, { x: .5, y: 0, width: .6, height: .5 }];
    const read = async box => {
      const bitmap = await createImageBitmap(await cropAnnotationImage(image, box));
      const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [bitmap.width, bitmap.height, ...[0, 12, bitmap.width - 1].map(x => ctx.getImageData(x, 0, 1, 1).data[3])];
    };
    return [await read(region), await read({ ...region, fragments: pieces })];
  });
  assert.deepEqual(controls[0], [40, 20, 255, 255, 255]);
  assert.deepEqual(controls[1], [30, 10, 128, 128, 128]);
  console.log('Passed: standalone and ZIP pixels, selection/context, coordinates and provenance', browser.version());
} finally {
  await browser?.close();
  await server.close();
}
