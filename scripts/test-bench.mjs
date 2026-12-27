// Exercise the real app shell, CSV import, source link, local exports and return
// from a robot tool. No provider is contacted. Run after npm run build.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const out = 'output/fieldbook';
await mkdir(out, { recursive: true });
const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
const origin = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch(
    process.env.ASTRA_CHROMIUM ? { executablePath: process.env.ASTRA_CHROMIUM } : { channel: 'chrome' },
  );
  const page = await browser.newPage({ viewport: { width: 1400, height: 880 } });
  page.setDefaultTimeout(8500);
  const error = [];
  const frameRequests = [];
  const frameReview = {
    observations: '静止画で手先の位置が異なります。',
    uncertainty: '静止画の間の動きは不明です。',
    provider: 'codex-app-server',
    model: 'fixture-model',
    usage: { inputTokens: 10, outputTokens: 5, reasoningTokens: 0, cachedInputTokens: 0, totalTokens: 15 },
  };
  page.on('pageerror', (e) => error.push(e.message));
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = { invoke: async () => location.origin };
  });
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (!['blob:', 'data:'].includes(u.protocol) && u.origin !== new URL(origin).origin) {
      error.push('External request');
      return r.abort();
    }
    if (u.pathname === '/api/ai/bench-frames' && r.request().method() === 'POST') {
      frameRequests.push(r.request().postDataJSON());
      const data = frameRequests.at(-1);
      if (data.joint) {
        const points = [
          { x: 0.25, y: 0.5 },
          { x: 0.5, y: 0.5 },
          { x: 0.5, y: 0.25 },
        ];
        return r.fulfill({ json: { ...frameReview, proposals: data.frames.map((_, i) => ({ points: i === 2 ? null : points })) } });
      }
      return r.fulfill({ json: frameReview });
    }
    if (u.pathname.startsWith('/api/ai/')) {
      error.push('Unexpected AI request');
      return r.abort();
    }
    if (u.pathname === '/api/codex/models') return r.fulfill({ json: { models: [] } });
    if (u.pathname === '/api/health') return r.fulfill({ json: { ok: true } });
    return r.continue();
  });
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const shot = async (name) => {
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(out, name + '.png') });
  };
  const save = async (selector, name) => {
    const [file] = await Promise.all([page.waitForEvent('download'), selector.click()]);
    await file.saveAs(join(out, name));
    return readFile(join(out, name), 'utf8');
  };
  const input = page.getByTestId('bench-file');
  const csv = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  const importFile = async (button, file) => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
    await chooser.setFiles(file);
  };
  await page.goto(origin);
  await page.locator('.ocr-language select').selectOption('ja');
  await shot('home');
  await page.locator('.ef-trigger').click();
  await page.locator('.ef-preset select').selectOption('motor');
  await page.locator('.ef-preset button').click();
  assert.ok((await page.locator('.ef-rows li').count()) >= 8);
  await shot('fields');
  await btn('文書に適用').click();
  await page.locator('.ocr-bench-open').click();
  await page.getByTestId('bench-chart').waitFor();
  assert.equal(await page.locator('.bn-event').count(), 3);
  assert.ok((await page.locator('.bn-stats').innerText()).includes('920'));
  await shot('bench');
  await page.locator('.bn-video summary').click();
  await page.locator('.bn-video input[type=file]').setInputFiles('public/demos/video-veteran-sample.mp4');
  await btn('5行目と合わせる').click();
  await page.locator('.bn-event').last().click();
  await btn('動画を移動').click();
  await page.waitForFunction(() => {
    const video = document.querySelector('.bn-video video');
    return video.paused && !video.seeking && Math.abs(video.currentTime - 0.22) < 0.02;
  });
  await page.locator('.bn-event').first().click();
  await btn('最寄りの測定点へ').click();
  await btn('13行目と合わせる').waitFor();
  await shot('video');
  await page.getByTestId('frame-preview').click();
  await page.getByTestId('frame-send').waitFor();
  const stills = await page
    .locator('.bn-video .bn-stills figure')
    .evaluateAll((figures) =>
      figures.map((figure) => ({
        t: parseFloat(figure.querySelector('figcaption').textContent),
        src: figure.querySelector('img').src,
      })),
    );
  assert.ok(stills.length >= 1 && stills.length <= 3);
  assert.ok(
    stills.every(({ src, t }, i) => src.startsWith('data:image/jpeg;base64,') && Number.isFinite(t) && (!i || t > stills[i - 1].t)),
  );
  await shot('frame-preview');
  assert.equal(frameRequests.length, 0, 'preview and alignment must stay local');
  await page.getByTestId('frame-send').click();
  await page.getByTestId('frame-add').waitFor();
  assert.equal(frameRequests.length, 1);
  const [request] = frameRequests;
  assert.deepEqual(Object.keys(request).sort(), ['center', 'frames', 'language']);
  assert.equal(request.language, 'ja');
  assert.ok(Math.abs(request.center - 0.22) < 0.001);
  assert.equal(request.frames.length, stills.length);
  request.frames.forEach((frame, i) => {
    assert.deepEqual(Object.keys(frame).sort(), ['imageDataUrl', 't']);
    assert.equal(frame.t, stills[i].t);
    assert.ok(frame.imageDataUrl === stills[i].src, 'only the exact previewed stills may be sent');
  });
  assert.equal(await page.locator('.bn-note').count(), 0, 'review must not add a note automatically');
  await page.getByTestId('frame-add').click();
  await page.locator('.bn-note textarea').waitFor();
  assert.equal(await page.locator('.bn-note select').inputValue(), 'unclear');
  assert.match(await page.locator('.bn-note .bn-link').innerText(), /^L13\b/);
  assert.ok(await page.getByTestId('frame-add').isDisabled());
  await page.locator('.bn-video summary').click();
  await page.locator('.bn-event').last().click();
  await btn('この行にメモ').click();
  await page.locator('.bn-note textarea').first().fill('要再確認');
  await shot('note');
  const snapshot = JSON.parse(await save(page.locator('.bn-header button[title]'), 'trial.json'));
  assert.equal(snapshot.notes.length, 2);
  const [ai, manual] = snapshot.notes;
  assert.deepEqual([ai.trial, ai.key, ai.start, ai.end, ai.label], [1, 'current_mA', 11, 11, 'unclear']);
  assert.match(ai.note, /Codex CLI · fixture-model/);
  assert.ok(ai.note.includes(frameReview.observations) && ai.note.includes(frameReview.uncertainty));
  assert.ok(!JSON.stringify(snapshot).includes('data:image/jpeg;base64,'));
  assert.equal(manual.note, '要再確認');
  const intervals = await save(
    page.locator('.bn-stack aside button.bn-link,aside.bn-stack .bn-card:last-child .bn-link').last(),
    'intervals.csv',
  );
  assert.match(intervals, /要再確認/);
  assert.match(intervals, /"gap"/);
  await btn('ロボット把持（UCI）').click();
  await page
    .locator('.bn-series')
    .getByText(/LP1 #19/)
    .first()
    .waitFor();
  await shot('uci');
  assert.match(await page.locator('.bn-stats').innerText(), /79/);
  await input.setInputFiles(join(out, 'trial.json'));
  await page.locator('.bn-note textarea').nth(1).waitFor();
  assert.equal(await page.locator('.bn-note textarea').first().inputValue(), '要再確認');
  assert.equal(await page.locator('.bn-note textarea').nth(1).inputValue(), ai.note);
  await page.locator('.bench-report-trigger').click();
  const md = await save(page.locator('.bench-report footer button').first(), 'local.md');
  assert.match(md, /要再確認/);
  await page.locator('.bench-report header button').click();
  await btn('ロボットツール').click();
  await shot('tools');
  assert.ok(
    await page.locator('[data-robot-tool="trace"]').evaluate((el) => el.scrollWidth <= el.clientWidth + 2 && el.clientHeight > 60),
  );
  await page.locator('[data-robot-tool="trace"]').click();
  await page.locator('.astra-tool-back').click();
  await page.locator('.astra-tool-view').waitFor({ state: 'hidden' });
  await page.locator('.bn-header nav button').first().click();
  await input.setInputFiles(csv('motorA.csv', 'time_s,current_A,rpm\n0,0.15,800\n0.2,0.45,950'));
  await page.getByText('motorA.csv', { exact: true }).first().waitFor();
  await importFile(btn('比較用CSVを追加'), csv('motorB.csv', 'time_ms,current_mA,rpm\n0,180,900\n200,300,1000'));
  await page.getByText('motorB.csv', { exact: true }).first().waitFor();
  await page.getByTestId('bound-max').fill('400');
  await btn('範囲を適用').click();
  await page.locator('.bn-series button').first().click();
  assert.equal(await page.locator('.bn-event').count(), 1);
  await page.setViewportSize({ width: 960, height: 680 });
  await shot('small');
  assert.ok(await page.locator('.bn-dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await page.locator('.bn-back').click();
  await page.locator('.ocr-bench-open').click();
  await page.getByText('motorA.csv', { exact: true }).first().waitFor();
  await page.locator('.bench-report-trigger').click();
  await page.keyboard.press('Escape');
  await page.locator('.bench-report').waitFor({ state: 'hidden' });
  assert.ok(await page.locator('.bn-dialog').isVisible());
  await page.locator('.bn-back').click();
  await page
    .getByTestId('document-file-input')
    .setInputFiles([csv('first.csv', 'time_s,rpm\n0,100'), csv('second.csv', 'time_s,rpm\n0,200')]);
  await page.locator('.bn-discard').click();
  await page.getByText('first.csv', { exact: true }).waitFor();
  await page.getByText('second.csv', { exact: true }).waitFor();
  await page.locator('.bn-back').click();
  await page.getByTestId('document-file-input').setInputFiles(csv('bad.csv', 'time_s,rpm\n0,100\n0,101'));
  await page
    .locator('.bn-message')
    .filter({ hasText: /Line 3|3行/ })
    .waitFor();
  assert.ok(await page.getByText('second.csv', { exact: true }).isVisible());
  assert.equal(frameRequests.length, 1, 'reopening a notebook must not resend frames');
  await page.locator('.bn-back').click();
  await page.setViewportSize({ width: 1360, height: 910 });
  const id = (key) => page.getByTestId(key);
  await id('load-video-demo').click();
  await id('video-player').evaluate(async (v) => {
    if (v.readyState < 2) await new Promise((ok) => v.addEventListener('loadeddata', ok, { once: true }));
    v.currentTime = 1.5;
    await new Promise((ok) => v.addEventListener('seeked', ok, { once: true }));
  });
  await id('pose-launch').click();
  await id('pose-goal').fill('105');
  await id('pose-band').fill('6');
  assert.equal(await id('pose-joint').inputValue(), 'rightElbow');
  await id('pose-worst').click();
  await shot('posture');
  const trackCsv = await save(id('pose-csv'), 'elbow.csv');
  assert.ok(trackCsv.split('\n').length > 200);
  assert.equal(frameRequests.length, 1, 'local track analysis must be offline');
  await id('pose-joint').selectOption('gripper');
  await id('pose-goal').fill('95');
  await id('pose-band').fill('5');
  await id('pose-send').click();
  await id('pose-proposals').waitFor();
  assert.equal(frameRequests.length, 2);
  assert.equal(frameRequests[1].joint, 'gripper');
  assert.deepEqual(
    frameRequests[1].frames.map((f) => f.t),
    [1.2, 1.5, 1.8],
  );
  assert.ok((await id('pose-stats').innerText()).includes('2 / 3'));
  await id('pose-sensitive').waitFor();
  await page.locator('.ps-editor + .ps-row button').nth(2).click();
  const box = await id('pose-points').boundingBox();
  await id('pose-points').click({ position: { x: box.width * 0.55, y: box.height * 0.22 } });
  const result = await save(id('pose-csv'), 'revised.csv');
  const [headers, first, second, missing] = result
    .trim()
    .split(/\r?\n/)
    .map((row) => row.split(','));
  assert.equal(first[headers.indexOf('source_corrected')], '1');
  assert.equal(second[headers.indexOf('angle_deg')], '90');
  assert.equal(missing[headers.indexOf('angle_deg')], '');
  await id('pose-open').click();
  await page.locator('.bn-note textarea').waitFor();
  assert.match(await page.locator('.bn-note textarea').inputValue(), /RMSE/);
  assert.ok(await page.locator('.bn-state').isVisible());
  await page.locator('.bn-back').click();
  await page.setViewportSize({ width: 960, height: 680 });
  assert.ok(await page.locator('.ps-dialog').evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await page.locator('.ps-previews button').last().click();
  await id('pose-points').click();
  assert.ok(await id('pose-open').isDisabled());
  await page.keyboard.press('Escape');
  await page.locator('.ps-warn').waitFor();
  await page.locator('.ps-warn button').first().click();
  assert.ok(await id('pose-points').isVisible());
  assert.equal(frameRequests.length, 2);
  assert.deepEqual(error, []);
  console.log('Bench E2E passed');
} finally {
  await browser?.close();
  await server.close();
}
