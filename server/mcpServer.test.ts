import assert from 'node:assert/strict';
import { mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { createMcpServer } from './mcp/protocol';
import { createDocumentTools, DocumentWorkspace } from './mcp/documentTools';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'astra-mcp-'));
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([612, 792]);
  page.drawText('Termination fee applies after 30 days.', { x: 72, y: 700, size: 14, font });
  page.drawText('Payment terms are net 60. Payment is due monthly.', { x: 72, y: 660, size: 14, font });
  await writeFile(join(root, 'contract.pdf'), await pdf.save());
  const server = createMcpServer({ name: 'astra-annotator', version: 'test' }, createDocumentTools(new DocumentWorkspace({ roots: [root] })));
  let id = 0;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await server.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) as { result: { content: Array<{ type: string; text?: string; data?: string }>; isError?: boolean } };
    return response.result;
  };
  const data = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    assert.ok(!result.isError, result.content[0]?.text);
    return JSON.parse(result.content[0]!.text!);
  };
  const { documentId } = await data('open_document', { path: 'contract.pdf' });
  return { root, server, call, data, documentId: documentId as string };
}

test('the server negotiates the protocol, lists tools with JSON schemas and ignores notifications', async () => {
  const server = createMcpServer({ name: 'astra-annotator', version: 'test' }, createDocumentTools(new DocumentWorkspace({ roots: [tmpdir()] })));
  const init = await server.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }) as { result: { protocolVersion: string; capabilities: object } };
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
  const unknownVersion = await server.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }) as { result: { protocolVersion: string } };
  assert.equal(unknownVersion.result.protocolVersion, '2025-06-18');
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = await server.handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }) as { result: { tools: Array<{ name: string; inputSchema: { type: string; properties: Record<string, unknown>; required?: string[] }; annotations: { readOnlyHint: boolean } }> } };
  const byName = new Map(list.result.tools.map((tool) => [tool.name, tool]));
  assert.ok(['open_document', 'get_page_text', 'render_page', 'search_document', 'find_text', 'annotate', 'list_annotations', 'remove_annotation', 'export_annotations'].every((name) => byName.has(name)));
  assert.equal(byName.get('open_document')!.inputSchema.type, 'object');
  assert.deepEqual(byName.get('open_document')!.inputSchema.required, ['path']);
  assert.equal(byName.get('open_document')!.annotations.readOnlyHint, true);
  assert.equal(byName.get('export_annotations')!.annotations.readOnlyHint, false);
  const missing = await server.handle({ jsonrpc: '2.0', id: 4, method: 'resources/list' }) as { error: { code: number } };
  assert.equal(missing.error.code, -32601);
  const badTool = await server.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope' } }) as { error: { code: number } };
  assert.equal(badTool.error.code, -32602);
});

test('a client can read, find, annotate and export a PDF without a model key', async () => {
  const { root, call, data, documentId } = await fixture();
  const text = await data('get_page_text', { documentId, pageNumber: 1 });
  assert.deepEqual(text.lines, ['Termination fee applies after 30 days.', 'Payment terms are net 60. Payment is due monthly.']);
  assert.match(text.note, /untrusted/);
  const positioned = await data('get_page_text', { documentId, pageNumber: 1, positioned: true });
  assert.match(positioned.lines[0], /^\[x=0\.\d{3}, y=0\.\d{3}, w=0\.\d{3}, h=0\.\d{3}\] Termination/);
  assert.equal((await data('search_document', { documentId, query: 'net 60' })).results.length, 1);

  const ambiguous = await call('annotate', { documentId, pageNumber: 1, label: 'Payment', text: 'Payment' });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.content[0]!.text!, /more than once/);
  const missing = await call('annotate', { documentId, pageNumber: 1, label: 'Fee', text: 'late fee' });
  assert.match(missing.content[0]!.text!, /not found/);
  const both = await call('annotate', { documentId, pageNumber: 1, label: 'Fee', text: 'Termination fee', box: { x: 0, y: 0, width: 0.1, height: 0.1 } });
  assert.match(both.content[0]!.text!, /exactly one of text or box/);

  const fee = (await data('annotate', { documentId, pageNumber: 1, label: 'Termination fee', note: 'Check the 30-day window.', text: 'Termination fee', priority: 'high' })).created;
  assert.equal(fee.excerpt, 'Termination fee');
  assert.equal(fee.status, 'auto');
  assert.ok(fee.box.x > 0.1 && fee.box.x < 0.13 && fee.box.y > 0.08 && fee.box.y < 0.12);
  const review = (await data('annotate', { documentId, pageNumber: 1, label: 'Figure', box: { x: 0.5, y: 0.5, width: 0.2, height: 0.1 }, needsReview: true })).created;
  assert.equal(review.status, 'needs_review');
  const outside = await call('annotate', { documentId, pageNumber: 1, label: 'Off page', box: { x: 0.95, y: 0.5, width: 0.2, height: 0.1 } });
  assert.match(outside.content[0]!.text!, /fit inside the page/);
  assert.equal((await data('list_annotations', { documentId })).length, 2);

  const native = await data('export_annotations', { documentId, format: 'native' });
  assert.equal(native.path, join(await import('node:fs/promises').then((fs) => fs.realpath(root)), 'contract-annotated.pdf'));
  assert.equal(native.annotationsExported, 1);
  assert.equal((await readFile(native.path)).subarray(0, 5).toString(), '%PDF-');
  const again = await call('export_annotations', { documentId, format: 'native' });
  assert.match(again.content[0]!.text!, /already exists/);
  assert.equal((await data('export_annotations', { documentId, format: 'native', overwrite: true })).annotationsExported, 1);
  const exported = JSON.parse(await readFile((await data('export_annotations', { documentId, format: 'json' })).path, 'utf8'));
  assert.equal(exported.documentAnnotations.length, 2);
  assert.match((await call('export_annotations', { documentId, format: 'json', outputPath: 'contract.pdf', overwrite: true })).content[0]!.text!, /source document/);

  assert.equal((await data('remove_annotation', { documentId, annotationId: review.id })).removed, true);
  assert.equal((await data('list_annotations', { documentId })).length, 1);
});

test('pages render as PNG images', async () => {
  const { call, documentId } = await fixture();
  const result = await call('render_page', { documentId, pageNumber: 1, width: 300 });
  assert.equal(result.content[0]!.type, 'image');
  assert.equal(Buffer.from(result.content[0]!.data!, 'base64').subarray(1, 4).toString(), 'PNG');
  assert.match((await call('render_page', { documentId, pageNumber: 2 })).content[0]!.text!, /does not exist/);
});

test('files outside the allowed folders cannot be opened or written, even through a symlink', async () => {
  const { root, call, documentId } = await fixture();
  const elsewhere = await mkdtemp(join(tmpdir(), 'astra-outside-'));
  await writeFile(join(elsewhere, 'secret.pdf'), 'x');
  await symlink(join(elsewhere, 'secret.pdf'), join(root, 'link.pdf'));
  assert.match((await call('open_document', { path: join(elsewhere, 'secret.pdf') })).content[0]!.text!, /outside the folders/);
  assert.match((await call('open_document', { path: 'link.pdf' })).content[0]!.text!, /outside the folders/);
  assert.match((await call('open_document', { path: '../x.pdf' })).content[0]!.text!, /not found|outside/);
  assert.match((await call('export_annotations', { documentId, format: 'json', outputPath: join(elsewhere, 'out.json') })).content[0]!.text!, /outside the folders/);
  assert.match((await call('get_page_text', { documentId: 'missing', pageNumber: 1 })).content[0]!.text!, /open_document first/);
});

test('stdio serving answers each request on its own line and skips notifications', async () => {
  const server = createMcpServer({ name: 'astra-annotator', version: 'test' }, []);
  const input = new PassThrough(); const output = new PassThrough();
  const chunks: string[] = []; output.on('data', (chunk) => chunks.push(String(chunk)));
  const done = server.serveStdio(input, output);
  input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  input.write('not json\n');
  input.end('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
  await done;
  const lines = chunks.join('').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((line) => line.id), [1, null, 2]);
  assert.deepEqual(lines[0].result, {});
  assert.equal(lines[1].error.code, -32700);
  assert.deepEqual(lines[2].result, { tools: [] });
});

test('native export of an image writes an annotated PDF next to it', async () => {
  const { default: sharp } = await import('sharp');
  const root = await mkdtemp(join(tmpdir(), 'astra-mcp-image-'));
  await writeFile(join(root, 'scan.png'), await sharp({ create: { width: 200, height: 100, channels: 3, background: '#ffffff' } }).png().toBuffer());
  const server = createMcpServer({ name: 'astra-annotator', version: 'test' }, createDocumentTools(new DocumentWorkspace({ roots: [root] })));
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text);
  const { documentId } = await call('open_document', { path: 'scan.png' });
  await call('annotate', { documentId, pageNumber: 1, label: 'Stamp', box: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 } });
  const exported = await call('export_annotations', { documentId, format: 'native' });
  assert.match(exported.path, /scan-annotated\.pdf$/);
  assert.equal((await readFile(exported.path)).subarray(0, 5).toString(), '%PDF-');
});

test('Excel cells can be filled, protected from overwrites and saved into a workbook copy', async () => {
  const { default: ExcelJS } = await import('exceljs');
  const root = await mkdtemp(join(tmpdir(), 'astra-mcp-xlsx-'));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Customers');
  sheet.addRow(['Name', 'Plan', 'Risk']); sheet.addRow(['Ada', 'Pro']); sheet.addRow(['Ben', 'Free', 'high']); sheet.addRow(['Cy', 'Team']);
  await workbook.xlsx.writeFile(join(root, 'customers.xlsx'));
  const server = createMcpServer({ name: 'astra-annotator', version: 'test' }, createDocumentTools(new DocumentWorkspace({ roots: [root] })));
  let id = 0;
  const call = async (name: string, args: Record<string, unknown>) => ((await server.handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;
  const data = async (name: string, args: Record<string, unknown>) => { const result = await call(name, args); assert.ok(!result.isError, result.content[0]?.text); return JSON.parse(result.content[0]!.text); };
  const opened = await data('open_document', { path: 'customers.xlsx' });
  assert.deepEqual(opened.sheets[0].headers, ['Name', 'Plan', 'Risk']);
  const documentId = opened.documentId;

  const blocked = await call('write_cells', { documentId, sheet: 'Customers', start: 'C2', values: [['low'], ['medium'], ['low']], reason: 'Usage is steady.' });
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0]!.text, /C3 already has a value/);
  const written = (await data('write_cells', { documentId, sheet: 'Customers', start: 'C2', values: [['low']], reason: 'Usage is steady.' })).created;
  assert.equal(written.cells, 'Customers!C2');
  assert.equal(written.status, 'auto');
  const pending = (await data('write_cells', { documentId, sheet: 'Customers', start: 'C4', values: [['medium']], reason: 'Unclear.', needsReview: true })).created;
  assert.equal(pending.status, 'needs_review');
  assert.equal((await data('list_annotations', { documentId })).length, 2);
  assert.match((await call('remove_annotation', { documentId, annotationId: written.id })).content[0]!.text, /already applied/);

  const exported = await data('export_annotations', { documentId, format: 'native' });
  assert.match(exported.path, /customers-annotated\.xlsx$/);
  const saved = new ExcelJS.Workbook(); await saved.xlsx.readFile(exported.path);
  assert.equal(saved.getWorksheet('Customers')!.getCell('C2').value, 'low');
  assert.equal(saved.getWorksheet('Customers')!.getCell('C3').value, 'high');
  assert.equal(saved.getWorksheet('Customers')!.getCell('C4').value, null);
  const original = new ExcelJS.Workbook(); await original.xlsx.readFile(join(root, 'customers.xlsx'));
  assert.equal(original.getWorksheet('Customers')!.getCell('C2').value, null);
  const listed = JSON.parse(await readFile((await data('export_annotations', { documentId, format: 'json' })).path, 'utf8'));
  assert.equal(listed.documentAnnotations.length, 2);
  assert.match((await call('write_cells', { documentId: (await data('open_document', { path: 'customers.xlsx' })).documentId, sheet: 'Customers', start: 'CC', values: [['x']], reason: 'r' })).content[0]!.text, /not a cell address/);
});
