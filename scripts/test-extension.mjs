import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, globSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createAssetFixture } from './asset-studio-fixture.mjs';
import { pictureDifference } from './asset-studio-flow.mjs';

// Run `npm run build:extension` and `npm run build:pages` first. Everything is served from this computer.
// Loading an extension needs a full Chromium; the headless shell the other tests use cannot do it.
const root = fileURLToPath(new URL('..', import.meta.url));
const chromium = process.env.ASTRA_CHROMIUM ?? globSync([
  '.cache/puppeteer/chrome/*/*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', '.cache/puppeteer/chrome/*/*/chrome',
  'Library/Caches/ms-playwright/chromium-*/*/*.app/Contents/MacOS/*', '.cache/ms-playwright/chromium-*/*/chrome',
], { cwd: homedir() }).map(path => join(homedir(), path)).at(-1);
const extension = join(root, 'dist-extension'); const studioFiles = join(root, 'dist-pages');
for (const file of [join(extension, 'picker.js'), join(studioFiles, 'index.html')]) assert.ok(existsSync(file), `Missing ${file}. Build first.`);
const evidence = join(root, 'output/playwright/extension'); await mkdir(evidence, { recursive: true });
const temporary = await mkdtemp(join(tmpdir(), 'astra-extension-'));
const cli = join(root, 'node_modules/@playwright/cli/playwright-cli.js'); const session = `extension-${process.pid}`;
const requests = [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
const listen = handler => new Promise((done, fail) => { const server = createServer(handler); server.once('error', fail); server.listen(0, '127.0.0.1', () => done({ server, origin: `http://127.0.0.1:${server.address().port}` })); });

const picture = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#2f6fd0' } }).png().toBuffer();
const other = await listen((request, response) => { requests.push(`other ${request.url}`); response.writeHead(200, { 'content-type': 'image/png' }); response.end(picture); });
const drawing = (await createAssetFixture()).replace(/<\?xml.*?\?>\s*/u, '').replace(/<style>.*?<\/style>/su, '').replace(/<script>.*?<\/script>/su, '').replace(' onload="alert(1)"', '').replace('<svg ', '<svg id="complete" ');
const pageHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Private report</title><link rel="stylesheet" href="/page.css"></head><body>
<p>OUTSIDE-SECRET text of the page</p>
<svg id="sprite"><symbol id="mark" viewBox="0 0 10 10"><path d="M0 0H10V10Z" fill="currentColor"/></symbol><symbol id="unused" viewBox="0 0 10 10"><title>UNUSED-SYMBOL</title><path d="M0 0H10V10Z"/></symbol></svg>
${drawing}
<div class="wrap"><svg id="partial" width="20em" viewBox="0 0 320 160" aria-label="Quarter chart" onclick="window.clicked=true">
<!-- COMMENT-SECRET --><g data-customer="DATA-SECRET" transform="translate(10 10)"><g transform="rotate(5)"><rect class="accent" width="60" height="40" onmouseover="x()"/></g></g>
<use href="#mark" x="100" y="10" width="40" height="40" class="icon"/><image href="/near.png" x="160" y="10" width="40" height="40"/><image href="${other.origin}/far.png" x="210" y="10" width="40" height="40"/>
<a href="https://shop.example/buy"><text x="10" y="110" class="web">Linked words</text></a><foreignObject x="10" y="120" width="100" height="30"><div xmlns="http://www.w3.org/1999/xhtml">HTML label</div></foreignObject>
<rect class="ghost" width="9" height="9" aria-label="HIDDEN-PART"/><path d="M200 120h40" stroke="url(${other.origin}/paint.svg#a)" stroke-width="4"/><script>window.ran=true</script></svg></div>
<canvas id="canvas" width="80" height="60"></canvas><iframe id="frame" src="/frame"></iframe><img id="image" src="/near.png" alt="">
<svg id="huge" width="60" height="60" viewBox="0 0 60 60"><rect width="60" height="60"/></svg></body></html>`;
const pageCss = `body{margin:20px;color:#335;--accent:#b04a9a} svg{display:block} .bar{fill:url(#shade)} .title{font:700 20px sans-serif;fill:#7a1f1f} g.chart text{font:11px sans-serif;fill:#444} #badge{transform:rotate(10deg);transform-box:fill-box;transform-origin:center}
#sprite{position:absolute;width:0;height:0} .wrap{font-size:16px} .wrap .accent{fill:var(--accent)} .icon{color:#0a7d3c} .ghost{display:none} @font-face{font-family:Brand;src:url(/brand.woff2)} .web{font:14px Brand,sans-serif}`;
const site = await listen((request, response) => {
  requests.push(`site ${request.url}`); const send = (type, body) => { response.writeHead(200, { 'content-type': type, 'content-security-policy': "default-src 'self'; img-src * data:; script-src 'none'" }); response.end(body); };
  if (request.url.startsWith('/report')) send('text/html', pageHtml); else if (request.url === '/page.css') send('text/css', pageCss); else if (request.url === '/near.png') send('image/png', picture);
  else if (request.url === '/frame') send('text/html', '<svg width="80" height="40"><text y="20">FRAME-SECRET</text></svg>'); else if (request.url === '/file.pdf') send('application/pdf', '%PDF-1.4\n%%EOF');
  else { response.writeHead(404); response.end(); }
});
const studio = await listen(async (request, response) => {
  const path = resolve(studioFiles, decodeURIComponent(new URL(request.url, 'http://x').pathname).replace('/DocumentAnnotationAgent/', './') || 'index.html');
  try { const file = path === studioFiles ? join(path, 'index.html') : path; assert.ok(file.startsWith(studioFiles + sep)); const body = await readFile(file); response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' }); response.end(body); } catch { response.writeHead(404); response.end(); }
});

const run = (...args) => new Promise((done, fail) => {
  const child = spawn(process.execPath, [cli, `-s=${session}`, ...args], { cwd: temporary, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  child.once('exit', code => code === 0 && !output.includes('### Error') ? done(output) : fail(new Error(`${args[0]} failed.\n${output.slice(-4000)}`)));
});
const flow = async (name, code, config) => { const path = join(temporary, `${name}.js`); await writeFile(path, code.toString().replace('__CONFIG__', JSON.stringify(config))); return JSON.parse(/### Result\n(.*)\n/u.exec(await run('run-code', '--filename', path))[1]); };

/** The picker put into a page by hand, with a stand-in for the extension's messages. */
async function pageFlow(page) {
  const config = __CONFIG__; const out = {}; page.on('dialog', dialog => dialog.dismiss());
  await page.setViewportSize({ width: 1000, height: 1100 }); await page.goto(`${config.site}/report?id=7#part`);
  const start = () => page.evaluate(code => { window.sent = undefined; window.chrome = { ...window.chrome, runtime: { sendMessage: async message => { window.sent = message; } } }; (0, eval)(code); }, config.picker);
  const pick = async (selector, position) => { await start(); const box = await page.locator(selector).boundingBox(); await page.mouse.click(box.x + (position?.x ?? 5), box.y + (position?.y ?? 5)); await page.waitForFunction(() => window.sent); return page.evaluate(() => window.sent.value); };
  const before = await page.evaluate(() => document.documentElement.outerHTML);
  out.partial = await pick('#partial'); out.complete = await pick('#complete');
  out.untouched = before === await page.evaluate(() => document.documentElement.outerHTML);
  out.ran = await page.evaluate(() => Boolean(window.ran || window.clicked));
  await page.locator('#complete').screenshot({ path: `${config.evidence}/page.png` });
  out.refused = {};
  for (const id of ['canvas', 'frame', 'image']) { await start(); const box = await page.locator(`#${id}`).boundingBox(); await page.mouse.move(box.x + 20, box.y + 20); await page.mouse.click(box.x + 20, box.y + 20); await page.waitForTimeout(100); out.refused[id] = await page.evaluate(() => window.sent === undefined); if (id === 'canvas') await page.screenshot({ path: `${config.evidence}/picker.png` }); await page.keyboard.press('Escape'); }
  out.closed = await page.locator('#astra-svg-picker').count() === 0;
  await start(); await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter'); await page.waitForFunction(() => window.sent); out.byKey = await page.evaluate(() => window.sent.value.name);
  await page.evaluate(() => { const svg = document.getElementById('huge'); for (let at = 0; at < 20_001; at++) svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'g')); });
  await start(); const huge = await page.locator('#huge').boundingBox(); await page.mouse.click(huge.x + 5, huge.y + 5); await page.waitForTimeout(500); out.hugeRefused = await page.evaluate(() => window.sent === undefined);
  await page.goto('about:blank'); await page.setContent('<body style="margin:0"></body>'); await page.setViewportSize({ width: 400, height: 240 });
  await page.evaluate(async svg => { const image = new Image(); image.src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })); image.style.display = 'block'; document.body.append(image); await image.decode(); }, out.complete.svg);
  await page.locator('img').screenshot({ path: `${config.evidence}/package.png` });
  return out;
}

/** The loaded extension: icon click, choice, review, hand-over, save and open. */
async function extensionFlow(page) {
  const config = __CONFIG__; const context = page.context(); const out = {}; const check = (value, message) => { if (!value) throw new Error(`Extension: ${message}`); };
  let worker; for (let tries = 0; tries < 50 && !worker; tries++) { worker = context.serviceWorkers()[0]; if (!worker) await page.waitForTimeout(100); }
  check(worker, 'the service worker did not start'); const id = new URL(worker.url()).host;
  const browser = await context.browser().newBrowserCDPSession();
  const click = async part => { const { targetInfos } = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] }); await browser.send('Extensions.triggerAction', { id, targetId: targetInfos.find(item => item.url.includes(part)).targetId }); };
  await page.setViewportSize({ width: 1000, height: 1100 }); await page.goto(`${config.site}/report?id=7#part`);
  out.before = await worker.evaluate(async () => { const [tab] = await chrome.tabs.query({ active: true }); try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['picker.js'] }); return 'allowed'; } catch { return 'refused'; } });
  await click('/report'); await page.locator('#astra-svg-picker').waitFor({ state: 'attached' });
  const box = await page.locator('#partial').boundingBox(); await page.mouse.move(box.x + 5, box.y + 5); await page.screenshot({ path: `${config.evidence}/loaded-picker.png` }); const opened = context.waitForEvent('page'); await page.mouse.click(box.x + 5, box.y + 5);
  const review = await opened; await review.setViewportSize({ width: 760, height: 900 }); const send = review.getByRole('button', { name: 'Send to asset studio' });
  await send.waitFor({ timeout: 10_000 }).catch(async () => check(false, `the review page shows: ${await review.locator('body').innerText()}`));
  out.review = await review.locator('#root').innerText();
  check(await send.isDisabled(), 'nothing may be sent before an address is set');
  const address = review.getByRole('textbox', { name: 'Asset studio address' });
  await address.fill('http://studio.example/'); check(await send.isDisabled(), 'plain HTTP elsewhere must be refused');
  await address.fill(config.studio); await review.screenshot({ path: `${config.evidence}/review.png`, fullPage: true });
  await review.setViewportSize({ width: 375, height: 812 }); await review.screenshot({ path: `${config.evidence}/review-375.png`, fullPage: true });
  check(await review.evaluate(() => document.documentElement.scrollWidth <= 375), 'the review page scrolls sideways at 375px');
  const studioOpened = context.waitForEvent('page'); await send.click(); const studio = await studioOpened; await studio.setViewportSize({ width: 1440, height: 900 });
  await review.getByRole('status').filter({ hasText: /^Sent$/ }).waitFor();
  await studio.getByTestId('asset-missing').waitFor(); out.studio = await studio.locator('.ast-shell aside').innerText();
  await studio.locator('.ast-tools button:not([disabled])').first().waitFor(); await studio.getByRole('button', { name: 'Whole page' }).click(); await studio.getByRole('button', { name: 'Add to canvas' }).click(); await studio.getByRole('button', { name: 'Canvas', exact: true }).click();
  await studio.screenshot({ path: `${config.evidence}/studio.png` });
  const save = async (name, path) => { const event = studio.waitForEvent('download'); await studio.getByRole('button', { name, exact: true }).click(); await (await event).saveAs(`${config.evidence}/${path}`); };
  await save('Export', 'first.svg'); await save('Save', 'project.json');
  await studio.goto(`${config.studio}?view=assets`); await studio.getByTestId('asset-file').setInputFiles(`${config.evidence}/project.json`); await studio.getByTestId('asset-layers').waitFor(); await save('Export', 'second.svg');
  // A page that opens the studio itself is not an extension and is not listened to.
  await page.goto(`${config.studio}?view=assets`); const forged = context.waitForEvent('page');
  await page.evaluate(({ studio, value }) => { window.answers = []; addEventListener('message', event => { answers.push(event.data.kind); event.source.postMessage(value, '*'); }); window.open(`${studio}?view=assets&receive=1`); }, { studio: config.studio, value: config.package });
  const victim = await forged; await page.waitForFunction(() => window.answers.length); await victim.waitForTimeout(500);
  out.forged = [await page.evaluate(() => window.answers), await victim.locator('.ast-empty').count()];
  // Pages it cannot read end in a plain message. The PDF is opened by hand here, as a viewer tab has no page to click in.
  for (const [url, part] of [['chrome://version/', 'chrome://version'], [`${config.site}/file.pdf`, '/file.pdf']]) {
    const tab = await context.newPage(); await tab.goto(url).catch(() => {}); const next = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
    try { await tab.bringToFront(); await click(part); const answer = await next; if (answer) { await answer.locator('h1').waitFor(); out[part] = await answer.locator('h1').innerText(); } } catch (error) { out[part] = `not run: ${error.message.slice(0, 120)}`; }
  }
  return out;
}

try {
  const configuration = { site: site.origin, studio: `${studio.origin}/DocumentAnnotationAgent/`, evidence, picker: await readFile(join(extension, 'picker.js'), 'utf8') };
  await run('open', 'about:blank'); const page = await flow('page', pageFlow, configuration); await run('close');
  const { partial, complete } = page;
  assert.equal(complete.missing.length + complete.removed.length, 0, JSON.stringify([complete.missing, complete.removed]));
  const difference = await pictureDifference(join(evidence, 'page.png'), join(evidence, 'package.png')); assert.ok(difference < 0.002, `The package looks different from the page (${difference}).`);
  assert.deepEqual([complete.structure, partial.structure], ['complete', 'partial']);
  assert.deepEqual([partial.name, partial.source.url, partial.source.viewBox, partial.source.units, Math.round(partial.source.width)], ['Quarter chart', `${site.origin}/report?id=7`, '0 0 320 160', ['20em', ''], 320]);
  assert.deepEqual(partial.missing.map(({ kind, name, reason }) => [kind, name, reason]).sort(), [['font', 'Brand', 'not-copied'], ['html', 'HTML label', 'unsupported'], ['image', `${other.origin}/far.png`, 'blocked'], ['reference', `${other.origin}/paint.svg#a`, 'not-copied']]);
  assert.match(partial.svg, /d="M200 120h40" style="stroke: none; stroke-width: 4px"|stroke-width: 4px; stroke: none/);
  assert.ok(partial.removed.includes('<script>') && partial.removed.includes('svg[onclick]') && partial.removed.includes('rect[onmouseover]'), partial.removed.join());
  assert.match(partial.svg, /Linked words/); assert.match(partial.svg, /rgb\(176, 74, 154\)/); assert.match(partial.svg, /rgb\(10, 125, 60\)/); assert.match(partial.svg, /fill: currentColor/); assert.match(partial.svg, /data:image\/png/);
  assert.match(partial.svg, /translate\(10 10\).*rotate\(5\)/s); assert.equal(partial.svg.match(/stroke-dasharray: 4/g).length, 2);
  for (const value of [partial, complete]) assert.doesNotMatch(JSON.stringify({ ...value, removed: [] }), /OUTSIDE-SECRET|COMMENT-SECRET|DATA-SECRET|FRAME-SECRET|UNUSED-SYMBOL|HIDDEN-PART|Private report|onclick=|<script|shop\.example/);
  assert.deepEqual([page.untouched, page.ran, page.closed, page.hugeRefused, page.byKey], [true, false, true, true, 'complete']); assert.deepEqual(page.refused, { canvas: true, frame: true, image: true });
  console.log(`Picker in a page passed: ${(difference * 100).toFixed(3)}% of pixels differ from the page.`);

  if (!chromium) console.log('Loaded extension NOT tested: no full Chromium found. Set ASTRA_CHROMIUM to one.');
  else {
    const path = join(temporary, 'cli.json');
    await writeFile(path, JSON.stringify({ browser: { browserName: 'chromium', isolated: false, contextOptions: { locale: 'en-US' }, userDataDir: join(temporary, 'profile'), launchOptions: { headless: true, executablePath: chromium, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`] } } }));
    await run('open', 'about:blank', '--config', path);
    const loaded = await flow('extension', extensionFlow, { ...configuration, picker: '', package: partial });
    assert.equal(loaded.before, 'refused', 'Without a click the extension must have no access.');
    for (const text of ['Quarter chart', '/report?id=7', 'far.png — blocked by the site', 'Brand — another font is shown', 'Partial', 'HTML label', 'Editable (1)']) assert.ok(loaded.review.includes(text), `${text} is not in the review: ${loaded.review}`);
    assert.match(loaded.studio, /Extension[\s\S]*\/report\?id=7[\s\S]*far\.png/);
    const project = JSON.parse(await readFile(join(evidence, 'project.json'), 'utf8')); assert.equal(project.sources[0].url, `${site.origin}/report?id=7`); assert.equal(project.sources[0].missing.length, partial.missing.length + partial.removed.length);
    assert.equal(await readFile(join(evidence, 'first.svg'), 'utf8'), await readFile(join(evidence, 'second.svg'), 'utf8'), 'Saving and opening changed the drawing.');
    assert.deepEqual(loaded.forged, [['astra-asset-receiver'], 1]);
    console.log(`Loaded extension passed. Unsupported pages: ${JSON.stringify({ browserPage: loaded['chrome://version'], pdf: loaded['/file.pdf'] })}`);
  }
  assert.ok(requests.every(item => /^(site|other) /u.test(item)));
} finally {
  await run('close').catch(() => {}); for (const { server } of [site, other, studio]) { server.closeAllConnections(); server.close(); }
  await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
}
