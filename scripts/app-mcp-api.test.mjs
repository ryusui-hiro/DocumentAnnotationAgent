import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('..', import.meta.url));

async function availablePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** fetch() does not let a caller set Host, so the rebinding check needs a plain request. */
const statusWithHost = (port, host) => new Promise((resolve, reject) => {
  const request = httpRequest({ host: '127.0.0.1', port, path: '/api/mcp', method: 'POST', headers: { Host: host, 'Content-Type': 'application/json' } }, (response) => { response.resume(); resolve(response.statusCode); });
  request.once('error', reject); request.end('{}');
});

test('an MCP client annotates a document that is open and shared in the app', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'astra-app-mcp-'));
  const port = await availablePort();
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), NODE_ENV: 'test', OPENAI_API_KEY: '', AZURE_OPENAI_API_KEY: '', CODEX_APP_SERVER_DISABLED: 'true', ANNOTATION_STUDIO_DATA_DIR: join(directory, 'state') },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (chunk) => { output = `${output}${chunk}`.slice(-4000); });
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`API did not start.\n${output}`);
      if (await fetch(`${base}/api/health`).then((response) => response.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const rpc = async (method, params) => (await (await post('/api/mcp', { jsonrpc: '2.0', id: 1, method, params }, { Accept: 'application/json, text/event-stream' })).json()).result;
    const tool = async (name, args = {}) => JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text);

    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'astra-annotator-app');
    const viewer = await post('/api/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } } });
    assert.match(viewer.headers.get('mcp-session-id'), /^ui-/);
    assert.equal((await post('/api/mcp', {}, { 'Mcp-Session-Id': 'ui-x', Origin: 'https://attacker.example' })).status, 403);
    assert.equal((await post('/api/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    assert.equal((await fetch(`${base}/api/mcp`)).status, 405);
    assert.equal((await post('/api/mcp', {}, { 'MCP-Protocol-Version': '1999-01-01' })).status, 400);
    assert.equal((await post('/api/mcp', {}, { Origin: 'https://attacker.example' })).status, 403);
    assert.equal(await statusWithHost(port, `attacker.example:${port}`), 403);

    const form = new FormData();
    form.append('file', new Blob([await readFile(join(root, 'public/fictional-termination-contract.pdf'))]), 'contract.pdf');
    const { documentId } = await (await fetch(`${base}/api/convert`, { method: 'POST', body: form })).json();
    assert.deepEqual(await tool('list_documents'), [], 'an open document stays private until it is shared');

    const sync = async (body) => (await post(`/api/documents/${documentId}/agent-share/sync`, body)).json();
    assert.equal((await sync({ cursor: 0, annotations: [] })).mcpUrl, `${base}/api/mcp`);
    assert.equal((await tool('list_documents'))[0].documentId, documentId);
    assert.ok((await tool('get_page_text', { documentId, pageNumber: 1 })).lines.length);
    await tool('annotate', { documentId, pageNumber: 1, label: 'Check', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }, needsReview: true });
    const { changes } = await sync({ cursor: 0, annotations: [] });
    assert.deepEqual([changes.length, changes[0].annotation.label, changes[0].annotation.needsReview], [1, 'Check', true]);

    await post(`/api/documents/${documentId}/agent-share/stop`, {});
    assert.deepEqual(await tool('list_documents'), []);
    assert.equal((await post('/api/documents/unknown/agent-share/sync', { cursor: 0, annotations: [] })).status, 410);
  } finally {
    if (child.exitCode === null) { const exited = new Promise((resolve) => child.once('exit', resolve)); child.kill('SIGTERM'); await exited; }
    await rm(directory, { recursive: true, force: true });
  }
});
