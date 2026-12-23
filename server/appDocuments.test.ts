import assert from 'node:assert/strict';
import test from 'node:test';
import type { PreviewReport } from 'document-svg';
import { AppDocumentShares, type AgentSyncRequest } from './mcp/appDocuments';
import { createSharedDocumentTools } from './mcp/documentTools';
import { createMcpServer } from './mcp/protocol';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><text x="60" y="100" font-size="14">Termination fee applies after 30 days.</text></svg>';
const session = (id = 'doc-1') => ({
  id, fileName: 'contract.pdf', sourceHash: 'a'.repeat(64),
  report: { sourceFormat: 'pdf', pageCount: 1, warnings: [], pages: [{ number: 1, widthPoints: 600, heightPoints: 800, svg, warnings: [], warningCount: 0 }] } as unknown as PreviewReport,
});
const mine: AgentSyncRequest['annotations'][number] = { id: 'manual-1', pageNumber: 1, bbox: { x: 0.1, y: 0.5, width: 0.2, height: 0.1 }, label: 'Mine', note: '', excerpt: '', needsReview: false, editedByHuman: true, source: 'manual' };

function setup() {
  let time = 0; const open = new Set(['doc-1']);
  const shares = new AppDocumentShares((id) => open.has(id), 1000, () => time);
  const server = createMcpServer({ name: 'app', version: 'test' }, createSharedDocumentTools(shares));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { result } = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    return { error: Boolean(result.isError), text: result.content[0]!.text, value: result.isError ? undefined : JSON.parse(result.content[0]!.text) };
  };
  return { shares, call, open, advance: (ms: number) => { time += ms; } };
}

test('only shared documents are visible, and tools that touch files are absent', async () => {
  const { shares, call } = setup();
  assert.deepEqual((await call('list_documents')).value, []);
  assert.equal((await call('get_page_text', { documentId: 'doc-1', pageNumber: 1 })).error, true);
  shares.sync(session(), { cursor: 0, annotations: [mine] });
  assert.equal((await call('list_documents')).value[0].annotationCount, 1);
  const names = createSharedDocumentTools(shares).map((tool) => tool.name);
  assert.ok(!names.some((name) => ['open_document', 'export_annotations', 'write_cells'].includes(name)));
});

test('an agent annotation is delivered until the app confirms it, and is listed only once', async () => {
  const { shares, call } = setup();
  shares.sync(session(), { cursor: 0, annotations: [mine] });
  const created = await call('annotate', { documentId: 'doc-1', pageNumber: 1, label: 'Fee', text: 'Termination fee' });
  const id = created.value.created.id as string;
  const first = shares.sync(session(), { cursor: 0, annotations: [mine] });
  assert.equal(first.changes.length, 1);
  assert.deepEqual(shares.sync(session(), { cursor: 0, annotations: [mine] }), first, 'a lost response is sent again');
  const applied = { ...mine, id, label: 'Fee', source: 'ai' as const, editedByHuman: false };
  assert.deepEqual(shares.sync(session(), { cursor: first.cursor, annotations: [mine, applied] }).changes, []);
  assert.equal((await call('list_annotations', { documentId: 'doc-1' })).value.length, 2);
  shares.sync(session(), { cursor: first.cursor, annotations: [mine] });
  assert.equal((await call('list_annotations', { documentId: 'doc-1' })).value.length, 1, 'a deletion in the app wins');
});

test('an agent cannot remove what a person made or confirmed', async () => {
  const { shares, call } = setup();
  const confirmed = { ...mine, id: 'mcp-1', source: 'ai' as const };
  shares.sync(session(), { cursor: 0, annotations: [mine, confirmed] });
  assert.match((await call('remove_annotation', { documentId: 'doc-1', annotationId: 'manual-1' })).text, /Only annotations an agent added/);
  assert.equal((await call('remove_annotation', { documentId: 'doc-1', annotationId: 'mcp-1' })).error, true);
  shares.sync(session(), { cursor: 0, annotations: [mine, { ...confirmed, editedByHuman: false }] });
  assert.equal((await call('remove_annotation', { documentId: 'doc-1', annotationId: 'mcp-1' })).value.removed, true);
  assert.equal(shares.sync(session(), { cursor: 0, annotations: [mine] }).changes[0]!.kind, 'remove');
});

test('a share disappears when syncing stops or the document closes, and resumes without losing changes', async () => {
  const { shares, call, open, advance } = setup();
  shares.sync(session(), { cursor: 0, annotations: [] });
  await call('annotate', { documentId: 'doc-1', pageNumber: 1, label: 'Fee', text: 'Termination fee' });
  advance(1001);
  assert.deepEqual((await call('list_documents')).value, []);
  assert.equal(shares.sync(session(), { cursor: 0, annotations: [] }).changes.length, 1);
  shares.stop('doc-1');
  shares.sync(session(), { cursor: 5, annotations: [] });
  await call('annotate', { documentId: 'doc-1', pageNumber: 1, label: 'Fee', text: 'Termination fee' });
  assert.equal(shares.sync(session(), { cursor: 5, annotations: [] }).changes[0]!.seq, 6, 'a new share continues after the app\'s cursor');
  open.clear();
  assert.deepEqual((await call('list_documents')).value, []);
});
