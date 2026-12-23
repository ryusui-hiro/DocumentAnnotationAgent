import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import type { PreviewReport } from 'document-svg';
import express from 'express';
import { MCP_UI_EXTENSION, MCP_UI_MIME } from '../src/embed/mcpProtocol';
import { parseSession, saveRequest, type AnnotationSession, type SaveRequest, type SaveResult } from '../src/embed/session';
import { annotationView, SAVE_TOOL, VIEW_URI } from './mcp/annotationView';
import { AppDocumentShares, type AgentSyncRequest } from './mcp/appDocuments';
import { createSharedDocumentTools, type DocumentSource, type OpenDocument } from './mcp/documentTools';
import { createMcpHttpHandler } from './mcp/http';
import { createMcpServer, type McpClient } from './mcp/protocol';
import { PagedDocumentAdapter } from './documentAdapter';

const page = (y: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><script>alert(1)</script><text x="60" y="${y}" font-size="14">Outlet 110 kPa</text></svg>`;
const report = (svg: string) => ({ sourceFormat: 'pdf', pageCount: 1, warnings: [], pages: [{ number: 1, widthPoints: 600, heightPoints: 800, svg, warnings: [], warningCount: 0 }] }) as unknown as PreviewReport;
const uiCapabilities = { extensions: { [MCP_UI_EXTENSION]: { mimeTypes: [MCP_UI_MIME] } } };

function local(svg = page(100), id = 'doc'): OpenDocument {
  const pages = new PagedDocumentAdapter('record.pdf', report(svg), id);
  return { id, fileName: 'record.pdf', extension: '.pdf', sourceHash: 'a'.repeat(64), report: pages.report, pages, annotations: { list: () => pages.listAnnotations(), add: (record) => pages.annotate(record), remove: (item) => pages.removeAnnotation(item) } };
}

async function connect(source: DocumentSource, { capabilities = uiCapabilities as object, built = true } = {}) {
  const file = pathToFileURL(join(await mkdtemp(join(tmpdir(), 'astra-view-')), 'mcp-view.html'));
  if (built) await writeFile(file, '<!doctype html><title>view</title>');
  const server = createMcpServer({ name: 'astra', version: 'test' }, createSharedDocumentTools(source), annotationView(file));
  const client: McpClient = { showsUi: false };
  const rpc = async (method: string, params: object = {}) => await server.handle({ jsonrpc: '2.0', id: 1, method, params }, client) as { result: any; error?: { code: number; message: string } };
  const initialized = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities })).result;
  const call = async (name: string, args: object = {}) => (await rpc('tools/call', { name, arguments: args })).result;
  const open = async (documentId = 'doc') => parseSession((await call('render_page', { documentId, pageNumber: 1, width: 200 })).structuredContent.session);
  const save = async (request: SaveRequest) => (await call(SAVE_TOOL, request)).structuredContent as SaveResult;
  return { server, rpc, call, open, save, initialized };
}
const one = (document: OpenDocument): DocumentSource => ({ get: () => document, list: () => [document] });
const change = (session: AnnotationSession, id: string, patch: object, requestId = 'r1') => {
  const item = session.annotations.find((candidate) => candidate.id === id)!;
  return saveRequest(session, { [id]: { annotation: { ...item, ...patch, editedByHuman: true }, base: item } }, requestId);
};

test('a client that shows MCP Apps gets the view, its resource and a tool the model does not see', async () => {
  const { rpc, call, initialized } = await connect(one(local()));
  assert.deepEqual(initialized.capabilities, { tools: { listChanged: false }, resources: { listChanged: false } });
  const tools = (await rpc('tools/list')).result.tools as Array<{ name: string; _meta?: { ui: object } }>;
  assert.deepEqual(tools.filter((tool) => tool._meta).map((tool) => [tool.name, tool._meta!.ui]), [['render_page', { resourceUri: VIEW_URI }], [SAVE_TOOL, { visibility: ['app'] }]]);
  assert.deepEqual((await rpc('resources/list')).result.resources.map((item: { uri: string; mimeType: string }) => [item.uri, item.mimeType]), [[VIEW_URI, 'text/html;profile=mcp-app']]);
  const [content] = (await rpc('resources/read', { uri: VIEW_URI })).result.contents;
  assert.deepEqual([content.uri, content.mimeType, content.text], [VIEW_URI, 'text/html;profile=mcp-app', '<!doctype html><title>view</title>']);
  assert.equal((await rpc('resources/read', { uri: 'file:///etc/passwd' })).error!.code, -32002);
  const result = await call('render_page', { documentId: 'doc', pageNumber: 1 });
  assert.deepEqual(result.content.map((item: { type: string }) => item.type), ['image', 'text']);
  assert.equal(result.structuredContent.saveTool, SAVE_TOOL);
  assert.match(result.structuredContent.session.image, /^data:image\/png;base64,/);
  assert.ok(!JSON.stringify(result.structuredContent).includes('<svg'), 'the document SVG is not sent to the view');
});

test('a client without MCP Apps sees no trace of the view', async () => {
  const { rpc, call, initialized } = await connect(one(local()), { capabilities: {} });
  assert.deepEqual(initialized.capabilities, { tools: { listChanged: false } });
  const tools = (await rpc('tools/list')).result.tools as Array<{ name: string }>;
  assert.ok(!tools.some((tool) => tool.name === SAVE_TOOL || '_meta' in tool));
  assert.deepEqual(Object.keys(await call('render_page', { documentId: 'doc', pageNumber: 1 })), ['content']);
  assert.equal((await rpc('tools/call', { name: SAVE_TOOL, arguments: {} })).error!.code, -32602);
  assert.equal((await rpc('resources/list')).error!.code, -32601);
});

test('without a build the page is still returned, with the reason the view is missing', async () => {
  const { rpc, call } = await connect(one(local()), { built: false });
  assert.ok(!((await rpc('tools/list')).result.tools as object[]).some((tool) => '_meta' in tool));
  const result = await call('render_page', { documentId: 'doc', pageNumber: 1 });
  assert.equal(result.structuredContent, undefined);
  assert.equal(result.content[0].type, 'image');
  assert.match(result.content.at(-1).text, /not built.*build:annotator/);
  assert.match((await rpc('resources/read', { uri: VIEW_URI })).error!.message, /not built/);
});

test('a correction is saved once, survives reopening and cannot be undone by the agent or an old save', async () => {
  const document = local(); const { call, open, save } = await connect(one(document));
  const { id } = JSON.parse((await call('annotate', { documentId: 'doc', pageNumber: 1, label: 'Outlet', text: '110 kPa', needsReview: true })).content[0].text).created;
  const first = await open();
  const request = change(first, id, { label: 'Outlet pressure', uncertain: false });
  const saved = await save(request);
  assert.equal(saved.status, 'saved');
  assert.deepEqual(await save(request), saved, 'a repeated request changes nothing');
  const again = await open();
  assert.deepEqual([again.annotations.length, again.annotations[0]!.label, again.annotations[0]!.editedByHuman, again.annotations[0]!.extractedText], [1, 'Outlet pressure', true, '110 kPa']);
  const [record] = document.annotations.list();
  assert.equal(record!.status, 'corrected');
  assert.ok(record!.target.kind === 'page' && record!.target.textAnchor, 'an unmoved box keeps its text anchor');
  const late = await save(change(first, id, { label: 'Old' }, 'r2'));
  assert.ok(late.status === 'conflict' && late.session.image.startsWith('data:image/png') && late.session.annotations[0]!.label === 'Outlet pressure');
  assert.equal((await call('remove_annotation', { documentId: 'doc', annotationId: id })).isError, true);
  await call('annotate', { documentId: 'doc', pageNumber: 1, label: 'Late suggestion', box: { x: 0, y: 0, width: 0.1, height: 0.1 } });
  assert.equal((await save(change(again, id, { note: 'x' }, 'r3'))).status, 'conflict', 'an agent change also moves the revision');
});

test('a save meant for another layout of the same file is refused', async () => {
  const a = local(); const b = local(page(160)); let current = a;
  const { call, open, save } = await connect({ get: () => current, list: () => [current] });
  await call('annotate', { documentId: 'doc', pageNumber: 1, label: 'Outlet', text: '110 kPa' });
  const session = await open(); current = b;
  assert.deepEqual(await save(change(session, session.annotations[0]!.id, { note: 'x' })), { status: 'rejected', reason: 'different_layout' });
  assert.deepEqual(b.annotations.list(), []);
});

test('in the app, the view changes only what an agent added, and the change stays the agent’s until confirmed there', async () => {
  const shares = new AppDocumentShares(() => true); const app = { id: 'doc', fileName: 'record.pdf', sourceHash: 'a'.repeat(64), report: report(page(100)) };
  const block = { pageNumber: 1, bbox: { x: 0.1, y: 0.5, width: 0.2, height: 0.1 }, note: '', excerpt: '', needsReview: false };
  const annotations: AgentSyncRequest['annotations'] = [{ ...block, id: 'manual-1', label: 'Mine', editedByHuman: true, source: 'manual' }, { ...block, id: 'mcp-1', label: 'Agent', needsReview: true, editedByHuman: false, source: 'ai' }];
  shares.sync(app, { cursor: 0, annotations });
  const { open, save, server } = await connect(shares);
  const session = await open();
  assert.deepEqual(session.annotations.map((item) => Boolean(item.locked)), [true, false]);
  assert.deepEqual(await save(change(session, 'manual-1', { label: 'Theirs' })), { status: 'rejected', reason: 'not_allowed' });
  assert.equal((await save(change(session, 'mcp-1', { label: 'Corrected', uncertain: false }, 'r2'))).status, 'saved');
  const { changes } = shares.sync(app, { cursor: 0, annotations });
  assert.deepEqual(changes.map((item) => item.kind === 'add' ? ['add', item.annotation.id, item.annotation.label, item.annotation.needsReview] : ['remove', item.annotationId]), [['remove', 'mcp-1'], ['add', 'mcp-1', 'Corrected', false]]);
  const next = await open(); const drawn = { ...next.annotations[0]!, id: 'manual-new', locked: undefined, label: 'New' };
  await save(saveRequest(next, { 'manual-new': { annotation: drawn, base: null } }, 'r3'));
  assert.ok((await open()).annotations.some((item) => item.id === 'mcp-manual-new' && !item.locked));
  const { result } = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { showsUi: true }) as unknown as { result: { tools: Array<{ name: string }> } };
  assert.ok(!result.tools.some(({ name }) => ['open_document', 'write_cells', 'export_annotations'].includes(name)));
});

test('over HTTP the capability travels in the session id, separately for each client', async () => {
  const { server } = await connect(one(local()));
  const app = express().use(express.json()).all('/mcp', createMcpHttpHandler(server));
  const listener = app.listen(0, '127.0.0.1'); await new Promise((resolve) => listener.once('listening', resolve));
  try {
    const { port } = listener.address() as { port: number };
    const post = (method: string, params: object, headers = {}) => fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const id = (await post('initialize', { capabilities: uiCapabilities })).headers.get('mcp-session-id')!;
    assert.match(id, /^ui-/);
    assert.equal((await post('initialize', { capabilities: {} })).headers.get('mcp-session-id'), null);
    assert.ok((await (await post('resources/list', {}, { 'Mcp-Session-Id': id })).json()).result);
    assert.equal((await (await post('resources/list', {})).json()).error.code, -32601);
  } finally { await new Promise((resolve) => listener.close(resolve)); }
});
