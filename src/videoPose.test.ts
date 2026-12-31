import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  parseTimeRange,
  resolveVideoDuration,
  loadLandmarker,
  type PoseDelegate,
  estimatePoseTrack,
  frameTimes,
  poseLandmark,
  recordSegmentClip,
  sampleFrames,
  seekVideo,
  type PoseEstimator,
} from './videoPose';

const source = 'blob:https://app.example/clip';
const released = ['pause', 'remove:src', 'load'];
const turn = () =>
  new Promise<void>((resolve) => {
    setImmediate(resolve);
  });

class FakeVideo extends EventTarget {
  muted = false;
  playsInline = false;
  preload = '';
  videoWidth = 640;
  videoHeight = 360;
  duration = 2;
  readyState = 0;
  seeking = false;
  paused = true;
  ended = false;
  error: unknown = null;
  autoLoad = true;
  autoSeek = true;
  seekOffset = 0;
  position = 0;
  log: string[] = [];
  set src(_value: string) {
    if (this.autoLoad)
      queueMicrotask(() => {
        this.readyState = 4;
        this.dispatchEvent(new Event('loadeddata'));
      });
  }
  get currentTime() {
    return this.position;
  }
  set currentTime(value: number) {
    this.seeking = true;
    if (this.autoSeek) queueMicrotask(() => this.land(value + this.seekOffset));
  }
  land(value: number) {
    this.position = value;
    this.seeking = false;
    this.dispatchEvent(new Event('seeked'));
  }
  async play() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
    this.log.push('pause');
  }
  removeAttribute(name: string) {
    this.log.push(`remove:${name}`);
  }
  load() {
    this.log.push('load');
  }
}

const asVideo = (video: FakeVideo) => video as unknown as HTMLVideoElement;
const readyVideo = () => Object.assign(new FakeVideo(), { readyState: 4, duration: 10 });

function install(t: TestContext, configure: (video: FakeVideo) => void = () => {}) {
  const videos: FakeVideo[] = [];
  const recorders: FakeRecorder[] = [];
  const env = { videos, recorders, stoppedTracks: 0, draw: undefined as (() => void) | undefined };

  class FakeCanvas {
    width = 0;
    height = 0;
    getContext() {
      return { globalAlpha: 1, drawImage() {}, clearRect() {} };
    }
    toDataURL() {
      return 'data:image/jpeg;base64,AA==';
    }
    captureStream() {
      return {
        getTracks: () => [
          {
            stop: () => {
              env.stoppedTracks++;
            },
          },
        ],
      };
    }
  }
  class FakeRecorder {
    static isTypeSupported(type: string) {
      return type === 'video/webm';
    }
    state = 'inactive';
    mimeType = 'video/webm';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      recorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      queueMicrotask(() => {
        this.ondataavailable?.({ data: new Blob(['clip']) });
        this.onstop?.();
      });
    }
  }
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    createElement(tag: string) {
      if (tag !== 'video') return new FakeCanvas();
      const video = new FakeVideo();
      configure(video);
      videos.push(video);
      return video;
    },
  });
  const globals: Record<string, unknown> = {
    window: { origin: 'https://app.example', location: new URL('https://app.example/studio/') },
    document: page,
    HTMLCanvasElement: FakeCanvas,
    MediaRecorder: FakeRecorder,
    requestAnimationFrame: (callback: () => void) => {
      env.draw = callback;
      return 1;
    },
    cancelAnimationFrame: () => {
      env.draw = undefined;
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return Object.assign(env, { page });
}

function fakeEstimator() {
  const state = { calls: 0 };
  const estimator: PoseEstimator = {
    model: 'fake',
    detect() {
      state.calls++;
      return null;
    },
    close() {},
  };
  return { state, estimator };
}

test('an already aborted signal opens no video', async (t) => {
  const env = install(t);
  const reason = new Error('cancelled');
  await assert.rejects(sampleFrames(source, null, [0], { signal: AbortSignal.abort(reason) }), (error) => error === reason);
  assert.equal(env.videos.length, 0);
});

test('abort or media failure while loading releases the video', async (t) => {
  const env = install(t, (video) => {
    video.autoLoad = false;
  });
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const aborted = assert.rejects(sampleFrames(source, null, [0], { signal: controller.signal }), (error) => error === reason);
  controller.abort(reason);
  await aborted;
  assert.deepEqual(env.videos[0]!.log, released);

  const failed = assert.rejects(sampleFrames(source, null, [0]));
  env.videos[1]!.dispatchEvent(new Event('error'));
  await failed;
  assert.deepEqual(env.videos[1]!.log, released);
});

test('a stale seeked event does not finish a newer seek', async () => {
  const video = readyVideo();
  video.autoSeek = false;
  let settled = false;
  const seek = seekVideo(asVideo(video), 5).then(() => {
    settled = true;
  });
  video.dispatchEvent(new Event('seeked'));
  await turn();
  assert.equal(settled, false);
  video.land(5);
  await seek;
  assert.equal(settled, true);
});

test('seeks accept small rounding and reject wrong positions, errors and aborts', async () => {
  const near = readyVideo();
  near.seekOffset = 0.05;
  await seekVideo(asVideo(near), 5);
  const far = readyVideo();
  far.seekOffset = 0.2;
  await assert.rejects(seekVideo(asVideo(far), 5));
  await assert.rejects(seekVideo(asVideo(readyVideo()), Number.NaN));

  const broken = readyVideo();
  broken.autoSeek = false;
  const failed = assert.rejects(seekVideo(asVideo(broken), 5));
  broken.dispatchEvent(new Event('error'));
  await failed;

  const held = readyVideo();
  held.autoSeek = false;
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const aborted = assert.rejects(seekVideo(asVideo(held), 5, controller.signal), (error) => error === reason);
  controller.abort(reason);
  await aborted;
});

test('samples past the end are labeled with the clamped time', async (t) => {
  const env = install(t);
  const frames = await sampleFrames(source, null, [1, 5]);
  assert.deepEqual(
    frames.map((frame) => frame.t),
    [1, 1.999],
  );
  assert.equal(env.videos[0]!.position, 1.999);
  assert.deepEqual(env.videos[0]!.log, released);
});

test('unusable durations are rejected before estimation', async (t) => {
  let duration = 0;
  const env = install(t, (video) => {
    video.duration = duration;
  });
  const { state, estimator } = fakeEstimator();
  for (duration of [Number.NaN, Infinity, 0, 0.25, 6001]) {
    await assert.rejects(estimatePoseTrack(source, estimator), String(duration));
    assert.deepEqual(env.videos.at(-1)!.log, released);
  }
  assert.equal(state.calls, 0);
  duration = 0.35;
  assert.equal((await estimatePoseTrack(source, estimator)).frames.length, 3);
});

test('a 40 minute clip lowers the sample rate to stay within 12,000 samples', async (t) => {
  install(t, (video) => {
    video.duration = 2400;
  });
  const { state, estimator } = fakeEstimator();
  const track = await estimatePoseTrack(source, estimator);
  assert.ok(track.sampleFps >= 2 && track.sampleFps < 10);
  assert.ok(track.frames.length <= 12_000);
  assert.equal(state.calls, track.frames.length);
  assert.ok(track.frames.at(-1)!.t > 2399, 'covers the whole clip');
});

async function startRecording(env: ReturnType<typeof install>, signal?: AbortSignal) {
  const recording = recordSegmentClip(source, null, { start: 0, end: 1 }, { signal });
  recording.catch(() => {}); // Asserted by the caller.
  for (let index = 0; index < 20 && !env.draw; index++) await turn();
  assert.ok(env.draw, 'recording started');
  return { recording };
}

function assertCleaned(env: ReturnType<typeof install>) {
  assert.equal(env.recorders[0]!.state, 'inactive');
  assert.equal(env.stoppedTracks, 1);
  assert.equal(env.draw, undefined);
  assert.deepEqual(env.videos[0]!.log.slice(-3), released);
}

test('hiding the page rejects a stalled recording and cleans up', async (t) => {
  const env = install(t);
  const { recording } = await startRecording(env);
  env.page.hidden = true;
  env.page.dispatchEvent(new Event('visibilitychange'));
  await assert.rejects(recording);
  assertCleaned(env);
});

test('cancelling a stalled recording rejects with the reason and cleans up', async (t) => {
  const env = install(t);
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const { recording } = await startRecording(env, controller.signal);
  controller.abort(reason);
  await assert.rejects(recording, (error) => error === reason);
  assertCleaned(env);
});

test('a recording that reaches the end returns a clip', async (t) => {
  const env = install(t);
  const { recording } = await startRecording(env);
  env.videos[0]!.position = 1;
  env.draw!();
  const { blob, extension } = await recording;
  assert.ok(blob.size > 0);
  assert.equal(extension, 'webm');
  assertCleaned(env);
});

test('frameTimes returns nothing for invalid durations', () => {
  for (const duration of [Number.NaN, Infinity, -Infinity, 0, -1]) {
    assert.deepEqual(frameTimes(duration, [1]), [], String(duration));
  }
});

test('hidden lower-body outliers remain invisible without breaking track export', () => {
  assert.deepEqual(poseLandmark({ x: 0.3, y: 1.8, z: 0.1, visibility: 0.9 }), { x: -0.5, y: -0.5, visibility: 0 });
  assert.deepEqual(poseLandmark({ x: 0.3, y: 0.2, z: Number.NaN, visibility: 0.8 }), { x: 0.3, y: 0.2, visibility: 0.8 });
});

test('frameTimes stays in range on sub-frame clips and handles one requested still', () => {
  assert.deepEqual(frameTimes(4, [1, 2], 1), [2]);
  assert.deepEqual(frameTimes(4, [], 0), []);
  assert.ok(frameTimes(0.02, [0.01]).every((t) => t >= 0 && t < 0.02));
});

test('rounding cannot promote landmarks past the visibility or frame cutoff', () => {
  assert.ok(poseLandmark({ x: 0.1, y: 0.2, visibility: 0.59999 }).visibility < 0.6);
  assert.equal(poseLandmark({ x: 0.1, y: -0.00001, visibility: 1 }).visibility, 0);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const fakeLandmarker = () => ({
  closed: 0,
  close() {
    this.closed++;
  },
});
type FakeLandmarker = ReturnType<typeof fakeLandmarker>;

function landmarkerLoads() {
  const attempts = { GPU: deferred<FakeLandmarker>(), CPU: deferred<FakeLandmarker>() };
  const calls: PoseDelegate[] = [];
  const create = (delegate: PoseDelegate) => {
    calls.push(delegate);
    return attempts[delegate].promise;
  };
  return { attempts, calls, create };
}

test('an aborted signal never starts loading the pose model', async () => {
  const reason = new Error('cancelled');
  let loads = 0;
  const { create } = landmarkerLoads();
  await assert.rejects(
    loadLandmarker(async () => {
      loads++;
      return create;
    }, AbortSignal.abort(reason)),
    (error) => error === reason,
  );
  assert.equal(loads, 0);
});

test('cancelling pending imports rejects at once and creates nothing', async () => {
  for (const outcome of ['resolve', 'reject'] as const) {
    const { calls, create } = landmarkerLoads();
    const imports = deferred<typeof create>();
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const loading = loadLandmarker(() => imports.promise, controller.signal);
    controller.abort(reason);
    await assert.rejects(loading, (error) => error === reason); // Imports are still pending.
    if (outcome === 'resolve') imports.resolve(create);
    else imports.reject(new Error('late'));
    await turn();
    assert.deepEqual(calls, []);
  }
});

test('cancelling GPU creation closes a late landmarker and skips CPU', async () => {
  for (const outcome of ['resolve', 'reject'] as const) {
    const { attempts, calls, create } = landmarkerLoads();
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const loading = loadLandmarker(async () => create, controller.signal);
    await turn();
    controller.abort(reason);
    await assert.rejects(loading, (error) => error === reason);
    const late = fakeLandmarker();
    if (outcome === 'resolve') attempts.GPU.resolve(late);
    else attempts.GPU.reject(new Error('late'));
    await turn();
    assert.equal(late.closed, outcome === 'resolve' ? 1 : 0);
    assert.deepEqual(calls, ['GPU']);
  }
});

test('cancelling the CPU fallback closes its late landmarker', async () => {
  const { attempts, calls, create } = landmarkerLoads();
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const loading = loadLandmarker(async () => create, controller.signal);
  attempts.GPU.reject(new Error('no GPU'));
  await turn();
  assert.deepEqual(calls, ['GPU', 'CPU']);
  controller.abort(reason);
  await assert.rejects(loading, (error) => error === reason);
  const late = fakeLandmarker();
  attempts.CPU.resolve(late);
  await turn();
  assert.equal(late.closed, 1);
});

test('without a signal, GPU failure still falls back to CPU', async () => {
  const { attempts, calls, create } = landmarkerLoads();
  const loading = loadLandmarker(async () => create);
  attempts.GPU.reject(new Error('no GPU'));
  const landmarker = fakeLandmarker();
  attempts.CPU.resolve(landmarker);
  assert.equal(await loading, landmarker);
  assert.deepEqual(calls, ['GPU', 'CPU']);
  assert.equal(landmarker.closed, 0);
});

test('cancelling while the recorder finalizes rejects and cleans up', async (t) => {
  const env = install(t);
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const { recording } = await startRecording(env, controller.signal);
  env.videos[0]!.position = 1;
  env.draw!();
  controller.abort(reason);
  await assert.rejects(recording, (error) => error === reason);
  assertCleaned(env);
});

test('blank correction times cannot extend a reviewed annotation to video start', () => {
  assert.equal(parseTimeRange('', '15', 20), null);
  assert.equal(parseTimeRange('12', ' ', 20), null);
  assert.equal(parseTimeRange('  ', '15', 20), null);
  assert.deepEqual(parseTimeRange('0', '15', 20), { start: 0, end: 15 });
  assert.deepEqual(parseTimeRange('12', '15', 14.999), { start: 12, end: 14.999 });
  assert.equal(parseTimeRange('15', '15.001', 14.999), null);
});

test('local WebM without duration metadata seeks once past the end and returns to its original position', async () => {
  const video = Object.assign(readyVideo(), { currentSrc: source, duration: Infinity, autoSeek: false, position: 0.25 });
  const probing = resolveVideoDuration(asVideo(video));
  assert.ok(video.seeking);
  video.duration = 2.1;
  video.land(2.1);
  await turn();
  assert.ok(video.seeking);
  video.land(0.25);
  assert.equal(await probing, 2.1);
  assert.equal(video.currentTime, 0.25);
  assert.equal(video.seeking, false);
});

test('an unbounded local WebM which never reveals its length fails without estimation', async () => {
  const video = Object.assign(readyVideo(), { currentSrc: source, duration: Infinity });
  await assert.rejects(resolveVideoDuration(asVideo(video)), /duration/);
  await turn();
  assert.equal(video.currentTime, 0);
});

function installSample(t: TestContext, respond: (init: RequestInit) => Promise<Response>) {
  const state = { requests: [] as Array<{ url: string; init: RequestInit }>, created: 0, revoked: [] as string[] };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    value: { location: new URL('https://app.example/studio/') }, configurable: true, writable: true,
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    state.requests.push({ url, init });
    return respond(init);
  });
  t.mock.method(URL, 'createObjectURL', () => { state.created++; return 'blob:https://app.example/sample'; });
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { state.revoked.push(url); });
  return state;
}
const videoResponse = async () => new Response(new Blob(['video'], { type: 'video/mp4' }));

test('the bundled sample uses a restricted request and an owned object URL', async (t) => {
  const assigned: string[] = [];
  const env = install(t, (video) => {
    Object.defineProperty(video, 'src', {
      set(value: string) { assigned.push(value); Reflect.set(FakeVideo.prototype, 'src', value, video); },
    });
  });
  const state = installSample(t, videoResponse);
  assert.equal((await sampleFrames('demos/sample.mp4', null, [1])).length, 1);
  const { url, init } = state.requests[0]!;
  assert.equal(url, 'https://app.example/studio/demos/sample.mp4');
  assert.deepEqual([init.mode, init.credentials, init.redirect], ['same-origin', 'omit', 'error']);
  assert.deepEqual(assigned, ['blob:https://app.example/sample']);
  assert.deepEqual(state.revoked, assigned);
  assert.deepEqual(env.videos[0]!.log, released);
});

test('opened files are neither fetched, copied nor revoked', async (t) => {
  install(t);
  const state = installSample(t, videoResponse);
  await sampleFrames(source, null, [1]);
  assert.deepEqual([state.requests.length, state.created, state.revoked.length], [0, 0, 0]);
});

test('a sample that fails to decode releases its object URL', async (t) => {
  const env = install(t, (video) => { video.autoLoad = false; });
  const state = installSample(t, videoResponse);
  const failed = assert.rejects(sampleFrames('demos/sample.mp4', null, [1]));
  for (let index = 0; index < 20 && !env.videos.length; index++) await turn();
  env.videos[0]!.dispatchEvent(new Event('error'));
  await failed;
  assert.equal(state.revoked.length, 1);
});

test('failed sample requests open no video', async (t) => {
  const env = install(t);
  let respond = async () => new Response('', { status: 404 });
  const state = installSample(t, () => respond());
  await assert.rejects(sampleFrames('demos/sample.mp4', null, [1]), /could not be decoded/);
  respond = async () => { throw new TypeError('redirect refused'); };
  await assert.rejects(sampleFrames('demos/sample.mp4', null, [1]), /could not be decoded/);
  assert.deepEqual([env.videos.length, state.created], [0, 0]);
});

test('cancelling a sample request keeps the reason, even if a response arrives late', async (t) => {
  const env = install(t);
  const late = deferred<Response>();
  let ignoreAbort = false;
  const state = installSample(t, (init) => ignoreAbort ? late.promise : new Promise((_resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  }));
  for (ignoreAbort of [false, true]) {
    const controller = new AbortController();
    const reason = new Error('cancelled');
    const loading = assert.rejects(
      sampleFrames('demos/sample.mp4', null, [1], { signal: controller.signal }), (error) => error === reason);
    controller.abort(reason);
    if (ignoreAbort) late.resolve(await videoResponse());
    await loading;
  }
  assert.deepEqual([env.videos.length, state.created], [0, 0]);
});

test('a foreign object URL never creates a player', async (t) => {
  const env = install(t);
  await assert.rejects(sampleFrames('blob:https://other.example/123', null, [0]), /not allowed/);
  assert.equal(env.videos.length, 0);
});

test('a failed opened file leaves its URL to the caller', async (t) => {
  const assigned: string[] = [];
  const env = install(t, (video) => {
    Object.defineProperty(video, 'src', { set(value: string) { assigned.push(value); } });
  });
  const state = installSample(t, videoResponse);
  const failed = assert.rejects(sampleFrames(source, null, [1]), /could not be decoded/);
  env.videos[0]!.dispatchEvent(new Event('error'));
  await failed;
  assert.deepEqual(assigned, [source]);
  assert.deepEqual([state.requests.length, state.created, state.revoked.length], [0, 0, 0]);
  assert.deepEqual(env.videos[0]!.log, released);
});
