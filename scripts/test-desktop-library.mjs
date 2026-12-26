// scripts/test-desktop-library.mjs
// Drives the desktop flow in a real browser: import, reload, open from the library, define a field, run a batch, export, reload.
// The model is a recorded answer: nothing is sent to a provider. Run: node scripts/test-desktop-library.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { globSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(join(root, 'node_modules/@playwright/cli/package.json'))('playwright-core');
const evidence = process.env.ASTRA_EVIDENCE ?? join(root, 'output/playwright/desktop-library'); await mkdir(evidence, { recursive: true });
const temporary = await mkdtemp(join(tmpdir(), 'astra-desktop-')); const children = [];
const port = () => new Promise((resolve, reject) => { const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port: found } = probe.address(); probe.close(() => resolve(found)); }); });
const start = async (args, env, url) => {
  const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child);
  let output = ''; for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output = `${output}${chunk}`.slice(-4000); });
  for (let tries = 0; tries < 200; tries += 1) { if (child.exitCode !== null) break; if (await fetch(url).then((response) => response.ok, () => false)) return; await new Promise((resolve) => setTimeout(resolve, 200)); }
  throw new Error(`Not ready: ${url}\n${output}`);
};

const field = 'Temperature';
const fields = `version: 1\nfields:\n  - name: ${field}\n    description: Outlet temperature with its unit\n`;
// One portrait and one landscape page, so that a request can be matched to its document whatever the batch order is.
const documents = [
  { name: 'pump-a.pdf', text: 'Outlet 82 C', size: [600, 800], top: 160 },
  { name: 'pump-b.pdf', text: 'Outlet 67 C', size: [800, 600], top: 320 },
].map((item) => ({ ...item, bbox: { x: 58 / item.size[0], y: (item.top - 16) / item.size[1], width: 92 / item.size[0], height: 22 / item.size[1] } }));
const makePdf = async ({ name, text, size, top }) => {
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage(size).drawText(text, { x: 60, y: size[1] - top, size: 16, font });
  const path = join(temporary, name); await writeFile(path, await pdf.save()); return path;
};
const boundsIn = (value) => {
  if (!value || typeof value !== 'object') return [];
  if (['x', 'y', 'width', 'height'].every((key) => typeof value[key] === 'number')) return [value];
  return Object.values(value).flatMap(boundsIn);
};
const near = (a, b) => ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) < 0.05);
const errors = []; const answered = []; let browser;

try {
  const [apiPort, webPort] = [await port(), await port()]; const api = `http://127.0.0.1:${apiPort}`; const app = `http://127.0.0.1:${webPort}`;
  await start(['--import', 'tsx', 'server/index.ts'], { HOST: '127.0.0.1', PORT: String(apiPort), OPENAI_API_KEY: '', CODEX_APP_SERVER_DISABLED: 'true', CORS_ALLOWED_ORIGINS: app, ANNOTATION_STUDIO_DATA_DIR: join(temporary, 'state') }, `${api}/api/health`);
  await start(['node_modules/vite/bin/vite.js', '--bypass-lock', '--configLoader', 'native', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { ANNOTATION_STUDIO_API_TARGET: api }, app);
  const executablePath = process.env.ASTRA_CHROMIUM ?? globSync(join(homedir(), '{Library/Caches,.cache}/ms-playwright/chromium_headless_shell-*/*/chrome-headless-shell')).at(-1);
  browser = await chromium.launch({ executablePath });
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  await context.addInitScript(() => { window.__TAURI_INTERNALS__ = { invoke: async () => location.origin }; });

  await context.route('**/*', async (route) => {
    const request = route.request(); const url = new URL(request.url());
    if (!['blob:', 'data:'].includes(url.protocol) && url.origin !== app) { errors.push(`outside request: ${url}`); return route.abort(); }
    if (url.pathname !== '/api/ai/intent-stream') {
      if (url.pathname.startsWith('/api/ai/') && request.method() === 'POST') { errors.push(`unexpected model request: ${url.pathname}`); return route.abort(); }
      return route.continue();
    }
    try {
      const body = request.postDataJSON(); const { pageNumber } = body; const response = await fetch(`${api}/api/documents/${body.documentId}/pages/1.svg`);
      assert.ok(response.ok);
      const svg = await response.text();
      const { name, text, bbox } = documents.find(item=>svg.includes(item.text));
      assert.ok(JSON.stringify(body).includes(field), 'the field defined in YAML is sent');
      const block = { id: `answer-${name}`, type: 'region', bbox, extractedText: text, latex: null, uncertain: false, uncertaintyReason: '', label: field, note: '' };
      const result = { pageNumber, sourcePageNumber: pageNumber, blocks: [block], warnings: [], model: 'recorded-answer', provider: 'fake', generatedAt: '2026-01-01T00:00:00Z' };
      answered.push(name);
      return await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: complete\ndata: ${JSON.stringify({ pageNumber, result })}\n\n` });
    } catch (error) { errors.push(error.message); return route.abort().catch(() => undefined); }
  });

  const page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', (error) => errors.push(error.message)); page.on('dialog', (dialog) => dialog.accept());
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shot = (name) => page.screenshot({ path: join(evidence, `${name}.png`) });
  const entries = page.locator('.desktop-library li');
  const openLibrary = async () => { await button('保存した文書').click(); await entries.nth(1).waitFor(); assert.equal(await entries.count(), 2); };
  const openFirst = async () => { await entries.first().locator('button').first().click(); await page.locator('#ocr-instruction').waitFor(); };
  const exportRows = async () => {
    const [download] = await Promise.all([page.waitForEvent('download'), button('JSON').click()]);
    const data = JSON.parse(await readFile(await download.path(), 'utf8')); const rows = Array.isArray(data) ? data : data.rows;
    assert.ok(Array.isArray(rows), 'the export has rows'); return rows;
  };

  // Import two documents, and find both again after a reload.
  await page.goto(app); await page.locator('.ocr-language select').selectOption('ja');
  await page.getByTestId('document-file-input').setInputFiles(await Promise.all(documents.map(makePdf)));
  await page.locator('#ocr-instruction').waitFor(); await openLibrary();
  await page.reload(); await openLibrary();
  const listed = await page.locator('.desktop-library').innerText(); for (const { name } of documents) assert.ok(listed.includes(name), `${name} is in the library`);
  await shot('library'); await openFirst();

  // Define one field, then process both saved documents.
  await page.locator('.ef-trigger').click(); await button('YAML').click(); await page.locator('.ef-yaml').fill(fields); await shot('yaml'); await button('文書に適用').click();
  assert.equal(answered.length, 0, 'nothing is sent before the batch starts');
  await openLibrary(); await page.locator('.desktop-library-all input').check();
  await button('選択した文書を処理…').click(); await shot('batch'); await button('処理を開始').click();
  for (let tries = 0; answered.length < 2 && !errors.length && tries < 300; tries += 1) await page.waitForTimeout(100);
  assert.deepEqual(errors, []); assert.deepEqual([...answered].sort(), documents.map((item) => item.name));

  // Each document has one row, with its own value and the place it was read from.
  await page.locator('.ef-trigger').click(); await button('JSON').waitFor();
  await page.waitForFunction(() => document.querySelector('.ef-primary')?.disabled === false);
  let rows = []; const complete = () => documents.every(({ name, text }) => rows.some((row) => { const content = JSON.stringify(row); return content.includes(name) && content.includes(text); }));
  for (let tries = 0; tries < 20; tries += 1) { rows = await exportRows(); if (complete()) break; await page.waitForTimeout(250); }
  await writeFile(join(evidence, 'extracted.json'), JSON.stringify(rows, null, 2)); await shot('extracted');
  assert.equal(rows.length, 2);
  for (const { name, text, bbox } of documents) {
    const own = rows.filter((row) => JSON.stringify(row).includes(name)); assert.equal(own.length, 1, `one row for ${name}`);
    assert.ok(JSON.stringify(own[0]).includes(text), `${name} has its value`);
    assert.ok(boundsIn(own[0]).some((found) => near(found, bbox)), `${name} has its bounds`);
  }

  // Reloading and reopening uses what was saved: the model is not asked again.
  await page.waitForTimeout(400); await page.reload(); await openLibrary();
  await page.locator('.desktop-library-all input').check(); await button('保存結果を集計').click();
  await page.locator('.ef-trigger').click(); const restored = await exportRows();
  assert.deepEqual(restored.map(row => row.value).sort(), rows.map(row => row.value).sort());
  await page.locator('.ef-dialog header button').click();
  await button('分析資料').click(); await button('原文を確認').first().click();
  await page.locator('.ocr-region.is-selected').waitFor(); await shot('restored');
  assert.equal(answered.length, 2, 'no additional requests after the reload'); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ documents: documents.length, rows: rows.length, modelRequests: answered.length, afterReload: 0 }, null, 2)); console.log(`Screenshots: ${evidence}`);
} catch (error) {
  for (const page of browser?.contexts()[0]?.pages() ?? []) await page.screenshot({ path: join(evidence, 'failure.png') }).catch(() => undefined);
  console.error(errors); throw error;
} finally { await browser?.close(); for (const child of children) child.kill('SIGTERM'); await rm(temporary, { recursive: true, force: true }); }
