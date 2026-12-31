import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NODE_VERSION, desktopTarget, verifiedNodeArchive } from './prepare-tauri-runtime.mjs';

const spec = desktopTarget('x86_64-apple-darwin');
const payload = Buffer.from('fake node archive');
const sums = `${createHash('sha256').update(payload).digest('hex')}  ${spec.archive}\n`;
const networkError = (code) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

// Steps: Error = reject, number = HTTP status, function = computed step, otherwise = 200 body.
// The last step repeats.
async function setup(t, { checksums = [sums], archives = [payload], ...options } = {}) {
  const cacheDirectory = await mkdtemp(join(tmpdir(), 'annotation-studio-download-test-'));
  t.after(() => rm(cacheDirectory, { recursive: true, force: true }));
  const calls = { checksum: 0, archive: 0 };
  const waits = [];
  const fetchImpl = async (url, init) => {
    assert.ok(url.startsWith(`https://nodejs.org/dist/${NODE_VERSION}/`));
    assert.ok(init.signal instanceof AbortSignal);
    const kind = url.endsWith('/SHASUMS256.txt') ? 'checksum' : 'archive';
    const steps = kind === 'checksum' ? checksums : archives;
    const step = steps[Math.min(calls[kind], steps.length - 1)];
    calls[kind] += 1;
    const value = typeof step === 'function' ? await step(cacheDirectory) : step;
    if (value instanceof Error) throw value;
    if (value instanceof Response) return value;
    return typeof value === 'number' ? new Response('error', { status: value }) : new Response(value);
  };
  const run = () => verifiedNodeArchive(spec, {
    cacheDirectory, fetchImpl, sleep: async (ms) => { waits.push(ms); }, ...options,
  });
  return { run, calls, waits, cacheDirectory, archivePath: join(cacheDirectory, spec.archive) };
}

test('retries transient checksum and archive failures', async (t) => {
  const s = await setup(t, {
    checksums: [networkError('UND_ERR_CONNECT_TIMEOUT'), 503, sums],
    archives: [new DOMException('timed out', 'TimeoutError'), 429, payload],
  });
  assert.deepEqual(await readFile(await s.run()), payload);
  assert.deepEqual(s.calls, { checksum: 3, archive: 3 });
  assert.deepEqual(s.waits, [1_000, 2_000, 1_000, 2_000]);
});

test('restarts the whole archive after a partial body', async (t) => {
  const interrupted = () => {
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        if (sent) controller.error(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }));
        else controller.enqueue(payload.subarray(0, 4));
        sent = true;
      },
    }));
  };
  const s = await setup(t, { archives: [interrupted, payload] });
  assert.deepEqual(await readFile(await s.run()), payload);
  assert.equal(s.calls.archive, 2);
});

test('recovers from a real socket interruption with the built-in fetch', async (t) => {
  let archiveCalls = 0;
  const server = createServer((request, response) => {
    if (request.url.endsWith('/SHASUMS256.txt')) return response.end(sums);
    archiveCalls += 1;
    if (archiveCalls > 1) return response.end(payload);
    response.writeHead(200, { 'content-length': payload.length });
    return response.write(payload.subarray(0, 4), () => response.destroy());
  });
  await new Promise((ready, reject) => server.once('error', reject).listen(0, '127.0.0.1', ready));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const s = await setup(t, { fetchImpl: (url, init) => fetch(`${origin}${new URL(url).pathname}`, init) });
  assert.deepEqual(await readFile(await s.run()), payload);
  assert.equal(archiveCalls, 2);
});

test('stops at the attempt limit and reports the network cause', async (t) => {
  const s = await setup(t, { checksums: [networkError('ECONNRESET')] });
  await assert.rejects(s.run(), /attempt 4\/4: .*SHASUMS256\.txt.*\[ECONNRESET\]/);
  assert.deepEqual(s.calls, { checksum: 4, archive: 0 });
  assert.deepEqual(s.waits, [1_000, 2_000, 4_000]);
});

test('stops at the elapsed-time limit', async (t) => {
  let clock = 0;
  const s = await setup(t, {
    checksums: [() => { clock += 250; return networkError('ETIMEDOUT'); }],
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    attempts: 10,
    totalMs: 2_000,
  });
  await assert.rejects(s.run(), /attempt 2\/10/);
  assert.equal(s.calls.checksum, 2);
});

test('does not retry 404 or certificate errors', async (t) => {
  for (const failure of [404, networkError('CERT_HAS_EXPIRED')]) {
    const s = await setup(t, { archives: [failure] });
    await assert.rejects(s.run(), /attempt 1\/4/);
    assert.equal(s.calls.archive, 1);
    assert.deepEqual(s.waits, []);
  }
});

test('does not retry a missing checksum entry', async (t) => {
  const s = await setup(t, { checksums: ['no matching entry\n'] });
  await assert.rejects(s.run(), /has no checksum entry/);
  assert.deepEqual(s.calls, { checksum: 1, archive: 0 });
});

test('does not retry corruption and removes the bad archive', async (t) => {
  const s = await setup(t, { archives: ['corrupt'] });
  await assert.rejects(s.run(), /SHA-256 verification failed/);
  assert.equal(s.calls.archive, 1);
  await assert.rejects(access(s.archivePath), { code: 'ENOENT' });
});

test('does not retry disk errors', async (t) => {
  const s = await setup(t, {
    archives: [async (directory) => { await rm(directory, { recursive: true }); return payload; }],
  });
  await assert.rejects(s.run(), (error) => error.cause?.code === 'ENOENT');
  assert.equal(s.calls.archive, 1);
  assert.deepEqual(s.waits, []);
});

test('reuses a cached archive only when its checksum matches', async (t) => {
  const s = await setup(t);
  await writeFile(s.archivePath, 'stale');
  await s.run();
  await s.run();
  assert.deepEqual(s.calls, { checksum: 2, archive: 1 });
});
