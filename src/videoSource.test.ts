import assert from 'node:assert/strict';
import test from 'node:test';
import { trustedVideoSource } from './videoPose';

test('video sources are limited to opened files, inline video data and this app', () => {
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { location: new URL('https://app.example/studio/') };
  try {
    assert.equal(trustedVideoSource('blob:https://app.example/123'), 'blob:https://app.example/123');
    assert.equal(trustedVideoSource('data:video/mp4;base64,AAAA'), 'data:video/mp4;base64,AAAA');
    assert.equal(trustedVideoSource('demos/sample.mp4'), 'https://app.example/studio/demos/sample.mp4');
    assert.equal(trustedVideoSource('/studio/demos/sample.mp4'), 'https://app.example/studio/demos/sample.mp4');
    for (const blocked of ['javascript:alert(1)', 'https://other.example/clip.mp4', 'data:text/html;base64,PHNjcmlwdD4=', '//other.example/clip.mp4']) {
      assert.throws(() => trustedVideoSource(blocked), /not allowed/, blocked);
    }
  } finally {
    (globalThis as { window?: unknown }).window = previous;
  }
});

function withWindow(value: unknown, run: () => void) {
  const scope = globalThis as { window?: unknown };
  const previous = scope.window;
  scope.window = value;
  try { run(); } finally { scope.window = previous; }
}

test('app videos are limited to plain files in the demos folder', () => {
  withWindow({ location: new URL('https://app.example/studio/index.html?x=1#y') }, () => {
    assert.equal(trustedVideoSource('./demos/sample.mp4'), 'https://app.example/studio/demos/sample.mp4');
    for (const blocked of [
      '/studio/api/clip.mp4', '/demos/sample.mp4', 'demos/../api/clip.mp4', 'demos/nested/clip.mp4',
      'demos/page.html', 'demos/sample.mp4?x=1', 'demos/sample.mp4#x',
      'http://app.example/studio/demos/sample.mp4',
      'https://user:pw@app.example/studio/demos/sample.mp4', 'blob:https://other.example/123',
    ]) assert.throws(() => trustedVideoSource(blocked), /not allowed/, blocked);
  });
});

test('embedded pages keep opened files and fail closed for unresolved paths', () => {
  withWindow({ origin: 'null', location: new URL('https://app.example/studio/') }, () => {
    assert.equal(trustedVideoSource('blob:null/123'), 'blob:null/123');
  });
  withWindow({ origin: 'https://app.example', location: new URL('about:srcdoc') }, () => {
    assert.equal(trustedVideoSource('blob:https://app.example/123'), 'blob:https://app.example/123');
    assert.throws(() => trustedVideoSource('demos/sample.mp4'), /not allowed/);
  });
});

const token = '3f0c1f5e-8a51-4c0e-9d55-0b7f6f1f2a10';

test('object URLs keep their exact value on every supported page', () => {
  const pages: Array<[unknown, string[]]> = [
    [{ origin: 'https://app.example', location: new URL('https://app.example/studio/') }, ['https://app.example']],
    [{ origin: 'null', location: new URL('https://app.example/studio/') }, ['null']],
    [{ origin: 'tauri://localhost', location: new URL('tauri://localhost/index.html') }, ['tauri://localhost', 'null']],
    [{ origin: 'http://tauri.localhost', location: new URL('http://tauri.localhost/') }, ['http://tauri.localhost']],
    [{ origin: 'null', location: new URL('file:///app/index.html') }, ['null', 'file://']],
  ];
  for (const [page, owners] of pages) withWindow(page, () => {
    for (const owner of owners) {
      const url = `blob:${owner}/${token}`;
      assert.equal(trustedVideoSource(url), url);
    }
  });
});

test('foreign and malformed object URLs are refused', () => {
  withWindow({ origin: 'https://app.example', location: new URL('https://app.example/studio/') }, () => {
    for (const blocked of [
      'blob:', 'blob:https://app.example/', `blob:null/${token}`,
      `blob:https://app.example.evil.example/${token}`,
      `blob:https://app.example@evil.example/${token}`,
      `blob:http://app.example/${token}`, `blob:tauri://localhost/${token}`,
      `blob:https://app.example/nested/${token}`,
      `blob:https://app.example/${token}?x=1`, `blob:https://app.example/${token}#x`,
      'blob:https://app.example/%2e%2e', 'blob:https://app.example/<img>',
      `blob:https://app.example/${'a'.repeat(65)}`,
      'blob:javascript:alert(1)', `BLOB:https://app.example/${token}`,
    ]) assert.throws(() => trustedVideoSource(blocked), /not allowed/, blocked);
  });
});

test('a custom-scheme page refuses object URLs from another host', () => {
  withWindow({ origin: 'tauri://localhost', location: new URL('tauri://localhost/') }, () => {
    assert.throws(() => trustedVideoSource(`blob:tauri://other/${token}`), /not allowed/);
  });
});

test('object URLs are refused when the page is unknown', () => {
  withWindow(undefined, () => {
    assert.throws(() => trustedVideoSource(`blob:https://app.example/${token}`), /not allowed/);
  });
});
