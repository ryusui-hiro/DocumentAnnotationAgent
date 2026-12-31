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
