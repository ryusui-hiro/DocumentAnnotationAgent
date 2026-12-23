// Drives annotate, ground, review, rerun, save, reopen, training data and partial SVG edits in a real browser (Issue #40).
// The model is a recorded answer: nothing is sent to a provider. Set ASTRA_EVIDENCE to keep the screenshots elsewhere.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(join(root, 'node_modules/@playwright/cli/package.json'))('playwright-core');
const evidence = process.env.ASTRA_EVIDENCE ?? join(root, 'output/playwright/workspace'); await mkdir(evidence, { recursive: true });
const temporary = await mkdtemp(join(tmpdir(), 'astra-workspace-')); const children = [];
const port = () => new Promise((resolve, reject) => { const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port: found } = probe.address(); probe.close(() => resolve(found)); }); });
const start = async (args, env, url) => {
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child);
  let output = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output = `${output}${chunk}`.slice(-4000); });
  for (let tries = 0; tries < 200; tries += 1) { if (child.exitCode !== null) break; if (await fetch(url).then((response) => response.ok, () => false)) return; await new Promise((resolve) => setTimeout(resolve, 200)); }
  throw new Error(`Not ready: ${url}\n${output}`);
};

const lines = [[['Pump station P-101', 100], ['Outlet temperature 82 C', 160], ['Limit 80 C', 200], ['Flow 12 m3/h', 240]], [['Maintenance record', 100], ['Bearing replaced 2026-03-04', 160], ['Limit 80 C', 200]]];
const makePdf = async (path, title) => {
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica); pdf.setCreationDate(new Date(0)); pdf.setModificationDate(new Date(0));
  for (const [index, rows] of lines.entries()) { const page = pdf.addPage([600, 800]); for (const [text, y] of rows) page.drawText(index || y > 100 ? text : `${text} ${title}`, { x: 60, y: 800 - y, size: 16, font }); page.drawRectangle({ x: 60, y: 300, width: 200, height: 150, borderWidth: 2, borderColor: rgb(0.2, 0.3, 0.5) }); }
  await writeFile(path, await pdf.save()); return path;
};
const at = (y, x = 55, width = 220) => ({ x: x / 600, y: (y - 18) / 800, width: width / 600, height: 26 / 800 });
const annotation = (id, bbox, extractedText, label) => ({ id, type: 'region', bbox, extractedText, latex: null, uncertain: false, uncertaintyReason: '', label, note: '' });
const answers = { 1: [annotation('right', at(160), 'Outlet temperature 82 C', 'Reading'), annotation('elsewhere', at(240), 'Outlet temperature 82 C', 'Reading'), annotation('invented', at(200), 'Pressure 9 bar', 'Limit')], 2: [annotation('date', at(160), 'Bearing replaced 2026-03-04', 'Date')] };
const sha = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const results = {}; const errors = []; let browser;

try {
  const [apiPort, webPort] = [await port(), await port()]; const api = `http://127.0.0.1:${apiPort}`; const app = `http://127.0.0.1:${webPort}`;
  await start(['--import', 'tsx', 'server/index.ts'], { HOST: '127.0.0.1', PORT: String(apiPort), OPENAI_API_KEY: '', CODEX_APP_SERVER_DISABLED: 'true', CORS_ALLOWED_ORIGINS: app, ANNOTATION_STUDIO_DATA_DIR: join(temporary, 'state') }, `${api}/api/health`);
  await start(['node_modules/vite/bin/vite.js', '--configLoader', 'native', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { ANNOTATION_STUDIO_API_TARGET: api }, app);
  const executablePath = process.env.ASTRA_CHROMIUM ?? globSync(join(homedir(), '{Library/Caches,.cache}/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell')).at(-1);
  browser = await chromium.launch({ executablePath }); const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  let runs = 0; let sent = null; let patchAnswer = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url()); if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== app) { errors.push(`outside request: ${url}`); return route.abort(); }
    if (url.pathname !== '/api/ai/intent-stream') return route.continue();
    const body = route.request().postDataJSON(); sent = body; runs += 1; const partial = body.labelRules?.some((rule) => rule.name === 'Fill colour'); const pageNumber = body.pageNumber;
    const result = { pageNumber, sourcePageNumber: pageNumber, blocks: partial ? patchAnswer : answers[pageNumber], warnings: [], model: 'recorded-answer', provider: 'fake', generatedAt: '2026-01-01T00:00:00Z' };
    return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: complete\ndata: ${JSON.stringify({ pageNumber, result })}\n\n` });
  });
  // The 502 is the server saying that Codex is switched off for this test.
  const newPage = async (path = '') => { const page = await context.newPage(); page.on('pageerror', (error) => errors.push(error.message)); page.on('console', (message) => { if (message.type() === 'error' && !/502/u.test(message.text())) errors.push(message.text()); }); page.on('dialog', (dialog) => dialog.accept()); await page.goto(`${app}/${path}`); return page; };
  const shot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`) });
  const saved = async (page, action) => { const [download] = await Promise.all([page.waitForEvent('download'), action()]); return readFile(await download.path()); };
  const exportJson = (page) => saved(page, async () => { await page.getByRole('button', { name: 'Export', exact: true }).click(); await page.getByRole('menuitem', { name: 'JSON', exact: true }).click(); });
  const surface = (page) => page.locator('.ocr-page').first();
  const spotOn = async (page, x, y) => { const box = await surface(page).boundingBox(); return [box.x + x * box.width, box.y + y * box.height]; };
  const blocks = (json) => JSON.parse(json).pages.flatMap((page) => page.blocks.map((block) => ({ page: page.pageNumber, ...block })));

  const files = [await makePdf(join(temporary, 'pump-a.pdf'), 'A'), await makePdf(join(temporary, 'pump-b.pdf'), 'B')]; const before = await Promise.all(files.map(sha));
  const page = await newPage(); await page.getByTestId('document-file-input').setInputFiles(files[0]); await page.locator('.ocr-manual-toolbar button:not([disabled])').first().waitFor();
  const search = page.getByPlaceholder('Search annotations and text'); await search.waitFor();

  // Search: the text of the document, with evidence, before anything is annotated.
  await search.fill('limit 80'); await page.getByTestId('region-result').nth(1).waitFor(); assert.equal(await page.getByTestId('region-result').count(), 2);
  await shot(page, 'search-1440'); await page.getByTestId('region-result').nth(1).click(); await page.locator('.ocr-spot').waitFor();
  assert.match(await page.locator('.ocr-pager').innerText(), /2/u); await shot(page, 'search-jump-1440'); await search.fill('');
  await page.keyboard.press('Escape'); await page.locator('.ocr-pager button').first().click();

  // Shapes and text elements drawn by hand.
  const hands = (view) => ({
    shape: async (name) => { await view.locator('.ocr-manual-toolbar').getByRole('button', { name: 'Shapes', exact: true }).click(); await view.getByRole('menuitemradio', { name }).click(); },
    clickAt: async (x, y) => view.mouse.click(...await spotOn(view, x, y)),
    dragTo: async (from, ...path) => { await view.mouse.move(...await spotOn(view, ...from)); await view.mouse.down(); for (const to of path) await view.mouse.move(...await spotOn(view, ...to), { steps: 4 }); await view.mouse.up(); },
  });
  const { shape, clickAt, dragTo } = hands(page);
  await shape('Polygon'); for (const [x, y] of [[0.1, 0.45], [0.42, 0.45], [0.42, 0.6]]) await clickAt(x, y); await page.waitForTimeout(400); await shot(page, 'polygon-drawing-1440'); await page.keyboard.press('Enter');
  await shape('Arrow'); await dragTo([0.6, 0.6], [0.45, 0.52]); await shape('Line'); for (const [x, y] of [[0.55, 0.7], [0.7, 0.75], [0.8, 0.7]]) await clickAt(x, y); await page.getByRole('button', { name: 'Done', exact: true }).click();
  await shape('Point'); await clickAt(0.75, 0.4);
  await page.locator('.ocr-manual-toolbar').getByRole('button', { name: /^Text/u }).click(); await page.locator('.ocr-element').first().waitFor(); await page.getByRole('button', { name: 'Flow 12 m3/h', exact: true }).click();
  assert.match(await page.getByTestId('source-elements').innerText(), /pdf-text/u);
  await page.locator('.ocr-label-input').fill('Flow'); await shot(page, 'shapes-1440');
  const human = blocks(await exportJson(page)); assert.deepEqual(human.map((item) => item.shape?.kind ?? 'box').sort(), ['arrow', 'box', 'point', 'polygon', 'polyline']);

  // Undo and redo: the label, then the annotation itself, by keyboard and from the menu.
  const drawnState = JSON.stringify(human); const now = async () => JSON.stringify(blocks(await exportJson(page))); const command = process.platform === 'darwin' ? 'Meta' : 'Control'; await page.locator('.ocr-results-heading h3').click();
  await page.keyboard.press(`${command}+z`); assert.equal(blocks(await exportJson(page)).at(-1).label, 'New annotation'); await page.keyboard.press(`${command}+z`); assert.equal(blocks(await exportJson(page)).length, 4);
  const more = async (name) => { await page.getByRole('button', { name: 'More actions' }).click(); await page.getByRole('menuitem', { name }).click(); };
  await more(/^Redo/u); await page.keyboard.press(`${command}+Shift+z`); assert.equal(await now(), drawnState);

  // A model's answer: what the page contradicts goes to review, and a rerun leaves people's work alone.
  const ask = async () => { const from = runs; if (await page.locator('#ocr-instruction').count() === 0) await page.getByRole('button', { name: 'Edit instruction' }).click(); await page.locator('#ocr-instruction').fill('Mark every reading'); await page.getByTestId('run-document').click(); while (runs < from + 2) await page.waitForTimeout(50); await page.waitForFunction(() => !document.querySelector('.ocr-parallel-status.is-running')); };
  await ask(); let all = blocks(await exportJson(page)); const ai = all.filter((item) => item.source === 'ai');
  assert.deepEqual(ai.map((item) => [item.id.split(':').at(-1), item.uncertain]), [['right', false], ['elsewhere', true], ['invented', true], ['date', false]]);
  await shot(page, 'grounding-1440');
  const card = page.locator('.ocr-result', { hasText: 'Outlet temperature' }).first(); await card.locator('.ocr-result-title').click(); await page.getByRole('button', { name: 'Mark reviewed' }).click();
  await card.locator('.ocr-label-input').fill('Outlet reading'); await card.getByText('History').click(); await card.getByTestId('revisions').waitFor(); assert.match((await card.getByTestId('revisions').innerText()).replace(/\s+/gu, ' '), /Person .*Label ?Reading ?→? ?Outlet reading.*AI/u); await card.getByTestId('revisions').scrollIntoViewIfNeeded(); await shot(page, 'history-1440');
  await card.getByRole('button', { name: 'Restore version 1' }).click(); assert.equal(await card.locator('.ocr-label-input').inputValue(), 'Reading'); await page.locator('.ocr-results-heading h3').click(); await page.keyboard.press(`${command}+z`); assert.equal(await card.locator('.ocr-label-input').inputValue(), 'Outlet reading');
  const kept = blocks(await exportJson(page)).filter((item) => item.source === 'manual' || item.editedByHuman); await ask(); all = blocks(await exportJson(page));
  
  // A kept answer of the first run also notes which run it came from; nothing else may differ.
  const plain = ({ run, ...item } = {}) => JSON.stringify(item); results.humanKeptAfterRerun = `${kept.filter((item) => plain(all.find((other) => other.id === item.id)) === plain(item)).length}/${kept.length}`; assert.equal(results.humanKeptAfterRerun, '6/6');

  // Save, reopen in a new page, load, and compare.
  const file = await exportJson(page); const path = join(temporary, 'saved.json'); await writeFile(path, file);
  const again = await newPage(); await again.getByTestId('document-file-input').setInputFiles(files[0]); await again.getByPlaceholder('Search annotations and text').waitFor();
  await again.getByTestId('annotation-file-input').setInputFiles(path); await again.getByText(/^Loaded \d+/u).waitFor(); const reopened = blocks(await exportJson(again)); const same = (a, b) => ['id', 'page', 'label', 'extractedText', 'uncertain', 'source'].every((key) => a[key] === b[key]) && ['x', 'y', 'width', 'height'].every((key) => Math.abs(a.bbox[key] - b.bbox[key]) < 1e-9) && a.shape?.points.length === b.shape?.points.length && Boolean(a.editedByHuman) === Boolean(b.editedByHuman) && JSON.stringify(a.revisions) === JSON.stringify(b.revisions);
  results.reopened = `${all.filter((item) => reopened.some((other) => same(item, other))).length}/${all.length}`; assert.equal(results.reopened, `${all.length}/${all.length}`); await shot(again, 'reopened-1440');
  // Another version of the document keeps every annotation, and asks a person about each one. An unrelated document takes none.
  const openInto = async (source, name) => { await again.getByTestId('document-file-input').setInputFiles(source); await again.locator('.ocr-breadcrumb, .ocr-documents h1').filter({ hasText: name }).first().waitFor(); await again.getByPlaceholder('Search annotations and text').waitFor(); await again.getByTestId('annotation-file-input').setInputFiles(path); };
  await openInto(files[1], 'pump-b.pdf'); await again.getByText(/^Loaded \d+/u).waitFor(); const revised = blocks(await exportJson(again)); assert.equal(revised.length, all.length); assert.ok(revised.every((item) => item.uncertain)); results.changedDocument = `${revised.length}/${all.length} kept for review`; await shot(again, 'changed-document-1440');
  await openInto(join(root, 'public/demos/customer-feedback-demo.xlsx'), 'customer-feedback-demo.xlsx'); await again.getByText('These annotations belong to another document.').waitFor(); await again.close({ runBeforeUnload: false });

  // Freehand, highlight and relations, on a page of their own.
  const draw = await newPage(); await draw.getByTestId('document-file-input').setInputFiles(files[0]); await draw.getByPlaceholder('Search annotations and text').waitFor(); const pen = hands(draw);
  await pen.shape('Freehand'); await pen.dragTo([0.5, 0.4], [0.55, 0.36], [0.6, 0.42], [0.65, 0.36], [0.7, 0.4]); await pen.shape('Highlight'); await pen.dragTo([0.05, 0.185], [0.33, 0.25]);
  await pen.shape('Relation'); await draw.locator('.ocr-region:not(.is-link)').nth(1).click(); await draw.locator('.ocr-region:not(.is-link)').nth(0).click(); await draw.locator('.ocr-label-input').fill('explains'); await shot(draw, 'relation-1440');
  const [line, mark, link] = blocks(await exportJson(draw)); assert.equal(line.shape.kind, 'freehand'); assert.ok(line.shape.points.length > 3); assert.deepEqual([mark.shape.kind, mark.shape.points.length], ['highlight', 4]); assert.match(mark.extractedText, /^Outlet temp\S*\nLimit 80 C$/u); assert.deepEqual(link.link, { from: mark.id, to: line.id });
  // The arrow follows a moved end and goes with a deleted one; one undo brings both back.
  await draw.locator('.ocr-region.has-shape').first().click({ position: { x: 5, y: 5 } }); await draw.keyboard.press('Shift+ArrowDown'); const followed = blocks(await exportJson(draw)); assert.ok(followed[0].bbox.y > line.bbox.y); assert.notDeepEqual(followed[2].shape.points, link.shape.points); assert.equal(followed[2].revisions.length, 1);
  await draw.keyboard.press('Delete'); assert.deepEqual(blocks(await exportJson(draw)).map((item) => item.id), [mark.id]); await draw.keyboard.press(`${command}+z`); assert.deepEqual(blocks(await exportJson(draw)), followed);
  await saved(draw, async () => { await draw.getByRole('button', { name: 'Export', exact: true }).click(); await draw.getByRole('menuitem', { name: 'Annotated PDF' }).click(); }); await draw.getByText('2 shapes were written as boxes. Relations left out: 1.').waitFor();
  const drawFile = join(temporary, 'drawn.json'); await writeFile(drawFile, await exportJson(draw)); await draw.close({ runBeforeUnload: false }); const drawAgain = await newPage(); await drawAgain.getByTestId('document-file-input').setInputFiles(files[0]); await drawAgain.getByPlaceholder('Search annotations and text').waitFor(); await drawAgain.getByTestId('annotation-file-input').setInputFiles(drawFile); await drawAgain.getByText(/^Loaded 3/u).waitFor();
  assert.deepEqual(blocks(await exportJson(drawAgain)).map(({ id, shape: kept, link: ends }) => [id, kept, ends]), followed.map(({ id, shape: kept, link: ends }) => [id, kept, ends])); results.shapesReopened = '3/3'; await drawAgain.close({ runBeforeUnload: false });

  // Several source texts at once: a dragged frame, then Shift+click. The two results overlap on one line, so a click there asks which.
  const choose = await newPage(); const list = choose.locator('.ocr-result-title'); const bulk = choose.getByTestId('bulk-edit'); await choose.getByTestId('document-file-input').setInputFiles(files[0]); await choose.getByPlaceholder('Search annotations and text').waitFor(); const hand = hands(choose);
  await choose.keyboard.press('e'); await hand.dragTo([0.05, 0.18], [0.5, 0.255]); await choose.getByRole('button', { name: 'Done (2)' }).waitFor(); await shot(choose, 'pick-texts-1440'); await choose.keyboard.press('Enter');
  const textAt = async (name) => { const box = await choose.locator(`.ocr-element[aria-label="${name}"]`).boundingBox(); await choose.mouse.click(box.x + box.width / 2, box.y + box.height / 2); };
  await choose.keyboard.press('e'); await choose.keyboard.down('Shift'); await textAt('Limit 80 C'); await textAt('Flow 12 m3/h'); await choose.keyboard.up('Shift'); await choose.getByRole('button', { name: 'Done (2)' }).click();
  assert.deepEqual(blocks(await exportJson(choose)).map((item) => item.extractedText), ['Outlet temperature 82 C\nLimit 80 C', 'Limit 80 C\nFlow 12 m3/h']);
  await choose.keyboard.press('Escape'); await hand.clickAt(0.15, 0.245); assert.equal(await choose.locator('.ocr-choices button').count(), 2); await shot(choose, 'chooser-1440'); const opened = () => choose.locator('.ocr-result.is-selected').getAttribute('data-block-id'); const was = await opened(); await choose.keyboard.press('ArrowDown'); await choose.keyboard.press('Enter'); assert.notEqual(await opened(), was); assert.equal(await choose.locator('.ocr-choices').count(), 0);
  // Several annotations: a frame on the page, Shift+Enter in the list, one label for all, undone in one step.
  await choose.keyboard.press('Escape'); await hand.dragTo([0.03, 0.15], [0.6, 0.33]); await bulk.waitFor(); await bulk.getByRole('textbox').fill('Limits'); await shot(choose, 'bulk-1440'); await bulk.getByRole('button', { name: 'Apply' }).click(); assert.deepEqual(blocks(await exportJson(choose)).map((item) => item.label), ['Limits', 'Limits']);
  await bulk.getByRole('button', { name: 'Remove labels' }).click(); assert.deepEqual(blocks(await exportJson(choose)).map((item) => item.label), ['', '']); await choose.getByRole('button', { name: 'Undo', exact: true }).click(); assert.deepEqual(blocks(await exportJson(choose)).map((item) => item.label), ['Limits', 'Limits']);
  await choose.keyboard.press('Escape'); assert.equal(await bulk.count(), 0); await list.nth(0).focus(); await choose.keyboard.press('Shift+Enter'); await list.nth(1).focus(); await choose.keyboard.press('Shift+Enter'); await bulk.waitFor(); await bulk.getByRole('button', { name: 'Relate' }).click(); assert.equal(blocks(await exportJson(choose)).filter((item) => item.link).length, 1);
  // What a filter takes out of the list is not edited along with the rest.
  await choose.keyboard.press('Escape'); await list.nth(0).click(); await choose.locator('.ocr-result.is-selected select').selectOption('table'); await choose.keyboard.press('Escape'); await choose.locator('body').click({ position: { x: 2, y: 2 } }); await choose.keyboard.press(`${command}+a`); assert.match(await bulk.innerText(), /3 selected/u); await choose.locator('.ocr-filters').getByRole('button', { name: /Region/u }).click(); await choose.keyboard.press(`${command}+a`); assert.match(await bulk.innerText(), /2 selected/u); await choose.locator('.ocr-filters').getByRole('button', { name: 'All' }).click(); await choose.keyboard.press('Escape'); await choose.keyboard.press(`${command}+z`);
  // Two answers that say the same are offered for merging, and the person's relation stays on the one that is left.
  const twice = JSON.parse(await exportJson(choose)); const [top] = twice.pages[0].blocks; const same2 = { type: 'region', bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.05 }, extractedText: 'Pump station', latex: null, uncertain: true, uncertaintyReason: 'check', label: 'Title', source: 'ai' }; twice.pages[0].blocks.push({ ...same2, id: 'one' }, { ...same2, id: 'two', note: 'second look' }, { ...twice.pages[0].blocks.find((item) => item.link), id: 'to-two', link: { from: top.id, to: 'two' } });
  const twiceFile = join(temporary, 'twice.json'); await writeFile(twiceFile, JSON.stringify(twice)); await choose.getByTestId('annotation-file-input').setInputFiles(twiceFile); await choose.getByText(/^Loaded 3/u).waitFor(); assert.equal(await choose.locator('.ocr-result-origin', { hasText: 'Duplicate' }).count(), 2); await choose.getByRole('button', { name: 'More actions' }).click(); await shot(choose, 'duplicates-1440'); await choose.getByRole('menuitem', { name: /^Merge duplicates/u }).click();
  const merged = blocks(await exportJson(choose)); assert.deepEqual(merged.filter((item) => ['one', 'two'].includes(item.id)).map((item) => [item.id, item.note, item.uncertain]), [['one', 'second look', true]]); assert.equal(merged.find((item) => item.id === 'to-two').link.to, 'one'); await choose.keyboard.press(`${command}+z`); assert.equal(blocks(await exportJson(choose)).length, merged.length + 1);
  // Layers, with the keyboard alone: the page hides them, the list and the numbers stay.
  const marks = async () => (await choose.locator('.ocr-region').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))).sort(); await choose.keyboard.press('Escape'); const every = await marks(); const rows = await list.count();
  assert.deepEqual(every.map((name) => name.split(', ')[1]).sort(), ['Manual', 'Manual', 'Manual', 'Manual', 'To review', 'To review']); assert.equal(await choose.locator('.ocr-region > span svg').count(), every.length);
  await choose.getByRole('button', { name: 'Show or hide' }).focus(); await choose.keyboard.press('Enter'); const layer = (name) => choose.getByRole('menuitemcheckbox', { name }); await choose.keyboard.press('Space'); assert.equal(await layer('Source text').getAttribute('aria-checked'), 'true'); assert.ok(await choose.locator('.ocr-element-outline').count() >= 4); await shot(choose, 'layers-1440');
  await choose.keyboard.press('End'); await choose.keyboard.press('Space'); assert.equal(await layer('To review').getAttribute('aria-checked'), 'false'); assert.deepEqual((await marks()).map((name) => name.split(', ')[1]), ['Manual', 'Manual', 'Manual']); assert.equal(await list.count(), rows);
  await choose.keyboard.press('Escape'); await list.nth(4).click(); assert.equal((await marks()).length, 5); await choose.keyboard.press('Escape'); await choose.getByRole('button', { name: 'Show or hide' }).click(); await layer('To review').click(); await layer('Source text').click(); await choose.keyboard.press('Escape'); assert.deepEqual(await marks(), every);
  // A cell that wraps holds two texts, and the source names them as one group.
  await choose.getByTestId('document-file-input').setInputFiles(join(root, 'public/demos/customer-feedback-demo.xlsx')); await choose.locator('.ocr-documents h1').filter({ hasText: 'customer-feedback' }).waitFor(); await choose.locator('.ocr-manual-toolbar button:not([disabled])').nth(3).waitFor(); await choose.waitForTimeout(500); await choose.keyboard.press('e');
  const cell = choose.locator('.ocr-element').nth(13); const cellBox = await cell.boundingBox(); await choose.mouse.click(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2); await choose.locator('.ocr-choices').waitFor(); await shot(choose, 'group-1440'); await choose.locator('.ocr-choices').getByRole('menuitemradio', { name: /^Feedback!D2 \(2\)/u }).click(); assert.match(await choose.getByTestId('source-elements').innerText(), /Feedback!D2/u); await choose.close({ runBeforeUnload: false });

  // Shapes stay on what they were drawn on. The blue frame is found in the picture itself, so a wrong page rotation can't hide.
  const turned = await PDFDocument.create(); const turnedFont = await turned.embedFont(StandardFonts.Helvetica);
  for (const angle of [0, 90, 180, 270]) { const sheet = turned.addPage([600, 800]); sheet.setRotation(degrees(angle)); sheet.drawRectangle({ x: 90, y: 480, width: 180, height: 120, borderWidth: 3, borderColor: rgb(0, 0, 1) }); sheet.drawText('Turned page', { x: 330, y: 200, size: 16, font: turnedFont }); }
  const turnedFile = join(temporary, 'turned.pdf'); await writeFile(turnedFile, await turned.save());
  const frameOf = (page) => surface(page).locator('img').evaluate(async (image) => {
    await image.decode(); const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = Math.round(1200 * image.naturalHeight / image.naturalWidth); const paint = canvas.getContext('2d'); paint.drawImage(image, 0, 0, canvas.width, canvas.height); const { data } = paint.getImageData(0, 0, canvas.width, canvas.height);
    let [left, top, right, bottom] = [Infinity, Infinity, -1, -1]; for (let index = 0; index < data.length; index += 4) if (data[index + 2] > 200 && data[index] < 80 && data[index + 1] < 80 && data[index + 3] > 200) { const x = index / 4 % canvas.width; const y = Math.floor(index / 4 / canvas.width); left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1); }
    return [left / canvas.width, top / canvas.height, right / canvas.width, bottom / canvas.height];
  });
  // Where the browser really draws each saved shape, against where its frame is on screen now. The answer is the largest gap in CSS pixels.
  const drift = async (page, frame) => surface(page).evaluate((sheet, [left, top, right, bottom]) => {
    const image = sheet.querySelector('img').getBoundingClientRect(); const wanted = [image.x + left * image.width, image.y + top * image.height, image.x + right * image.width, image.y + bottom * image.height];
    const marks = [...sheet.querySelectorAll('.ocr-shapes > g:not(.is-relation)')].map((group) => { const mark = group.firstElementChild; const matrix = mark.getScreenCTM(); const box = mark.getBBox(); const a = new DOMPoint(box.x, box.y).matrixTransform(matrix); const b = new DOMPoint(box.x + box.width, box.y + box.height).matrixTransform(matrix); return [a.x, a.y, b.x, b.y]; });
    const buttons = [...sheet.querySelectorAll('.ocr-region:not(.is-link)')].map((button) => { const box = button.getBoundingClientRect(); return [box.left, box.top, box.right, box.bottom]; });
    if (marks.length !== 4 || buttons.length !== 5) throw new Error(`${marks.length} shapes, ${buttons.length} boxes`); return Math.max(...[...marks, ...buttons].flatMap((box) => box.map((value, index) => Math.abs(value - wanted[index]))));
  }, frame);
  results.shapeDriftPx = {};
  for (const deviceScaleFactor of [1, 2]) {
    const sharp = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, deviceScaleFactor }); const view = await sharp.newPage(); view.on('pageerror', (error) => errors.push(error.message)); await view.goto(`${app}/`);
    await view.getByTestId('document-file-input').setInputFiles(turnedFile); await view.getByPlaceholder('Search annotations and text').waitFor(); const draw = hands(view); const gaps = [];
    for (const [index, angle] of [0, 90, 180, 270].entries()) {
      if (index) { await view.keyboard.press('ArrowRight'); await view.locator('.ocr-pager b').filter({ hasText: String(index + 1) }).waitFor(); }
      const frame = await frameOf(view); const [left, top, right, bottom] = frame; const expected = { 0: [.15, .25, .45, .4], 90: [.6, .15, .75, .45], 180: [.55, .6, .85, .75], 270: [.25, .55, .4, .85] }[angle]; frame.forEach((value, side) => assert.ok(Math.abs(value - expected[side]) < .005, `page turned by ${angle}: ${frame}`));
      await view.keyboard.press('r'); await draw.dragTo([left, top], [right, bottom]); await draw.shape('Arrow'); await draw.dragTo([left, top], [right, bottom]);
      await draw.shape('Polygon'); for (const [x, y] of [[left, top], [right, top], [right, bottom], [left, bottom]]) await draw.clickAt(x, y); await view.keyboard.press('Enter');
      await draw.shape('Freehand'); await draw.dragTo([left, top], [right, top], [right, bottom], [left, bottom]); await draw.shape('Highlight'); await draw.dragTo([left, top], [right, bottom]);
      const check = async (what) => { const gap = await drift(view, frame); gaps.push(gap); assert.ok(gap <= 1.5, `${what}, turned by ${angle}, DPR ${deviceScaleFactor}: ${gap}px`); };
      await view.keyboard.press('Escape'); await check('drawn'); for (let step = 0; step < 3; step += 1) await view.getByRole('button', { name: 'Zoom in' }).click(); await check('zoomed'); await view.locator('.ocr-page-viewport').evaluate((area) => area.scrollBy(130, 210)); await check('scrolled');
      // Drawn while zoomed in and scrolled, the same place gives the same numbers.
      const visible = await view.locator('.ocr-page-viewport').boundingBox(); const target = await spotOn(view, (left + right) / 2, (top + bottom) / 2); await view.locator('.ocr-page-viewport').evaluate((area, [x, y]) => area.scrollBy(x, y), [target[0] - visible.x - visible.width / 2, target[1] - visible.y - visible.height / 2]);
      await draw.shape('Point'); await draw.clickAt((left + right) / 2, (top + bottom) / 2); const point = view.locator('.ocr-shapes circle'); await point.waitFor(); const centre = await point.evaluate((dot) => { const box = dot.getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; }); const middle = await spotOn(view, (left + right) / 2, (top + bottom) / 2); assert.ok(Math.hypot(centre[0] - middle[0], centre[1] - middle[1]) <= 1.5); await view.keyboard.press('Delete'); await point.waitFor({ state: 'detached' });
      await view.setViewportSize({ width: 1100, height: 700 }); await check('resized'); if (angle === 90) await view.screenshot({ path: join(evidence, `turned-dpr${deviceScaleFactor}.png`) }); await view.setViewportSize({ width: 1440, height: 900 }); for (let step = 0; step < 3; step += 1) await view.getByRole('button', { name: 'Zoom out' }).click(); await check('back');
    }
    const kept = JSON.parse(await exportJson(view)); for (const page of kept.pages) assert.deepEqual(page.blocks.map((block) => block.shape?.kind ?? 'box'), ['box', 'arrow', 'polygon', 'freehand', 'highlight']); results.shapeDriftPx[`dpr${deviceScaleFactor}`] = { checks: gaps.length, largest: Number(Math.max(...gaps).toFixed(2)) }; await sharp.close();
  }

  // The same screens in Japanese, wide and on a phone. No English may be left in the new menus and forms.
  const japan = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1440, height: 900 } }); const ja = await japan.newPage(); ja.on('pageerror', (error) => errors.push(error.message)); await ja.goto(`${app}/`); await ja.locator('.ocr-language select').selectOption('ja'); await ja.getByTestId('document-file-input').setInputFiles(files[0]); await ja.getByPlaceholder('注釈と本文を検索').waitFor(); await ja.getByTestId('annotation-file-input').setInputFiles(twiceFile); await ja.locator('.ocr-result').nth(5).waitFor();
  const native = async (area) => { const text = await ja.locator(area).last().innerText(); assert.doesNotMatch(text.replace(/AI|Ctrl|⌘Z|⇧⌘Z|Esc|Shift|Limits|Title/gu, ''), /[A-Za-z]{2,}/u, text); };
  for (const [size, width, height] of [['1440', 1440, 900], ['375', 375, 812]]) {
    await ja.setViewportSize({ width, height }); const menu = async (label, name) => { const button = ja.getByRole('button', { name: label, exact: true }); await button.scrollIntoViewIfNeeded(); await button.click(); await native('.ocr-menu [role="menu"]'); await shot(ja, `ja-${name}-${size}`); await ja.keyboard.press('Escape'); };
    await menu('図形', 'shapes'); await menu('表示の切り替え', 'layers'); await menu('その他の操作', 'more');
    await ja.locator('.ocr-result-title').nth(0).click({ modifiers: ['Shift'] }); await ja.locator('.ocr-result-title').nth(1).click({ modifiers: ['Shift'] }); await ja.getByTestId('bulk-edit').scrollIntoViewIfNeeded(); await native('[data-testid="bulk-edit"]'); await shot(ja, `ja-bulk-${size}`); await ja.keyboard.press('Escape');
    await ja.locator('.ocr-result-title').nth(0).click(); await ja.locator('.ocr-label-input').fill(`ポンプ ${size}`); await ja.locator('.ocr-history summary').click(); await ja.locator('.ocr-history').scrollIntoViewIfNeeded(); await shot(ja, `ja-history-${size}`); await ja.keyboard.press('Escape'); assert.equal(await ja.locator('.ocr-result.is-selected').count(), 0);
  }
  await japan.close();

  // Training data from two documents.
  await page.getByTestId('document-file-input').setInputFiles(files[1]); await page.getByText('pump-b.pdf').first().waitFor(); await search.waitFor(); await ask();
  const openDataset = async () => { await page.getByRole('button', { name: 'Export', exact: true }).click(); await page.getByTestId('open-dataset').click(); await page.getByTestId('dataset-save').waitFor(); };
  await openDataset(); await page.getByRole('radio', { name: /^All/u }).click(); for (const name of ['YOLO', 'W3C']) await page.getByLabel(name).check(); await page.getByTestId('dataset-train').fill('50'); await page.getByTestId('dataset-validation').fill('50'); await page.getByTestId('dataset-test').fill('0'); await shot(page, 'dataset-1440');
  const zip = await JSZip.loadAsync(await saved(page, () => page.getByTestId('dataset-save').click())); const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir); const json = async (name) => JSON.parse(await zip.file(name).async('string'));
  const coco = { train: await json('coco/train.json'), validation: await json('coco/validation.json') }; const documents = Object.fromEntries(Object.entries(coco).map(([split, value]) => [split, new Set(value.images.map((image) => image.source_sha256))]));
  assert.equal([...documents.train].filter((item) => documents.validation.has(item)).length, 0); assert.equal(documents.train.size + documents.validation.size, 2);
  for (const image of [...coco.train.images, ...coco.validation.images]) { const png = await zip.file(image.file_name).async('nodebuffer'); assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [image.width, image.height]); }
  results.dataset = { files: names.length, images: names.filter((name) => name.endsWith('.png')).length, cocoAnnotations: coco.train.annotations.length + coco.validation.annotations.length, documentsInTwoSplits: 0 }; await writeFile(join(evidence, 'dataset.zip'), await zip.generateAsync({ type: 'nodebuffer' }));
  await page.setViewportSize({ width: 375, height: 812 }); await openDataset(); await shot(page, 'dataset-375');
  const dialog = await page.locator('.dataset-dialog').boundingBox(); results.datasetDialogWidthAt375 = dialog.width; await page.keyboard.press('Escape'); await shot(page, 'workspace-375'); await page.close({ runBeforeUnload: false });
  assert.deepEqual(await Promise.all(files.map(sha)), before); results.sourceHashes = 'unchanged';

  // Partial SVG edit.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><style>.unit { fill: #dfe8e5; stroke: #1f6f66; stroke-width: 2 }</style><rect id="paper" width="600" height="300" fill="#ffffff"/><g id="pump"><rect id="pump-body" class="unit" x="60" y="90" width="150" height="90" rx="8"/><text id="pump-name" x="135" y="142" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#1f1f1d">Pump</text></g><path id="pipe" d="M210 135H390" fill="none" stroke="#63635d" stroke-width="4"/><g id="tank"><rect id="tank-body" class="unit" x="390" y="70" width="150" height="130" rx="8"/><text id="tank-name" x="465" y="142" text-anchor="middle" font-family="sans-serif" font-size="22" fill="#1f1f1d">Tank</text></g></svg>`;
  const drawing = join(temporary, 'line.svg'); await writeFile(drawing, svg); const edited = join(temporary, 'elsewhere.svg'); await writeFile(edited, svg.replace('x="60" y="90"', 'x="64" y="90"').replace('M210 135H390', 'M210 145H390')); const svgHash = await sha(drawing);
  const edit = await newPage('?view=partial-edit'); await edit.getByTestId('partial-file').setInputFiles(drawing); await edit.getByTestId('partial-drawing').waitFor();
  const press = async (x, y) => { const box = await edit.getByTestId('partial-drawing').boundingBox(); await edit.mouse.click(box.x + x / 600 * box.width, box.y + y / 300 * box.height); };
  await press(80, 110); await press(135, 137); assert.equal(await edit.getByTestId('partial-scope').locator('li').count(), 2); await edit.getByTestId('partial-fill').fill('#f3c9a5'); await shot(edit, 'partial-choose-1440');
  await edit.getByTestId('partial-preview').click(); await edit.getByTestId('partial-after').waitFor(); assert.equal(await edit.getByTestId('partial-changes').locator('li').count(), 2); assert.equal(await edit.getByTestId('partial-changes').locator('.is-outside').count(), 0); assert.equal(await edit.getByTestId('partial-pixels').count(), 0);
  await shot(edit, 'partial-manual-1440'); await edit.getByTestId('partial-reject').click(); await edit.getByTestId('partial-drawing').waitFor(); await edit.getByTestId('partial-preview').click(); await edit.getByTestId('partial-approve').click(); await edit.getByText('Applied').waitFor();
  // The same parts, but the other file also moved the pipe: that has to be seen and accepted on purpose.
  await edit.getByTestId('partial-compare').setInputFiles(edited); await edit.getByTestId('partial-after').waitFor(); assert.ok(await edit.getByTestId('partial-changes').locator('.is-outside').count() >= 1); assert.equal(await edit.getByTestId('partial-approve').isDisabled(), true); assert.equal(await edit.getByTestId('partial-pixels').count(), 1);
  await shot(edit, 'partial-outside-1440'); await edit.setViewportSize({ width: 375, height: 812 }); await edit.screenshot({ path: join(evidence, 'partial-outside-375.png'), fullPage: true });
  results.partialOverflowAt375 = await edit.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert.equal(results.partialOverflowAt375, 0); await edit.setViewportSize({ width: 1440, height: 900 }); await edit.getByTestId('partial-reject').click();
  patchAnswer = [{ ...annotation('a', { x: 0.1, y: 0.3, width: 0.25, height: 0.3 }, '', 'Fill colour'), note: 'E1: #cfe0ff' }, { ...annotation('b', { x: 0.65, y: 0.23, width: 0.25, height: 0.43 }, '', 'Fill colour'), note: 'tank-body: #ff0000' }, { ...annotation('c', { x: 0.1, y: 0.3, width: 0.25, height: 0.3 }, '', 'Text'), note: 'E2: Feed pump' }];
  await edit.getByTestId('partial-ai').locator('summary').click(); await edit.locator('.ast-shell textarea').fill('Make it blue'); await edit.getByTestId('partial-ask').click(); await edit.getByTestId('partial-after').waitFor();
  assert.ok(!JSON.stringify(sent).includes('Pump'), 'text of the drawing is not sent as instructions'); assert.match(await edit.getByTestId('partial-refused').innerText(), /Outside the selection/u); assert.equal(await edit.getByTestId('partial-changes').locator('.is-outside').count(), 0); await shot(edit, 'partial-ai-1440'); await edit.getByTestId('partial-approve').click();
  const output = String(await saved(edit, () => edit.getByRole('button', { name: 'Save', exact: true }).click())); assert.match(output, /Feed pump/u); assert.match(output, />Tank</u); assert.ok(!output.includes('#ff0000')); assert.equal(await sha(drawing), svgHash); results.partial = 'outside change blocked, source unchanged';
  await edit.setViewportSize({ width: 375, height: 812 }); await edit.screenshot({ path: join(evidence, 'partial-375.png'), fullPage: true });

  // The published build has no server and no key: draw, save, reopen, and make the same annotations again.
  const staticPort = await port(); const pages = `http://127.0.0.1:${staticPort}/DocumentAnnotationAgent/`; let serverCalls = 0;
  await start(['node_modules/vite/bin/vite.js', '--configLoader', 'native', '--mode', 'pages', '--host', '127.0.0.1', '--port', String(staticPort), '--strictPort'], {}, pages);
  await context.unrouteAll(); await context.route('**/*', (route) => { const url = new URL(route.request().url()); if (/^\/api\//u.test(url.pathname) || !['blob:', 'data:'].includes(url.protocol) && url.origin !== new URL(pages).origin) { serverCalls += 1; return route.abort(); } return route.continue(); });
  const openStatic = async () => { const view = await context.newPage(); view.on('pageerror', (error) => errors.push(error.message)); view.on('dialog', (dialog) => dialog.accept()); await view.goto(pages); await view.getByTestId('document-file-input').setInputFiles(files[0]); await view.locator('.ocr-manual-toolbar button:not([disabled])').first().waitFor(); return view; };
  const local = await openStatic(); const box = async (x, y) => { const area = await local.locator('.ocr-page').boundingBox(); return [area.x + x * area.width, area.y + y * area.height]; };
  await local.keyboard.press('r'); await local.mouse.move(...await box(0.1, 0.18)); await local.mouse.down(); await local.mouse.move(...await box(0.5, 0.22), { steps: 4 }); await local.mouse.up();
  await local.getByRole('button', { name: 'Shapes', exact: true }).click(); await local.getByRole('menuitemradio', { name: 'Polygon' }).click(); for (const [x, y] of [[0.1, 0.45], [0.42, 0.45], [0.42, 0.6]]) await local.mouse.click(...await box(x, y)); await local.keyboard.press('Enter');
  const drawn = await exportJson(local); await writeFile(path, drawn); await local.close({ runBeforeUnload: false }); const reloaded = await openStatic(); await reloaded.getByTestId('annotation-file-input').setInputFiles(path); await reloaded.getByText(/^Loaded 2/u).waitFor();
  const [wasDrawn, isDrawn] = [blocks(drawn), blocks(await exportJson(reloaded))]; assert.equal(wasDrawn.length, 2); assert.ok(wasDrawn.every((item) => isDrawn.some((other) => same(item, other)))); assert.equal(serverCalls, 0); results.withoutServer = `${isDrawn.length}/2 reopened, ${serverCalls} server calls`; await shot(reloaded, 'static-reopened-1440');
  assert.deepEqual(errors, []); console.log(JSON.stringify(results, null, 2)); console.log(`Screenshots: ${evidence}`);
} catch (error) { for (const page of browser?.contexts()[0]?.pages() ?? []) await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined); console.error(errors); throw error; }
finally { await browser?.close(); for (const child of children) child.kill('SIGTERM'); await rm(temporary, { recursive: true, force: true }); }
