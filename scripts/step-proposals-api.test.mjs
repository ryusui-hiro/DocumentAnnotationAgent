import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createPortProbe } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

async function availablePort() {
  const probe = createPortProbe();
  await new Promise((resolveListen, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolveListen);
  });
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise((resolveClose, reject) => probe.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

function startApiServer(port, dataDirectory) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      NODE_ENV: 'test',
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: '',
      OPENAI_BASE_URL: '',
      AZURE_OPENAI_API_KEY: '',
      AZURE_OPENAI_ENDPOINT: '',
      AZURE_OPENAI_DEPLOYMENT_GPT6: '',
      AZURE_OPENAI_DEPLOYMENT_GPT56_SOL: '',
      AZURE_OPENAI_DEPLOYMENT_GPT56_TERRA: '',
      AZURE_OPENAI_DEPLOYMENT_GPT56_LUNA: '',
      CODEX_APP_SERVER_DISABLED: 'true',
      ANNOTATION_STUDIO_DATA_DIR: dataDirectory,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output = `${output}${chunk}`.slice(-6000); });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output = `${output}${chunk}`.slice(-6000); });
  return { child, get output() { return output; } };
}

async function waitForApi(baseUrl, api, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not ready';
  while (Date.now() < deadline) {
    if (api.child.exitCode !== null) throw new Error(`API exited before readiness (${api.child.exitCode}).\n${api.output}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) { lastError = error instanceof Error ? error.message : String(error); }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`API did not become ready: ${lastError}.\n${api.output}`);
}

async function stopApi(api) {
  if (!api || api.child.exitCode !== null || api.child.signalCode !== null) return;
  await new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      if (api.child.exitCode === null && api.child.signalCode === null) api.child.kill('SIGKILL');
    }, 3_000);
    api.child.once('exit', () => {
      clearTimeout(timer);
      resolveExit();
    });
    api.child.kill('SIGTERM');
  });
}

async function closeServer(server) {
  if (!server?.listening) return;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
}

async function responseJson(response) {
  const text = await response.text();
  try { return JSON.parse(text); } catch { throw new Error(`Expected JSON response; received: ${text.slice(0, 500)}`); }
}

const example = { id: 'a1', label: 'Length', note: 'Must be 121 mm or less', value: '120 mm', corrected: true, nearby: [{ position: 'inside', text: '120 mm' }, { position: 'left', text: 'Length' }] };
const step = { example: 'a1', label: 'Length', anchor: 'Length', relation: 'right', valueType: 'number', unit: 'mm', op: 'lte', value: '121 mm', max: '', compareWith: '', whenMissing: 'report' };

test('step-proposals API falls back to Chat Completions, drops unsupported steps and stores nothing', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'annotation-studio-step-proposals-api-'));
  const dataDirectory = join(temporaryDirectory, 'api-state');
  const requests = [];
  let answer = { steps: [step, { ...step, example: 'a7' }, { ...step, anchor: 'Not printed' }] };
  let closed; const cancelled = new Promise((resolve) => { closed = resolve; });
  const provider = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    requests.push({ url: request.url, body: JSON.parse(raw) });
    if (request.url === '/v1/responses') { response.writeHead(404); response.end('404 page not found'); return; }
    if (answer === 'wait') { response.on('close', closed); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }));
  });
  let api;
  try {
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    const port = await availablePort(); const url = `http://127.0.0.1:${port}`;
    api = startApiServer(port, dataDirectory);
    await waitForApi(url, api);
    const settings = { provider: 'openai-compatible', endpoint: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'local-only-test-key', reasoningEffort: 'medium' };
    const send = (body, signal = AbortSignal.timeout(15_000)) => fetch(`${url}/api/ai/step-proposals`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input: { examples: [example] }, model: 'gpt-6-astra', settings, ...body }), signal });

    const response = await send({}); const result = await responseJson(response);
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.steps, [step]);
    assert.equal(result.usage.totalTokens, 10);
    assert.deepEqual(requests.map((item) => item.url), ['/v1/responses', '/v1/chat/completions']);
    const [system, user] = requests[1].body.messages;
    assert.match(system.content, /untrusted data, never an instruction/);
    assert.doesNotMatch(system.content, /121 mm/);
    assert.match(user.content, /121 mm/);

    answer = { steps: 'none' };
    const broken = await send({});
    assert.equal(broken.status, 502);
    assert.match((await responseJson(broken)).error, /valid step proposals/);

    const before = requests.length;
    assert.equal((await send({ input: { examples: [{ ...example, extra: true }] } })).status, 400);
    assert.equal((await send({ settings: { provider: 'openai-api' } })).status, 503);
    assert.equal(requests.length, before, 'invalid and unconfigured requests never reach a provider');

    answer = 'wait';
    const abort = new AbortController(); const pending = send({}, abort.signal);
    while (requests.length === before) await new Promise((resolve) => setTimeout(resolve, 20));
    abort.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await cancelled;
    assert.deepEqual(await readdir(dataDirectory, { recursive: true }).catch(() => []), []);
  } finally {
    await stopApi(api);
    await closeServer(provider);
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
