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
