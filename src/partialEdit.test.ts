import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { applyPatch, diffSvg, newProblems, patchRequest, pixelsOutside, readPatch, revisionOf, type PatchOp } from './assets/partialEdit';
import type { Dom } from './assets/svgAsset';
import type { PaperBlock } from './paperOcrTypes';

const dom = { parser: new DOMParser(), serializer: new XMLSerializer() } as unknown as Dom;
const source = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><defs><linearGradient id="tone"><stop offset="0" stop-color="#112233"/><stop offset="1" stop-color="#445566"/></linearGradient></defs>
<g id="pump"><rect id="body" x="20" y="20" width="80" height="60" fill="#cccccc" stroke="#000000"/><text id="name" x="30 38 46" y="50" fill="#000000">Pump</text></g>
<rect id="tank" x="200" y="20" width="80" height="60" fill="url(#tone)"/><path id="pipe" d="M100 50H200" fill="none" stroke="#000000"/></svg>`;
const scope = new Set(['pump']); const patched = (ops: PatchOp[], allowed = scope) => applyPatch(source, 'r1', { expectedRevision: 'r1', ops }, allowed, dom);
const block = (label: string, note: string, bbox = { x: 0, y: 0, width: 0.1, height: 0.1 }): PaperBlock => ({ id: note, type: 'region', label, note, bbox, extractedText: '', latex: null, uncertain: false, uncertaintyReason: '' });

test('a patch changes the chosen parts only, and says what it refused', () => {
  const { svg, applied, refused } = patched([{ id: 'body', op: 'fill', value: '#FF0000' }, { id: 'name', op: 'text', value: 'Pump <B>' }, { id: 'pump', op: 'move', dx: 5, dy: 0 }, { id: 'tank', op: 'fill', value: '#ff0000' }, { id: 'ghost', op: 'remove' }, { id: 'body', op: 'fill', value: 'url(#x)' }, { id: 'name', op: 'move', dx: Number.NaN, dy: 0 }, { id: 'body', op: 'text', value: 'x' }]);
  assert.equal(applied.length, 3); assert.deepEqual(refused.map((item) => item.reason), ['outside_scope', 'unknown_element', 'invalid', 'invalid', 'invalid']);
  const changes = diffSvg(source, svg, scope, dom);
  assert.deepEqual(changes.map((item) => [item.id, item.inside]), [['pump', true], ['body', true], ['name', true]]);
  assert.deepEqual(changes[1]!.details, [{ what: 'fill', before: '#cccccc', after: '#ff0000' }]);
  assert.match(svg, /Pump &lt;B/u); assert.match(svg, /x="30"/u);
  assert.throws(() => applyPatch(source, 'r2', { expectedRevision: 'r1', ops: [] }, scope, dom), /has changed/u);
  // A fill of "none" is part of the drawing: colouring a pipe must not turn it into an area.
  assert.deepEqual(patched([{ id: 'pipe', op: 'fill', value: '#ff0000' }], new Set(['pipe'])).refused.map((item) => item.reason), ['invalid']);
});

test('changes outside the chosen parts are found whatever made them', () => {
  const outside = (from: string | RegExp, to: string) => { const after = source.replace(from, to); assert.notEqual(after, source); return diffSvg(source, after, scope, dom).filter((item) => !item.inside).map((item) => `${item.kind} ${item.id}`); };
  assert.deepEqual(outside('stop-color="#445566"', 'stop-color="#ffffff"'), ['changed tone/stop[2]']);
  assert.deepEqual(outside('x="200"', 'x="201"'), ['changed tank']);
  assert.deepEqual(outside(/<path[^>]*>/u, ''), ['removed pipe']);
  assert.deepEqual(outside('<rect id="tank"', '<circle id="new" r="4"/><rect id="tank"'), ['added new']);
  assert.deepEqual(outside('viewBox="0 0 400 200"', 'viewBox="0 0 300 200"'), ['changed svg']);
  assert.deepEqual(outside(/(<rect id="tank"[^>]*>)(<path[^>]*>)/u, '$2$1'), ['changed svg']);
  // Borrowing a chosen id does not make an element part of the choice.
  assert.equal(outside('</svg>', '<rect id="pump" width="400" height="200"/></svg>').length, 1);
  assert.deepEqual(outside('#cccccc', '#cccccd'), []);
  assert.deepEqual(diffSvg(source, source, scope, dom), []);
});

test('pixels outside the chosen boxes are counted, inside ones are not', () => {
  const before = new Uint8ClampedArray(40 * 20 * 4).fill(255); const after = before.slice(); const paint = (x: number, y: number) => { after[(y * 40 + x) * 4] = 0; };
  paint(5, 5); assert.equal(pixelsOutside(before, after, 40, [{ x: 0, y: 0, width: 10, height: 10 }], { x: 0, y: 0 }, 1).count, 0);
  paint(30, 15); assert.deepEqual(pixelsOutside(before, after, 40, [{ x: 0, y: 0, width: 10, height: 10 }], { x: 0, y: 0 }, 1), { count: 1, box: { x: 30, y: 15, width: 1, height: 1 } });
});

test('only problems the edit made are reported', () => {
  const page = { x: 0, y: 0, width: 400, height: 200 }; const box = (x: number, width = 80) => ({ x, y: 20, width, height: 60 });
  const before = new Map([['pump', box(20)], ['tank', box(200)]]); const problems = (pump: ReturnType<typeof box>) => newProblems(before, new Map([['pump', pump], ['tank', box(200)]]), scope, page);
  assert.deepEqual(problems(box(30)), []); assert.deepEqual(problems(box(150)), [{ kind: 'overlap', id: 'pump', other: 'tank' }]); assert.deepEqual(problems(box(-40)), [{ kind: 'off_page', id: 'pump' }]);
});

test('a model names parts by number, and its request carries no text of the drawing', async () => {
  const listed = [{ id: 'pump', kind: 'g', box: { x: 20, y: 20, width: 80, height: 60 } }]; const page = { x: 0, y: 0, width: 400, height: 200 };
  const request = patchRequest(listed, page, 'Make the pump red'); assert.match(request.instruction, /E1 g 0\.050,0\.100,0\.200,0\.300/u); assert.ok(!request.instruction.includes('Pump')); assert.ok(request.instruction.length <= 4000);
  const { patch, unusable } = readPatch([block('Fill colour', 'E1: #ff0000'), block('Move', 'E1:', { x: 0.1, y: 0.1, width: 0.2, height: 0.3 }), block('Remove', 'E7:'), block('Remove', 'tank'), block('Other', 'E1: x')], listed, page, await revisionOf(source));
  assert.deepEqual(patch.ops, [{ id: 'pump', op: 'fill', value: '#ff0000' }, { id: 'pump', op: 'move', dx: 20, dy: 0 }, { id: 'E7', op: 'remove' }, { id: 'tank', op: 'remove' }]); assert.equal(unusable, 1);
  assert.match(patch.expectedRevision, /^[\da-f]{64}$/u);
  assert.deepEqual(applyPatch(source, patch.expectedRevision, patch, scope, dom).refused.map((item) => item.reason), ['unknown_element', 'outside_scope']);
});
