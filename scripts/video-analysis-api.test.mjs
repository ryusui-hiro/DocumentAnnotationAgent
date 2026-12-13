import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSampleClip } from '../src/videoSample.ts';
import { startFakeAstraVideoServer } from './fake-astra-video.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

async function availablePort() {
  const probe = createServer();
  await new Promise((resolveListen, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

test('the video analysis API runs the sample end to end against a fake GPT-6.3-Astra', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'annotation-studio-video-api-'));
  const fake = await startFakeAstraVideoServer();
  const port = await availablePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: root,
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'test',
      AI_PROVIDER: 'openai', OPENAI_API_KEY: '', OPENAI_BASE_URL: '', AZURE_OPENAI_API_KEY: '', AZURE_OPENAI_ENDPOINT: '',
      CODEX_APP_SERVER_DISABLED: 'true', ANNOTATION_STUDIO_DATA_DIR: join(directory, 'api-state'),
    },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output = `${output}${chunk}`.slice(-4_000); });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output = `${output}${chunk}`.slice(-4_000); });
  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 20_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`API exited before readiness (${child.exitCode}).\n${output}`);
      try { if ((await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(800) })).ok) { ready = true; break; } } catch { /* starting */ }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    assert.equal(ready, true, `API did not become ready.\n${output}`);

    const clip = createSampleClip();
    const tinyJpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';
    const body = {
      videoId: 'sample-video', instruction: 'Find the veteran movements at this station and explain them.',
      track: clip.track, frames: [{ t: 2, imageDataUrl: tinyJpeg }, { t: 15, imageDataUrl: tinyJpeg }],
      clip: { dataUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb20=' },
      model: 'gpt-6.3-astra',
      settings: { provider: 'openai-compatible', endpoint: `http://127.0.0.1:${fake.port}/v1`, apiKey: 'test-key', reasoningEffort: 'medium' },
    };
    const post = (payload) => fetch(`${baseUrl}/api/ai/video-analysis`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });

    const response = await post(body);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.provider, 'openai-compatible');
    assert.equal(result.model, 'gpt-6.3-astra');
    assert.equal(result.videoInput, 'clip');
    assert.equal(result.segments.length, 6);
    assert.deepEqual(result.segments.map((segment) => segment.detail.assessment), ['veteran', 'veteran', 'veteran', 'novice', 'novice', 'novice']);
    assert.ok(result.segments.every((segment) => segment.detail.rationale.every((item) => item.evidence.every((evidence) => evidence.verified === true))), 'fake model cited measured values');
    assert.ok(result.segments[3].detail.rationale.some((item) => item.aspect === 'safety' && /stoop/i.test(item.claim)));
    assert.match(result.warnings.join(' '), /Fake GPT-6\.3-Astra: clip and 2 frames/);
    assert.equal(fake.requests.length, 1);
    assert.deepEqual(fake.requests[0].parts.slice(0, 2), ['input_text', 'input_video_reference']);
    assert.deepEqual(fake.requests[0].tools, ['video_read']);
    assert.equal(fake.requests[0].schemaName, 'video_veteran_segments');
    assert.equal(fake.files.size, 1, 'the clip went through the Files API');
    assert.ok([...fake.files.values()].every((file) => file.deleted && file.purpose === 'user_data' && file.type === 'video/mp4'), 'and was deleted after the run');

    // A model without video support gets frames only: no upload, no video_read.
    const framesOnly = await (await post({ ...body, model: 'gpt-6-astra' })).json();
    assert.equal(framesOnly.videoInput, 'frames');
    assert.equal(framesOnly.segments.length, 6);
    assert.match(framesOnly.warnings[0], /gpt-6-astra does not accept video/);
    assert.ok(!fake.requests[1].parts.includes('input_video_reference'));
    assert.deepEqual(fake.requests[1].tools, []);
    assert.equal(fake.files.size, 1);

    // Measure-only needs no provider at all.
    const measured = await post({ ...body, measureOnly: true, settings: { provider: 'codex-app-server' } });
    const measuredResult = await measured.json();
    assert.equal(measured.status, 200, JSON.stringify(measuredResult));
    assert.equal(measuredResult.provider, 'local-measurement');
    assert.equal(fake.requests.length, 2, 'measure-only made no model request');

    const invalid = await post({ ...body, frames: [{ t: 1, imageDataUrl: 'https://example.com/x.jpg' }] });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /frames\.0\.imageDataUrl/);
    const missingId = await post({ ...body, videoId: undefined });
    assert.equal(missingId.status, 400);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((resolveExit) => child.once('exit', resolveExit)), new Promise((resolveTimeout) => setTimeout(resolveTimeout, 3_000))]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    fake.server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
