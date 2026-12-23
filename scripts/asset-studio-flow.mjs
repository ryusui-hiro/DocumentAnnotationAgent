import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';

/** Runs in the browser session of test-static-pages.mjs: files in, parts out, edits, a mocked provider and every output. */
export async function assetStudioFlow(page) {
  const config = __ASSET_CONFIG__;
  const check = (value, message) => { if (!value) throw new Error(`Asset studio: ${message}`); };
  const errors = []; page.on('pageerror', error => errors.push(error.message)); page.on('dialog', dialog => dialog.accept().catch(() => {}));
  const outside = []; let answer = 'blocks'; let release; const held = new Promise(resolve => { release = resolve; }); let sent;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization' };
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/*', async route => {
    const request = route.request(); const url = request.url();
    if (/^(blob|data):/.test(url) || url.startsWith(config.appUrl)) return route.continue();
    if (!url.startsWith(config.compatible)) { outside.push(url); return route.abort(); }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.endsWith('/responses')) return route.fulfill({ status: 404, headers: cors, body: '404 page not found' });
    sent = request.postDataJSON();
    if (answer === 'fail') return route.fulfill({ status: 429, headers: cors, body: '{}' });
    if (answer === 'hold') { await held; return route.abort().catch(() => {}); }
    const block = (label, note, extractedText = '', bbox = { x: .1, y: .1, width: .2, height: .1 }) => ({ type: 'region', label, note, bbox, extractedText, latex: null, uncertain: false, uncertaintyReason: '' });
    const content = JSON.stringify({ blocks: [block('Replace text', 'L3: Spring', 'Sales'), block('Recolour', 'L1: #1f6f66 > #0000ff'), block('Add text', 'New'), block('Hide', 'L42:')], warnings: [] });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n` });
  });
  const button = (name, exact = true) => page.getByRole('button', { name, exact });
  const layers = async () => (await page.getByTestId('asset-layers').innerText()).split('\n').filter(line => line && line !== 'AI');
  const open = async (path, name) => { await page.getByTestId('asset-file').setInputFiles(path); await page.locator('.ast-shell aside h2').filter({ hasText: name }).waitFor(); await page.locator('.ast-tools button:not([disabled])').first().waitFor(); };
  const download = async (action, name) => { const event = page.waitForEvent('download'); await action(); const file = await event; await file.saveAs(`${config.evidence}/${name}`); return file.suggestedFilename(); };
  const at = async (x, y) => { const box = await page.locator('.ast-stage').boundingBox(); return [box.x + box.width * x / 400, box.y + box.height * y / 240]; };
  const add = async () => { await button('Add to canvas').click(); };
  const output = async (format, widths) => { await page.getByTestId('asset-format').selectOption(format); await page.getByTestId('asset-widths').fill(widths); };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${config.appUrl}?view=assets`);
  await page.getByTestId('asset-studio').waitFor();
  check(await button('No server connected').isDisabled(), 'server conversion must be shown as unavailable');
  await open(config.drawing, 'chart.svg');
  check((await page.locator('.ast-shell aside').innerText()).includes('<script>'), 'removed content must be listed');

  // The whole page first: exported at its own size it must look like the original file.
  await button('Whole page').click(); await add(); await button('Canvas').click();
  await page.mouse.click(...await at(-5, 120));
  await page.getByRole('spinbutton', { name: 'Height' }).fill('720');
  await button('Whole page', false).last().click();
  await page.getByRole('spinbutton', { name: 'Width' }).fill('1200'); await page.getByRole('spinbutton', { name: 'X' }).fill('0'); await page.getByRole('spinbutton', { name: 'Y' }).fill('0');
  await output('png', '1200'); await download(() => button('Export').click(), 'asset-whole.png');
  await download(() => page.evaluate(async source => {
    const image = new Image(); image.src = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' })); await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 720 }); const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, 1200, 720); context.drawImage(image, 0, 0, 1200, 720);
    Object.assign(document.createElement('a'), { href: canvas.toDataURL('image/png'), download: 'original.png' }).click();
  }, config.drawingSource), 'asset-original.png');
  await button('Delete layer').click();

  // Then single parts: a group, a text and an area.
  await button('chart.svg', false).click(); await page.locator('.ast-tools button:not([disabled])').first().waitFor();
  await page.mouse.click(...await at(45, 170)); await add();
  await page.mouse.click(...await at(40, 25)); await add();
  await page.mouse.click(...await at(270, 60)); await add();
  await page.mouse.move(...await at(255, 150)); await page.mouse.down(); await page.mouse.move(...await at(300, 210), { steps: 5 }); await page.mouse.up(); await add();
  await button('Canvas').click();
  check((await layers()).join() === 'Area,logo,Sales 2026,bars', `unexpected layers: ${await layers()}`);

  // Edits by hand, with undo and redo.
  await button('Sales 2026').click();
  await page.getByRole('textbox', { name: 'Text 2' }).fill('2027'); await page.keyboard.press('Enter');
  const stage = await page.locator('.ast-frame').boundingBox(); const middle = [stage.x + 20, stage.y + stage.height / 2];
  await page.mouse.move(...middle); await page.mouse.down(); await page.mouse.move(middle[0] + 60, middle[1] + 40, { steps: 4 }); await page.mouse.up();
  const moved = await page.getByRole('spinbutton', { name: 'X' }).inputValue();
  await button('Undo').click(); check(await page.getByRole('spinbutton', { name: 'X' }).inputValue() !== moved, 'undo must move the layer back');
  await button('Redo').click(); check(await page.getByRole('spinbutton', { name: 'X' }).inputValue() === moved, 'redo must move it again');
  await button('Bring forward').click(); await button('Area: Hide').click();
  check((await layers()).join() === 'Area,Sales 2026,logo,bars', 'the layer order did not change');
  await page.screenshot({ path: `${config.evidence}/asset-canvas-1440x900.png` });

  // A provider that fails, one that is cancelled, and one that answers.
  await page.evaluate(endpoint => localStorage.setItem('annotation-studio:settings:v1', JSON.stringify({ provider: 'openai-compatible', endpoint, customModel: 'local-vision:7b' })), config.compatible);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const ai = page.getByTestId('asset-ai'); await ai.locator('summary').click(); await ai.getByRole('textbox', { name: 'Goal' }).fill('Spring sale');
  const before = await layers();
  answer = 'fail'; await button('Get proposals').click(); await page.getByRole('alert').filter({ hasText: 'rate limit' }).waitFor();
  answer = 'hold'; await button('Get proposals').click(); await button('Cancel').click(); await button('Get proposals').waitFor(); release();
  check((await layers()).join() === before.join() && await page.getByRole('alert').count() === 0, 'failing or cancelling must not change the layers');
  answer = 'blocks'; await button('Get proposals').click();
  await page.getByTestId('asset-proposals').waitFor();
  check(await page.getByTestId('asset-proposals').locator('li').count() === 3 && (await ai.innerText()).includes('1 unusable'), 'three usable proposals and one unusable one were expected');
  check(!JSON.stringify(sent.messages).includes('2027'), 'layer text must not be sent as words');
  await page.screenshot({ path: `${config.evidence}/asset-proposals-1440x900.png` });
  await page.getByTestId('asset-proposals').getByRole('checkbox').first().uncheck();
  await button('Apply 2').click();
  check((await layers()).join() === 'New,Area,Sales 2026,logo,bars', `only the accepted proposals may apply: ${await layers()}`);

  // Save, start again and open: the canvas must come back the same.
  await output('svg', '1200, 600');
  check((await page.getByTestId('asset-report').innerText()).includes('Editable'), 'SVG text must be reported as editable');
  await download(() => button('Export').click(), 'asset-svg.zip');
  await download(() => button('Save').click(), 'asset-project.json');
  await page.reload(); await page.getByTestId('asset-studio').waitFor();
  await page.getByTestId('asset-file').setInputFiles(`${config.evidence}/asset-project.json`); await page.getByTestId('asset-layers').waitFor();
  await download(() => button('Export').click(), 'asset-svg-reopened.zip');
  await output('png', '1200, 600'); check((await page.getByTestId('asset-report').innerText()).includes('not editable'), 'PNG text must be reported as a picture');
  await download(() => button('Export').click(), 'asset-png.zip');
  await output('pdf', '800'); await download(() => button('Export').click(), 'asset.pdf');

  // Documents converted here say what is missing.
  await open(config.pdf, 'pages-static-contract.pdf');
  check((await page.getByTestId('asset-limits').innerText()).includes('Pages are pictures'), 'browser PDF limits must be shown');
  await button('Whole page').click(); await add();
  await open(config.docx, 'static-office.docx');
  check((await page.getByTestId('asset-limits').innerText()).includes('Text only'), 'browser Office limits must be shown');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: `${config.evidence}/asset-source-375.png`, fullPage: true });
  check(await page.evaluate(() => document.documentElement.scrollWidth) === 375, 'the narrow layout must not scroll sideways');
  await button('Canvas').click(); await page.screenshot({ path: `${config.evidence}/asset-canvas-375.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  check(!errors.length, `page errors: ${errors.join(' | ')}`); check(!outside.length, `unexpected requests: ${outside.join(', ')}`);
  await page.evaluate(() => localStorage.removeItem('annotation-studio:settings:v1'));
  return { success: true };
}

/** Share of pixels that differ visibly. Edges may land on a neighbouring shade. */
export async function pictureDifference(first, second) {
  const [a, b] = await Promise.all([first, second].map(file => sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })));
  assert.deepEqual([a.info.width, a.info.height], [b.info.width, b.info.height]);
  let different = 0;
  for (let at = 0; at < a.data.length; at += 3) if (Math.max(...[0, 1, 2].map(channel => Math.abs(a.data[at + channel] - b.data[at + channel]))) > 40) different++;
  return different / (a.data.length / 3);
}

export async function checkAssetStudioFiles(directory, drawingPath) {
  const read = name => readFile(join(directory, name));
  const unzip = async name => { const zip = await JSZip.loadAsync(await read(name)); return Object.fromEntries(await Promise.all(Object.keys(zip.files).map(async file => [file, await zip.file(file).async('nodebuffer')]))); };
  const drawing = await readFile(drawingPath);
  assert.ok(await pictureDifference(join(directory, 'asset-original.png'), join(directory, 'asset-whole.png')) < 0.002, 'The extracted page must look like the original drawing.');
  const project = JSON.parse(await read('asset-project.json'));
  assert.deepEqual([project.sources[0].sha256, project.sources[0].bytes], [createHash('sha256').update(drawing).digest('hex'), drawing.length], 'The project must identify the untouched source file.');
  assert.deepEqual(project.layers.map(layer => layer.origin), ['source', 'source', 'source', 'source', 'ai']);
  assert.deepEqual(project.aiRuns.map(run => [run.model, run.accepted]), [['local-vision:7b', 2]]);
  assert.doesNotMatch(JSON.stringify(project), /<script|onload|<style/);
  const saved = await unzip('asset-svg.zip'); const reopened = await unzip('asset-svg-reopened.zip');
  assert.deepEqual(Object.keys(saved), ['design-1200.svg', 'design-600.svg']);
  for (const [name, bytes] of Object.entries(saved)) assert.equal(reopened[name].toString(), bytes.toString(), `${name} changed after saving and opening.`);
  assert.match(saved['design-1200.svg'].toString(), />Sales <[\s\S]*2027/); assert.match(saved['design-1200.svg'].toString(), /rgb\(0, 0, 255\)|#0000ff/);
  const pictures = await unzip('asset-png.zip');
  for (const width of [1200, 600]) { const { width: actual, height } = await sharp(pictures[`design-${width}.png`]).metadata(); assert.deepEqual([actual, height], [width, width * 0.6]); }
  const pdf = await PDFDocument.load(await read('asset.pdf')); assert.deepEqual(pdf.getPage(0).getSize(), { width: 600, height: 360 });
}
