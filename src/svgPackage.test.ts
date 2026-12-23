import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { readFileSync } from 'node:fs';
import type { Dom } from './assets/svgAsset';
import { isTrustedSender, packageLimits, packageSource, parsePackage, studioAddress, type SvgPackage } from './assets/svgPackage';

const dom = { parser: new DOMParser(), serializer: new XMLSerializer() } as unknown as Dom;
const good: SvgPackage = {
  kind: 'astra-svg-package', version: 1, name: 'chart', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><rect id="a" width="9" height="9"/></svg>',
  source: { url: 'https://site.example/report?id=1', capturedAt: '2026-01-02T03:04:05.000Z', width: 300, height: 200, viewBox: '0 0 9 9', units: ['100%', '20em'] },
  structure: 'complete', missing: [{ kind: 'image', name: 'https://cdn.example/a.png', reason: 'blocked' }], removed: [],
};

test('a package keeps where it came from and what is missing', () => {
  const read = parsePackage(structuredClone(good), dom);
  assert.deepEqual({ ...read, svg: '' }, { ...good, svg: '' });
  assert.deepEqual(packageSource(read), { url: good.source.url, capturedAt: good.source.capturedAt, missing: ['image: https://cdn.example/a.png'] });
});

test('a package is checked for shape and size, and cleaned whoever sent it', () => {
  const { source } = good;
  for (const [patch, message] of [
    [{ kind: 'other' }, /not a valid/u], [{ version: 2 }, /version 2/u], [{ svg: 'x'.repeat(packageLimits.svgCharacters + 1) }, /too large/u], [{ svg: '<svg xmlns="http://www.w3.org/2000/svg"><g>' }, /valid SVG/u], [{ svg: 5 }, /not a valid/u],
    [{ svg: `<svg xmlns="http://www.w3.org/2000/svg">${'<g/>'.repeat(packageLimits.elements + 1)}</svg>` }, /more than 20,000/u],
    [{ source: { ...source, url: 'javascript:x()' } }, /not a valid/u], [{ source: { ...source, width: -1 } }, /not a valid/u], [{ source: { ...source, capturedAt: 'yesterday-ish' } }, /not a valid/u], [{ source: null }, /not a valid/u], [{ structure: 'guessed' }, /not a valid/u],
    [{ missing: Array(201).fill(good.missing[0]) }, /not a valid/u], [{ missing: [{ kind: 'image', name: 'a', reason: 'magic' }] }, /not a valid/u], [{ missing: [null] }, /not a valid/u],
  ] as const) assert.throws(() => parsePackage({ ...good, ...patch }, dom), message);
  for (const input of [null, 'x', []]) assert.throws(() => parsePackage(input, dom), /not a valid/u);
  const cleaned = parsePackage({ ...good, svg: '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script>x()</script><image href="https://e.example/a.png"/></svg>' }, dom);
  assert.doesNotMatch(cleaned.svg, /x\(\)|example/u);
  assert.deepEqual(cleaned.removed, ['<script>', 'image[href]', 'svg[onload]']);
});

test('only the extension window that opened the studio is listened to', () => {
  const opener = {}; const origin = `chrome-extension://${'a'.repeat(32)}`;
  const from = (event: { origin: string; source: unknown }, by: unknown = opener) => isTrustedSender(event as MessageEvent, by);
  assert.equal(from({ origin, source: opener }), true);
  for (const event of [{ origin: 'https://site.example', source: opener }, { origin, source: {} }, { origin: `${origin}.example`, source: opener }, { origin: 'null', source: opener }]) assert.equal(from(event), false);
  assert.equal(from({ origin, source: null }, null), false);
});

test('the studio address is https, or http on this computer', () => {
  assert.equal(studioAddress(' http://127.0.0.1:5173/?x=1#y ')?.href, 'http://127.0.0.1:5173/?view=assets&receive=1');
  assert.equal(studioAddress('https://me.example/app/')?.href, 'https://me.example/app/?view=assets&receive=1');
  for (const input of ['', 'studio', 'http://me.example/', 'https://user:key@me.example/', 'javascript:x()', 'file:///a']) assert.equal(studioAddress(input), null);
});

test('the extension asks for the tab in front and nothing else', () => {
  const manifest = JSON.parse(readFileSync('extension/manifest.json', 'utf8'));
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting']);
  for (const key of ['host_permissions', 'optional_host_permissions', 'optional_permissions', 'content_scripts', 'externally_connectable', 'web_accessible_resources']) assert.equal(key in manifest, false, key);
});
