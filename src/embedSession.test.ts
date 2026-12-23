import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'vite';
import { clientShowsMcpApps, McpViewConnection, MCP_UI_EXTENSION, MCP_UI_MIME } from './embed/mcpProtocol';
import { applySave, parseAnnotation, confirmAnnotation, conflicts, edit, isSettled, mergeSuggestions, parseSession, resolveConflict, saveRequest, SESSION_CONTRACT, visibleAnnotations, type AnnotationSession, type SaveResult, type SessionAnnotation } from './embed/session';

const annotation = (id: string, patch: Partial<SessionAnnotation> = {}): SessionAnnotation => ({ id, type: 'text', bbox: { x: .4, y: .3, width: .2, height: .05 }, extractedText: '110 kPa', latex: null, uncertain: false, uncertaintyReason: '', provisional: false, editedByHuman: true, source: 'manual', label: id, note: '', layoutHash: 'A', ...patch });
const session = (patch: Partial<AnnotationSession> = {}): AnnotationSession => ({ contract: SESSION_CONTRACT, documentId: 'doc', title: 'Record', page: { sourceHash: 'src', layoutHash: 'A', pageNumber: 1, width: 600, height: 400 }, image: 'data:image/svg+xml,x', revision: 3, annotations: [annotation('outlet'), annotation('idea', { source: 'ai', editedByHuman: false, uncertain: true })], capabilities: { edit: true, review: true }, ...patch });

test('select, correct, save and reload keep labels, evidence and human decisions', () => {
  const start = session();
  let edits = edit({}, start, 'outlet', { ...start.annotations[0]!, note: 'checked', editedByHuman: true });
  edits = edit(edits, start, 'idea', confirmAnnotation(start.annotations[1]!, start.page));
  const { session: stored, result } = applySave(start, saveRequest(start, edits, 'r1'));
  assert.equal(result.status, 'saved');
  const reopened = parseSession(JSON.parse(JSON.stringify(stored)));
  assert.equal(reopened.revision, 4);
  assert.deepEqual(reopened.annotations.map((item) => [item.id, item.note, item.extractedText, isSettled(item, reopened.page)]), [['outlet', 'checked', '110 kPa', true], ['idea', '', '110 kPa', true]]);
});

test('an annotation from the app keeps every field through the editor and back', () => {
  const block: Required<SessionAnnotation> = { ...annotation('a') as Required<SessionAnnotation>, latex: 'x^2', source: 'recipe', recipe: { id: 'limits', revision: 2 }, agent: true, locked: true, provisional: true, uncertain: true, uncertaintyReason: 'unclear' };
  assert.deepEqual(parseAnnotation(JSON.parse(JSON.stringify(block))), block);
});

test('a locked annotation can be neither changed nor removed', () => {
  const start = session({ annotations: [annotation('theirs', { locked: true })] });
  for (const value of [null, annotation('theirs', { note: 'x' })]) assert.deepEqual(applySave(start, saveRequest(start, edit({}, start, 'theirs', value), 'r')).result, { status: 'rejected', reason: 'not_allowed' });
});

test('a repeated request is answered once, and an outdated one is returned as a conflict', () => {
  const start = session(); const request = saveRequest(start, edit({}, start, 'new', annotation('new')), 'r1');
  const first = applySave(start, request); const answered = new Map<string, SaveResult>([['r1', first.result]]);
  const again = applySave(first.session, request, answered);
  assert.equal(again.session, first.session); assert.equal(again.result, first.result);
  const late = applySave(first.session, { ...request, requestId: 'r2' });
  assert.equal(late.result.status, 'conflict'); assert.equal(late.session, first.session);
});

test('someone else’s change to the same annotation waits for a choice instead of being overwritten', () => {
  const start = session(); const edits = edit({}, start, 'outlet', { ...start.annotations[0]!, note: 'mine' });
  const newer = session({ revision: 4, annotations: [{ ...start.annotations[0]!, note: 'theirs' }, start.annotations[1]!] });
  assert.deepEqual(conflicts(start, edits), []);
  assert.deepEqual(conflicts(newer, edits), ['outlet']);
  assert.equal(visibleAnnotations(newer, edits)[0]!.note, 'mine');
  assert.equal(visibleAnnotations(newer, resolveConflict(newer, edits, 'outlet', 'theirs'))[0]!.note, 'theirs');
  assert.deepEqual(conflicts(newer, resolveConflict(newer, edits, 'outlet', 'mine')), []);
});

test('late suggestions never replace what a person made or confirmed', () => {
  const start = session();
  const merged = mergeSuggestions(start, [annotation('outlet', { label: 'Wrong' }), annotation('fresh', { uncertain: false })], 'A');
  assert.equal(merged.annotations.find((item) => item.id === 'outlet')!.label, 'outlet');
  assert.deepEqual([merged.annotations.at(-1)!.source, merged.annotations.at(-1)!.uncertain], ['ai', true]);
  assert.equal(mergeSuggestions(start, [annotation('fresh')], 'B'), start);
});

test('the same file with another layout keeps the decision but does not apply it, and refuses saves meant for the old layout', () => {
  const a = session(); const b = session({ page: { ...a.page, layoutHash: 'B' } });
  assert.equal(isSettled(b.annotations[0]!, b.page), false);
  assert.equal(b.annotations[0]!.editedByHuman, true);
  assert.equal(isSettled(confirmAnnotation(b.annotations[0]!, b.page), b.page), true);
  const late = applySave(b, saveRequest(a, edit({}, a, 'outlet', null), 'old'));
  assert.deepEqual(late.result, { status: 'rejected', reason: 'different_layout' });
  assert.equal(late.session, b);
});

test('the host enforces capabilities and refuses unsafe or malformed sessions', () => {
  const review = session({ capabilities: { review: true } });
  const attempt = (id: string, value: SessionAnnotation | null) => applySave(review, saveRequest(review, edit({}, review, id, value), 'r')).result.status;
  assert.equal(attempt('idea', confirmAnnotation(review.annotations[1]!, review.page)), 'saved');
  assert.equal(attempt('idea', null), 'saved');
  assert.equal(attempt('outlet', null), 'rejected');
  assert.equal(attempt('outlet', { ...review.annotations[0]!, note: 'x' }), 'rejected');
  assert.equal(attempt('new', annotation('new')), 'rejected');
  for (const image of ['javascript:alert(1)', 'data:text/html,x', '//evil.example/x.png', 'http://example.com/x.png']) assert.throws(() => parseSession(session({ image })), /image/);
  assert.throws(() => parseSession(session({ annotations: [annotation('a', { bbox: { x: .9, y: 0, width: .5, height: .1 } })] })), /bbox/);
});

/** A minimal host window: messages from the view arrive in `sent`, and `emit` answers as the parent page. */
function fakeHost() {
  let listener: ((event: MessageEvent) => void) | null = null;
  const sent: Array<{ message: Record<string, any>; origin: string }> = [];
  const host = { postMessage: (message: unknown, origin: string) => { sent.push({ message: message as Record<string, any>, origin }); } };
  const receiver = { addEventListener: (_type: string, value: unknown) => { listener = value as typeof listener; }, removeEventListener: () => { listener = null; } } as unknown as Window;
  const emit = (data: object, source: unknown = host, origin = 'https://host.example') => listener?.({ data: { jsonrpc: '2.0', ...data }, source, origin } as MessageEvent);
  return { sent, host, receiver, emit, listening: () => listener !== null };
}

test('an MCP Apps host opens a session, saves through its tool and can close the view', async () => {
  const fake = fakeHost(); const sessions: AnnotationSession[] = [];
  const view = new McpViewConnection(fake.receiver, fake.host, { onSession: (value) => sessions.push(value) });
  const started = view.start();
  assert.equal(fake.sent[0]!.message.method, 'ui/initialize');
  fake.emit({ id: 1, result: {} }, {}); // another window can't answer for the host
  fake.emit({ id: 1, result: { protocolVersion: '2026-01-26', hostCapabilities: { serverTools: {} } } });
  await started;
  assert.deepEqual([fake.sent[1]!.message.method, fake.sent[1]!.origin], ['ui/notifications/initialized', 'https://host.example']);
  const start = session();
  fake.emit({ method: 'ui/notifications/tool-result', params: { structuredContent: { session: start, saveTool: 'save_annotations' } } }, fake.host, 'https://other.example');
  assert.equal(sessions.length, 0);
  fake.emit({ method: 'ui/notifications/tool-result', params: { structuredContent: { session: start, saveTool: 'save_annotations' } } });
  assert.equal(sessions[0]!.capabilities.edit, true);
  const saving = view.save(saveRequest(start, edit({}, start, 'outlet', null), 'r1'));
  const call = fake.sent.at(-1)!.message;
  assert.deepEqual([call.method, call.params.name], ['tools/call', 'save_annotations']);
  fake.emit({ id: call.id, result: { content: [], structuredContent: applySave(start, call.params.arguments).result } });
  assert.equal((await saving).status, 'saved');
  const open = view.save(saveRequest(start, {}, 'r2'));
  fake.emit({ id: 'bye', method: 'ui/resource-teardown', params: { reason: 'closed' } });
  await assert.rejects(open, /closed/);
  assert.equal(fake.listening(), false);
});

test('without a save tool the view is read-only, and clients without MCP Apps are recognised', async () => {
  const fake = fakeHost(); const sessions: AnnotationSession[] = [];
  const view = new McpViewConnection(fake.receiver, fake.host, { onSession: (value) => sessions.push(value) });
  const started = view.start(); fake.emit({ id: 1, result: { hostCapabilities: {} } }); await started;
  fake.emit({ method: 'ui/notifications/tool-result', params: { structuredContent: { session: session(), saveTool: 'save_annotations' } } });
  assert.deepEqual(sessions[0]!.capabilities, {});
  await assert.rejects(view.save(saveRequest(session(), {}, 'r')), /does not let/);
  view.stop();
  assert.equal(clientShowsMcpApps({ extensions: { [MCP_UI_EXTENSION]: { mimeTypes: [MCP_UI_MIME] } } }), true);
  for (const value of [undefined, {}, { extensions: { [MCP_UI_EXTENSION]: {} } }, { extensions: { [MCP_UI_EXTENSION]: { mimeTypes: ['text/html'] } } }]) assert.equal(clientShowsMcpApps(value), false);
});

test('the browser bundle contains no Node modules, app settings or API calls', async () => {
  const output = await build({ configFile: 'vite.annotator.config.ts', logLevel: 'silent', build: { write: false, emptyOutDir: false } });
  const modules = (Array.isArray(output) ? output : [output]).flatMap((item) => 'output' in item ? item.output : []).flatMap((item) => item.type === 'chunk' ? [...item.imports, ...Object.keys(item.modules)] : []);
  assert.ok(modules.some((id) => id.endsWith('src/components/PageSurface.tsx')));
  assert.deepEqual(modules.filter((id) => /^node:|\/server\/|\/src\/(?:api|settings|runtime|i18n)\.ts|PaperOcrWorkspace/u.test(id)), []);
  assert.match(await readFile('src/components/PaperOcrWorkspace.tsx', 'utf8'), /<PageSurface /);
});
