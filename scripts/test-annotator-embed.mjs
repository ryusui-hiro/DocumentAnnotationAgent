import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';

/**
 * Browser test of the built annotation editor (`npm run build:annotator` first): the sample host page,
 * and a stand-in MCP client connected to Astra's real stdio server. No model is called.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const temporaryDirectory = await mkdtemp(join(tmpdir(), 'annotator-embed-e2e-'));
const evidenceDirectory = join(root, 'output/playwright/annotator-embed');
const session = `annotator-embed-${process.pid}-${Date.now()}`;
const cliPath = join(root, 'node_modules/@playwright/cli/playwright-cli.js');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const publicFolders = ['dist-annotator', 'examples'].map((name) => join(root, name) + sep);

/** The MCP client's connection to the server, one process per kind of client. */
const clients = new Map();
function mcp(kind) {
  if (clients.has(kind)) return clients.get(kind);
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/mcp.ts'], { cwd: root, env: { ...process.env, ASTRA_MCP_ROOTS: temporaryDirectory }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map(); let next = 0;
  createInterface({ input: child.stdout }).on('line', (line) => { const message = JSON.parse(line); waiting.get(message.id)?.(message); waiting.delete(message.id); });
  const client = { child, send: ({ method, params }) => new Promise((done) => { const id = ++next; waiting.set(id, done); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }) };
  clients.set(kind, client); return client;
}

/** A client page as the MCP Apps specification describes it: a sandboxed frame with the default content policy. */
function fakeClient() {
  const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'";
  const ui = new URLSearchParams(location.search).get('ui') === '1';
  const rpc = async (method, params = {}) => (await fetch(`/rpc?client=${ui ? 'ui' : 'text'}`, { method: 'POST', body: JSON.stringify({ method, params }) })).json();
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  const place = document.getElementById('result');
  const state = window.mcpClient = { calls: [], call, rpc, frame: null, toView: null };
  state.connect = async () => {
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: ui ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } : {} });
    state.tools = (await rpc('tools/list')).result.tools;
    state.documentId = JSON.parse((await call('open_document', { path: 'rotated.pdf' })).content[0].text).documentId;
    await call('annotate', { documentId: state.documentId, pageNumber: 1, label: 'Outlet', text: '110 kPa', needsReview: true });
  };
  state.show = async () => {
    place.replaceChildren(); state.frame = null;
    const args = { documentId: state.documentId, pageNumber: 1 };
    const result = state.result = await call('render_page', args);
    const uri = state.tools.find((tool) => tool.name === 'render_page')._meta?.ui?.resourceUri;
    if (!uri) {
      for (const item of result.content) { const node = document.createElement(item.type === 'image' ? 'img' : 'p'); if (item.type === 'image') { node.src = `data:${item.mimeType};base64,${item.data}`; node.width = 600; } else node.textContent = item.text; place.append(node); }
      return;
    }
    const [resource] = (await rpc('resources/read', { uri })).result.contents;
    const frame = state.frame = document.createElement('iframe'); frame.sandbox = 'allow-scripts'; frame.title = 'Page annotations';
    frame.srcdoc = resource.text.replace('<head>', `<head><meta http-equiv="Content-Security-Policy" content="${csp}">`);
    const toView = state.toView = (message) => frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*');
    addEventListener('message', async ({ source, data }) => {
      if (source !== frame.contentWindow || data?.jsonrpc !== '2.0') return;
      if (data.method === 'ui/initialize') toView({ id: data.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'fake', version: '1' }, hostCapabilities: { serverTools: {} }, hostContext: { locale: 'ja-JP' } } });
      else if (data.method === 'ui/notifications/initialized') { toView({ method: 'ui/notifications/tool-input', params: { arguments: args } }); toView({ method: 'ui/notifications/tool-result', params: result }); }
      else if (data.method === 'ui/notifications/size-changed') frame.style.height = `${data.params.height}px`;
      else if (data.method === 'tools/call') { state.calls.push(data.params); toView({ ...await rpc('tools/call', data.params), id: data.id }); }
      else if (data.id !== undefined && !data.method) state.answered = data.id;
    });
    place.append(frame);
  };
}
const clientPage = `<!doctype html><meta charset="utf-8"><title>Fake MCP client</title><style>body{max-width:1000px;margin:24px auto;font:14px system-ui}iframe{width:100%;border:0}</style><h1>Chat</h1><div id="result"></div><script>(${fakeClient})()</script>`;

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  try {
    if (request.method === 'POST' && url.pathname === '/rpc') {
      let body = ''; for await (const chunk of request) body += chunk;
      response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(await mcp(url.searchParams.get('client')).send(JSON.parse(body)))); return;
    }
    if (url.pathname === '/client.html') { response.setHeader('Content-Type', 'text/html'); response.end(clientPage); return; }
    if (url.pathname === '/favicon.ico') { response.writeHead(204); response.end(); return; }
    const path = resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!publicFolders.some((folder) => path.startsWith(folder))) throw new Error('not public');
    const content = await readFile(path); response.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream'); response.end(content);
  } catch { response.writeHead(404); response.end('Not found'); }
});

function runCli(...args) {
  return new Promise((done, reject) => {
    const child = spawn(process.execPath, [cliPath, '--session', session, ...args], { cwd: temporaryDirectory, env: { ...process.env, PLAYWRIGHT_CLI_SESSION: session }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output = `${output}${chunk}`.slice(-100_000); });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? done(output) : reject(new Error(`Embedded editor browser ${args[0]} failed (${code}).\n${output}`)));
  });
}

async function browserFlow(page) {
  const config = __CONFIG__;
  const check = (value, message) => { if (!value) throw new Error(`Embedded editor E2E: ${message}`); };
  const errors = [];
  const watch = (target) => { target.on('pageerror', (error) => errors.push(error.message)); target.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); }); };
  watch(page);
  const shot = (target, name) => target.screenshot({ path: `${config.evidence}/${name}.png`, fullPage: true });
  const near = (a, b, tolerance) => ['x', 'y', 'width', 'height'].every((key) => Math.abs(a[key] - b[key]) <= tolerance);
  /** The box as drawn on screen, in page coordinates. */
  const shown = async (editor, id) => {
    const paper = await editor.locator('.ocr-page').boundingBox(); const box = await editor.locator(`[data-region-id="${id}"]`).boundingBox();
    return { x: (box.x - paper.x) / paper.width, y: (box.y - paper.y) / paper.height, width: box.width / paper.width, height: box.height / paper.height };
  };
  const draw = async (target, editor, box) => {
    await editor.locator('.astra-editor-bar button').nth(1).click();
    const paper = await editor.locator('.ocr-page').boundingBox(); const at = (x, y) => [paper.x + x * paper.width, paper.y + y * paper.height];
    await target.mouse.move(...at(box.x, box.y)); await target.mouse.down();
    await target.mouse.move(...at(box.x + box.width, box.y + box.height), { steps: 8 }); await target.mouse.up();
  };
  const pick = async (target, editor, box) => {
    // Start from another selection, then scroll the place into view and let the smooth scrolling end.
    await editor.locator('.astra-editor-title').first().click(); await target.waitForTimeout(500);
    await editor.locator('.astra-editor-page').evaluate((node, { x, y }) => { const paper = node.querySelector('.ocr-page').getBoundingClientRect(); const area = node.getBoundingClientRect(); node.scrollBy(paper.x + x * paper.width - area.x - area.width / 2, paper.y + y * paper.height - area.y - area.height / 2); }, box);
    const paper = await editor.locator('.ocr-page').boundingBox();
    await target.mouse.click(paper.x + (box.x + box.width / 2) * paper.width, paper.y + (box.y + box.height / 2) * paper.height);
    return editor.locator('.ocr-region.is-selected').getAttribute('data-region-id', { timeout: 3000 }).catch(() => 'nothing');
  };
  const save = (editor) => editor.getByRole('button', { name: 'Save', exact: false }).click();
  const a = page.locator('#a'); const b = page.locator('#b');
  const store = (id = 'a') => page.evaluate((key) => window.hosts[key].store.session, id);
  const stored = async (id, key = 'a') => (await store(key)).annotations.find((item) => item.id === id);
  const saved = (revision) => page.waitForFunction((value) => window.hosts.a.store.session.revision === value, revision);
  const open = (editor, id) => editor.locator(`[data-annotation="${id}"] .astra-editor-title`).click();
  const ready = async (target) => { await target.locator('#a .ocr-region').first().waitFor(); await target.waitForFunction(() => [...document.querySelectorAll('.ocr-page img')].every((image) => image.complete && image.naturalWidth > 0)); };

  // Select, correct, save, reload.
  await page.setViewportSize({ width: 1200, height: 1100 });
  await page.goto(`${config.origin}/examples/annotator-host/index.html`); await ready(page);
  await shot(page, 'host-start');
  await a.locator('[data-region-id="outlet"]').click();
  check(await a.locator('[data-region-id="outlet"]').getAttribute('aria-pressed') === 'true', 'clicking a box selects it');
  await a.getByRole('textbox', { name: 'Label' }).fill('Outlet pressure');
  await a.getByRole('textbox', { name: 'Note' }).fill('Checked against the gauge');
  await a.getByRole('button', { name: 'Confirm', exact: true }).click();
  check((await stored('outlet')).label === 'Outlet', 'a change is not stored before Save');
  await save(a); await saved(2);
  await page.reload(); await ready(page); await open(a, 'outlet');
  check(await a.getByRole('textbox', { name: 'Label' }).inputValue() === 'Outlet pressure' && await a.getByRole('textbox', { name: 'Note' }).inputValue() === 'Checked against the gauge', 'the correction must survive a reload');
  check(await a.locator('[data-annotation="outlet"].needs-review').count() === 0 && (await stored('outlet')).extractedText === '110 kPa', 'the decision and evidence must survive a reload');

  // The same box under zoom, resizing, scrolling and screen density.
  const target = { x: .42, y: .58, width: .16, height: .07 };
  await draw(page, a, target); await save(a); await saved(3);
  const drawn = (await store()).annotations.at(-1);
  check(near(drawn.bbox, target, .004), `the drawn box moved: ${JSON.stringify(drawn.bbox)}`);
  const sameBox = async (where, from, editor) => {
    check(near(await shown(editor, drawn.id), drawn.bbox, .004), `${where}: the box is shown elsewhere`);
    check(await pick(from, editor, target) === drawn.id, `${where}: clicking the same place selects another box`);
  };
  await sameBox('100%', page, a);
  for (let step = 0; step < 4; step++) await a.getByRole('button', { name: 'Zoom in' }).click();
  await a.locator('.astra-editor-page').evaluate((node) => { node.scrollTop = 120; node.scrollLeft = 160; });
  check(await a.locator('.astra-editor-page').evaluate((node) => node.scrollTop > 0 && node.scrollLeft > 0), 'the zoomed page scrolls');
  await sameBox('zoomed and scrolled', page, a);
  await page.keyboard.press('Escape');
  const second = { x: .44, y: .74, width: .1, height: .08 };
  await a.locator('.astra-editor-page').evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await draw(page, a, second); await save(a); await saved(4);
  check(near((await store()).annotations.at(-1).bbox, second, .004), 'a box drawn on a zoomed, scrolled page is stored in page coordinates');
  await shot(page, 'zoomed');
  await page.setViewportSize({ width: 560, height: 1000 }); await sameBox('narrow window', page, a); await shot(page, 'narrow');
  await page.setViewportSize({ width: 1200, height: 1100 }); await page.reload(); await ready(page); await sameBox('after a reload', page, a);
  const storage = await page.evaluate(() => Object.entries(sessionStorage));
  const dense = await page.context().browser().newContext({ deviceScaleFactor: 2, viewport: { width: 1000, height: 1000 } });
  try {
    const retina = await dense.newPage(); watch(retina);
    await retina.addInitScript((entries) => entries.forEach(([key, value]) => sessionStorage.setItem(key, value)), storage);
    await retina.goto(`${config.origin}/examples/annotator-host/index.html`); await ready(retina);
    check(await retina.evaluate(() => devicePixelRatio) === 2, 'the second window has twice the pixel density');
    await sameBox('double density', retina, retina.locator('#a')); await shot(retina, 'double-density');
  } finally { await dense.close(); }

  // A late suggestion, a repeated host update and two kinds of conflict leave unsaved work alone.
  const note = () => a.getByRole('textbox', { name: 'Note' });
  await open(a, 'inlet'); await note().fill('My unsaved note');
  const old = await store();
  await page.locator('#suggest').click();
  await a.locator('[data-annotation="inspector"]').waitFor();
  await page.evaluate((session) => window.hosts.a.editor.update({ session }), old);
  check(await note().inputValue() === 'My unsaved note' && await a.locator('[data-annotation="inspector"]').count() === 1, 'a late suggestion or an old host state changed the editor');
  check((await stored('inlet')).label === 'Inlet', 'a suggestion must not replace a confirmed annotation');
  await page.locator('#other').click();
  await a.getByRole('alert').waitFor(); await shot(page, 'conflict');
  check(await a.locator('.is-primary').isDisabled(), 'saving waits for a choice');
  await a.getByRole('button', { name: 'Keep mine' }).click(); await save(a); await saved(7);
  check((await stored('inlet')).note === 'My unsaved note', 'keeping my edit must store it');
  await note().fill('Second note');
  // Someone else saves first and this page has not heard of it: the answer to Save is a conflict.
  await page.evaluate(() => { const { store } = window.hosts.a; store.set({ ...store.session, revision: store.session.revision + 1, annotations: store.session.annotations.map((item) => item.id === 'inlet' ? { ...item, note: 'Stored meanwhile' } : item) }); });
  await save(a); await a.getByRole('alert').waitFor();
  check(await note().inputValue() === 'Second note' && (await stored('inlet')).note === 'Stored meanwhile', 'a refused save loses nothing on either side');
  await a.getByRole('button', { name: 'Use the saved one' }).click();
  check(await note().inputValue() === 'Stored meanwhile', 'the saved version can be taken');

  // Two editors with the same annotation ids.
  const other = JSON.stringify(await store('b'));
  check(await b.locator('.is-selected').count() === 0 && await b.locator('[data-annotation="inlet"]').innerText().then((text) => text.includes('Within range')), 'editing A changed B');
  await b.locator('[data-region-id="outlet"]').click();
  check(await a.locator('.ocr-region.is-selected').getAttribute('data-region-id') === 'inlet', 'selecting in B moved the selection in A');
  check(await b.getByRole('button', { name: 'Rectangle' }).count() === 0 && await b.getByRole('textbox').count() === 0, 'a review-only editor has no editing controls');
  await b.getByRole('button', { name: 'Confirm', exact: true }).click(); await save(b);
  await page.waitForFunction(() => window.hosts.b.store.session.revision === 2);
  check(JSON.stringify(await store('b')) !== other && (await stored('outlet', 'b')).uncertain === false && (await stored('outlet', 'b')).label === 'Outlet', 'reviewing in B is stored in B only');
  check(await page.evaluate(() => { const ids = [...document.querySelectorAll('[id]')].map((node) => node.id); return new Set(ids).size === ids.length; }), 'element ids repeat');

  // Closing one editor releases what it registered and leaves the other working.
  const released = await page.evaluate(async () => {
    const { mountAnnotationEditor } = await import('/dist-annotator/astra-annotator.js');
    const live = new Set(); const restore = [];
    for (const place of [window, document]) for (const [name, act] of [['addEventListener', 'add'], ['removeEventListener', 'delete']]) {
      const original = place[name]; place[name] = function (type, listener, ...rest) { live[act](listener); return original.call(this, type, listener, ...rest); }; restore.push(() => { delete place[name]; });
    }
    const element = document.body.appendChild(document.createElement('div')); const calls = [];
    const session = { ...window.hosts.a.store.session, documentId: 'third' };
    const editor = mountAnnotationEditor(element, { session, onSave: async () => ({ status: 'rejected', reason: 'invalid' }), onSelect: () => calls.push('select') });
    await new Promise((done) => setTimeout(done, 100));
    const mounted = element.querySelectorAll('.ocr-region').length;
    editor.destroy(); editor.update({ session: { ...session, revision: session.revision + 1 } });
    await new Promise((done) => setTimeout(done, 100));
    restore.forEach((undo) => undo()); const left = element.childElementCount; element.remove();
    return { mounted, left, listeners: live.size, calls: calls.length };
  });
  check(released.mounted > 0 && released.left === 0 && released.listeners === 0 && released.calls === 0, `closing left something behind: ${JSON.stringify(released)}`);
  await page.locator('#close').click();
  await page.evaluate(() => window.hosts.b.push({ ...window.hosts.b.store.session, revision: 9 }));
  check(await b.locator('*').count() === 0 && await a.locator('.ocr-region').count() > 0, 'closing B must empty B and keep A');

  // Keyboard only.
  await page.reload(); await ready(page);
  await a.locator('.astra-editor-bar button').first().focus();
  const focused = () => page.evaluate(() => { const node = document.activeElement; return { name: node.getAttribute('aria-label') || node.textContent, inside: Boolean(node.closest('#a')), outline: getComputedStyle(node).outlineStyle }; });
  await page.keyboard.press('Tab');
  check((await focused()).name === 'Rectangle' && (await focused()).outline !== 'none', `focus must move through the toolbar and be visible: ${JSON.stringify(await focused())}`);
  check(await page.evaluate(() => [...document.querySelectorAll('#a :is(button, input, textarea)')].every((node) => node.getAttribute('aria-label') || node.textContent.trim() || node.closest('label'))), 'every control needs a name');
  await page.keyboard.press('j');
  const first = await a.locator('.ocr-region.is-selected').getAttribute('data-region-id');
  await page.keyboard.press('j');
  const next = await a.locator('.ocr-region.is-selected').getAttribute('data-region-id');
  check(first && next && first !== next, 'J moves the selection');
  const before = (await stored(next)).bbox; const revision = (await store()).revision;
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Control+s'); await saved(revision + 1);
  check(Math.abs((await stored(next)).bbox.x - before.x - .005) < 1e-6, 'Shift and an arrow key move the box');
  await page.keyboard.press('Delete');
  check(await a.locator(`[data-region-id="${next}"]`).count() === 0 && (await focused()).inside, 'Delete removes the box and focus stays in the editor');
  await a.locator(`[data-region-id="${first}"]`).focus(); await page.keyboard.press('Enter');
  check(await a.locator(`[data-region-id="${first}"]`).getAttribute('aria-pressed') === 'true', 'Enter selects a focused box');
  await a.locator(`[data-annotation="${first}"]`).getByRole('button', { name: 'Remove' }).focus(); await page.keyboard.press('Enter');
  check(await a.locator(`[data-region-id="${first}"]`).count() === 0 && (await focused()).inside, 'Remove keeps focus in the editor');
  await page.keyboard.press('j');
  check(await a.locator('.ocr-region.is-selected').count() === 1, 'the keyboard still works after removing');
  await page.keyboard.press('Escape');
  check(await a.locator('.ocr-region.is-selected').count() === 0, 'Escape clears the selection');
  await shot(page, 'keyboard');

  // The same file laid out differently: the 110 kPa row moved, so nothing placed before counts as settled there.
  await page.evaluate(() => sessionStorage.clear()); await page.reload(); await ready(page);
  await open(a, 'inlet'); await note().fill('For the first layout');
  await page.evaluate(() => { const { store } = window.hosts.a; const original = store.save.bind(store); store.save = (request) => { window.sent = request; return original(request); }; });
  await save(a); await saved(2);
  await page.locator('#relayout').click(); await ready(page);
  check(await a.locator('.astra-editor-title em').allInnerTexts().then((all) => all.length === 2 && all.every((text) => text === 'Check position')), 'boxes from another layout must ask for their position');
  const moved = JSON.stringify((await store()).annotations);
  check(await page.evaluate(() => window.hosts.a.store.save(window.sent).reason) === 'different_layout' && JSON.stringify((await store()).annotations) === moved && (await stored('inlet')).editedByHuman, 'a save for the first layout must not apply, and the earlier decision stays');
  await shot(page, 'other-layout');

  // The sample MCP host, with and without the capability.
  await page.goto(`${config.origin}/examples/annotator-host/mcp-host.html`);
  await page.frameLocator('iframe').locator('.ocr-region').first().waitFor();
  await page.locator('#ui').uncheck();
  check((await page.locator('#result pre').innerText()).includes('Outlet: 110 kPa (needs review)') && await page.locator('iframe').count() === 0, 'the sample shows the text result without the capability');

  // Astra's own MCP server, with a client that shows MCP Apps. The page is rotated and cropped.
  await page.goto(`${config.origin}/client.html?ui=1`);
  await page.evaluate(async () => { await window.mcpClient.connect(); await window.mcpClient.show(); });
  const view = page.frameLocator('iframe').locator('#view');
  const viewReady = async () => { await view.locator('.ocr-region').first().waitFor(); await page.waitForTimeout(300); check(await view.locator('.ocr-page img').evaluate((image) => image.complete && image.naturalWidth > image.naturalHeight), 'the rotated page is shown sideways'); };
  await viewReady(); await shot(page, 'mcp-view');
  const mine = { x: .5, y: .5, width: .2, height: .12 };
  await draw(page, view, mine);
  await view.getByRole('textbox', { name: 'ラベル' }).fill('Signature');
  await view.locator('.astra-editor-title').first().click();
  await view.getByRole('textbox', { name: 'ラベル' }).fill('Outlet pressure');
  await view.getByRole('button', { name: '確定', exact: true }).click();
  await view.getByRole('button', { name: '保存', exact: false }).click();
  await page.waitForFunction(() => window.mcpClient.calls.length === 1);
  await view.locator('.astra-editor-bar .is-primary:disabled:not(:has(b))').waitFor();
  const list = () => page.evaluate(async () => JSON.parse((await window.mcpClient.call('list_annotations', { documentId: window.mcpClient.documentId })).content[0].text));
  const [outlet, signature] = await list();
  check(outlet.label === 'Outlet pressure' && outlet.status === 'corrected' && outlet.excerpt === '110 kPa' && signature.label === 'Signature' && near(signature.box, mine, .004), `the server stored something else: ${JSON.stringify([outlet, signature])}`);
  await page.evaluate(() => window.mcpClient.show()); await viewReady();
  check(near(await shown(view, signature.id), signature.box, .004) && await pick(page, view, mine) === signature.id, 'the box on the rotated page is selected again after reopening');
  // The agent annotates while the person is typing: the save is refused, then goes through without losing either.
  await view.getByRole('textbox', { name: 'メモ' }).fill('Signed in ink');
  await page.evaluate(() => window.mcpClient.call('annotate', { documentId: window.mcpClient.documentId, pageNumber: 1, label: 'Late', box: { x: .1, y: .8, width: .1, height: .05 } }));
  const saveView = view.getByRole('button', { name: '保存', exact: false });
  await saveView.click(); await view.locator('.astra-editor-title').nth(2).waitFor();
  check(await view.getByRole('textbox', { name: 'メモ' }).inputValue() === 'Signed in ink', 'the unsaved note survives the conflict');
  await saveView.click(); await view.locator('.astra-editor-bar .is-primary:disabled:not(:has(b))').waitFor();
  const final = await list();
  check(final.length === 3 && final.find((item) => item.id === signature.id).note === 'Signed in ink', 'both the note and the late annotation are kept');
  await shot(page, 'mcp-view-saved');
  await page.evaluate(() => window.mcpClient.toView({ id: 'bye', method: 'ui/resource-teardown', params: { reason: 'test' } }));
  await page.waitForFunction(() => window.mcpClient.answered === 'bye');
  await page.evaluate(() => window.mcpClient.toView({ method: 'ui/notifications/tool-result', params: window.mcpClient.result }));
  await page.waitForTimeout(200);
  check(await view.locator('*').count() === 0, 'a closed view stops listening');

  // The same server and a client without MCP Apps.
  await page.goto(`${config.origin}/client.html?ui=0`);
  await page.evaluate(async () => { await window.mcpClient.connect(); await window.mcpClient.show(); });
  await page.locator('#result img').waitFor();
  check((await page.locator('#result').innerText()).includes('Page 1 of 1') && await page.locator('iframe').count() === 0, 'the fallback shows the page picture and text');
  check(await page.evaluate(() => !('structuredContent' in window.mcpClient.result) && !window.mcpClient.tools.some((tool) => tool._meta || tool.name === 'save_page_annotations')), 'a client without MCP Apps gets no view data');
  await shot(page, 'mcp-fallback');
  check(errors.length === 0, `browser errors: ${errors.join(' | ')}`);
  return { success: true, released };
}

let opened = false;
try {
  await readFile(join(root, 'dist-annotator/mcp-view.html')).catch(() => { throw new Error('Run "npm run build:annotator" first.'); });
  await mkdir(evidenceDirectory, { recursive: true });
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([600, 800]); sheet.setCropBox(30, 50, 520, 700); sheet.setRotation(degrees(90));
  sheet.drawText('Pump test record', { x: 100, y: 120, size: 22, font, rotate: degrees(90) });
  sheet.drawText('Outlet pressure 110 kPa', { x: 180, y: 120, size: 16, font, rotate: degrees(90) });
  await writeFile(join(temporaryDirectory, 'rotated.pdf'), await pdf.save());
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const flowPath = join(temporaryDirectory, 'flow.js');
  await writeFile(flowPath, browserFlow.toString().replace('__CONFIG__', JSON.stringify({ origin: `http://127.0.0.1:${server.address().port}`, evidence: evidenceDirectory })));
  await runCli('open', 'about:blank'); opened = true;
  assert.match(await runCli('run-code', '--filename', flowPath), /"success"\s*:\s*true/, 'The browser flow did not complete.');
  console.log('Embedded editor E2E passed: correct-save-reload, zoom/scroll/resize/DPR 2, conflicts and late suggestions, two editors and closing, keyboard, and the MCP Apps view and its fallback with Astra\'s MCP server.');
} finally {
  if (opened) await runCli('close').catch(() => {});
  for (const { child } of clients.values()) child.kill();
  await new Promise((done) => server.close(done));
  await rm(temporaryDirectory, { recursive: true, force: true });
}
