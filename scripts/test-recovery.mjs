// Exercise the desktop recovery UI with isolated, controllable native replies. No disk or provider calls.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdir } from 'node:fs/promises';
const out = process.env.ASTRA_EVIDENCE ?? 'output/playwright/recovery';
await mkdir(out, { recursive: true });
const web = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const origin = web.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch(
    process.env.ASTRA_CHROMIUM ? { executablePath: process.env.ASTRA_CHROMIUM } : { channel: 'chrome' },
  );
  let statusFail = false,
    slot = null,
    readCount = 0,
    writes = 0,
    attempts = 0,
    version = 0,
    fail = false;
  const errors = [];
  const replace = (content) =>
    (slot = {
      content,
      meta: { bytes: Buffer.byteLength(content), version: String(++version), savedAtMs: Date.now(), damaged: false },
    });
  const page = await browser.newPage({ viewport: { width: 960, height: 680 } });
  page.setDefaultTimeout(11000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (
      (!['data:', 'blob:'].includes(url.protocol) && url.origin !== new URL(origin).origin) ||
      url.pathname.startsWith('/api/ai/')
    ) {
      errors.push('unexpected request');
      return route.abort();
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, models: [] } });
    return route.continue();
  });
  await page.exposeFunction('fakeRecovery', async (command, args) => {
    if (command === 'recovery_status') return statusFail ? { error: 'unavailable' } : { value: slot?.meta ?? null };

    if (command === 'recovery_read') {
      readCount++;
      return slot && args.version === slot.meta.version ? { value: slot.content } : { error: 'conflict' };
    }
    if (command === 'recovery_discard') {
      if (!slot || args.version !== slot.meta.version) return { error: 'conflict' };
      slot = null;
      return { value: null };
    }
    if (command === 'recovery_save') {
      attempts++;
      if (fail) return { error: 'unavailable' };
      if (args.expected !== (slot?.meta.version ?? null)) return { error: 'conflict' };
      writes++;
      return { value: replace(args.content).meta };
    }
    return { error: 'unknown' };
  });
  await page.addInitScript(() => {
    const callbacks = new Map();
    let nextId = 0;
    window.__destroyed = 0;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' },
      },
      transformCallback: (callback) => {
        callbacks.set(++nextId, callback);
        return nextId;
      },
      invoke: async (cmd, args) => {
        if (cmd === 'local_api_base_url') return location.origin;
        if (cmd === 'plugin:event|listen') {
          if (args.event === 'tauri://close-requested')
            window.__requestClose = () => callbacks.get(args.handler)({ event: args.event, id: args.handler, payload: null });
          return args.handler;
        }
        if (cmd === 'plugin:event|unlisten') return;
        if (cmd === 'plugin:window|destroy') {
          window.__destroyed++;
          return;
        }
        const res = await window.fakeRecovery(cmd, args);
        if (res.error) throw res.error;
        return res.value;
      },
    };
  });
  const id = (key) => page.getByTestId(key);
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.goto(origin);
    await page.locator('.ocr-language select').selectOption('ja');
    await page.locator('.ocr-bench-open').click();
    await id('bench-chart').waitFor();
  };
  const note = page.locator('.bn-note textarea').first();
  const opt = id('recovery-opt-in'),
    bar = id('bench-recovery');
  const saved = () => bar.getByText(/復元用コピーを保存済み/).waitFor();
  const latest = () => JSON.parse(slot.content).notes.at(-1).note;
  const shot = async (name) => {
    await page.locator('.bn-dialog').evaluate((d) => (d.scrollTop = 0));
    await page.waitForTimeout(160);
    await page.screenshot({ path: out + '/' + name + '.png' });
  };
  const file = { name: 'local-log.csv', mimeType: 'text/csv', buffer: Buffer.from('time_ms,angle_deg\n0,77\n300,85') };
  await open();
  await id('bench-file').setInputFiles(file);
  await opt.waitFor();
  assert.ok(!(await opt.isChecked()));
  await btn('この行にメモ').click();
  await note.fill('first draft');
  assert.equal(writes, 0);
  assert.equal(readCount, 0);
  await opt.click();
  await saved();
  assert.ok(await opt.isChecked());
  assert.equal(latest(), 'first draft');
  await note.fill('older');
  await note.fill('最終メモ');
  await saved();
  assert.equal(latest(), '最終メモ');
  assert.ok(!/data:image|blob:|apiKey|apiServerUrl/.test(slot.content));
  await shot('saved');
  assert.ok(await page.locator('.bn-dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  const before = writes;
  await open();
  await id('recovery-open').waitFor();
  assert.equal(readCount, 0, 'no automatic opening of saved data');
  await id('recovery-open').click();
  await note.waitFor();
  assert.equal(await note.inputValue(), '最終メモ');
  assert.equal(await opt.isChecked(), false);
  await opt.click();
  await btn('キャンセル').click();
  assert.equal(writes, before);
  await opt.click();
  await btn('置き換える').click();
  await saved();
  assert.equal(writes, before + 1);
  replace(slot.content);
  const another = slot.meta.version;
  // When another open instance replaces the file, re-focusing cannot show an old saved status.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await bar.getByRole('alert').waitFor();
  await note.fill('new draft');
  await bar.getByRole('alert').waitFor();
  assert.equal(slot.meta.version, another);
  assert.equal(latest(), '最終メモ');
  await shot('conflict');
  await btn('再試行').click();
  await btn('キャンセル').click();
  assert.equal(slot.meta.version, another);
  await btn('再試行').click();
  await btn('置き換える').click();
  await saved();
  assert.equal(latest(), 'new draft');
  fail = true;
  await note.fill('keep on retry');
  await bar.getByRole('alert').waitFor();
  const count = attempts;
  await page.waitForTimeout(1600);
  assert.equal(attempts, count);
  fail = false;
  await btn('再試行').click();
  await saved();
  assert.equal(latest(), 'keep on retry');
  await page.waitForFunction(() => !!window.__requestClose);
  const requestClose = () =>
    page.evaluate(async () => {
      await window.__requestClose();
      return window.__destroyed;
    });

  await note.fill('saved by close');
  assert.equal(await requestClose(), 1);
  assert.equal(latest(), 'saved by close');

  fail = true;
  await note.fill('failed close');
  assert.equal(await requestClose(), 1, 'a failed save must keep the window open');
  await bar.getByRole('alert').waitFor();
  assert.equal(await requestClose(), 2, 'the next close must not trap the user');

  fail = false;
  await btn('再試行').click();
  await saved();
  assert.equal(latest(), 'failed close');

  await note.fill('closing');
  await page.locator('.bn-back').click();
  await page.locator('.ocr-bench-open').click();
  await saved();
  assert.equal(latest(), 'closing');
  await btn('ロボット把持（UCI）').click();
  await page.locator('.bn-discard').click();
  await page
    .locator('.bn-series')
    .getByText(/LP1 #19/)
    .first()
    .waitFor();
  await id('recovery-delete').click();
  await btn('キャンセル').click();
  assert.ok(slot);
  await id('recovery-delete').click();
  await page.locator('.bn-discard').click();
  await id('recovery-delete').waitFor({ state: 'hidden' });
  assert.equal(slot, null);

  // Retry after a failed delete must not opt in or write.
  replace('{}');
  await open();
  await id('bench-file').setInputFiles(file);
  await opt.waitFor();
  await id('recovery-delete').waitFor();
  slot = null; // Another instance deletes the copy after our status check.
  const beforeRetry = attempts;
  await id('recovery-delete').click();
  await page.locator('.bn-discard').click();
  await bar.getByRole('alert').waitFor();
  await btn('再試行').click();
  await bar.getByRole('alert').waitFor({ state: 'hidden' });
  await page.waitForTimeout(1000); // Longer than the 750 ms autosave delay.
  assert.equal(await opt.isChecked(), false, 'retry must not opt in');
  assert.equal(attempts, beforeRetry, 'retry must not write');
  assert.equal(slot, null);

  // A successful status check on reopen clears the earlier status error.
  replace('{}');
  statusFail = true;
  await open();
  await bar.getByRole('alert').waitFor();
  statusFail = false;
  await page.locator('.bn-back').click();
  await page.locator('.ocr-bench-open').click();
  await id('recovery-open').waitFor();
  await bar.getByRole('alert').waitFor({ state: 'hidden' });
  assert.equal(attempts, beforeRetry);

  assert.deepEqual(errors, []);

  console.log('Native bridge UI passed', { writes, attempts, readCount });
} finally {
  await browser?.close();
  await web.close();
}
