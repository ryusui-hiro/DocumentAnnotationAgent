import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';
import { DEFAULT_MODEL_ID } from '../src/modelCapabilities';
import { videoAnalysisLimits, zeroTokenUsage, type VideoModelAdapter } from '../src/videoAnalysis';
import { analyzeBenchFrames, BenchFrameInputError } from './benchFrames';
import { createCodexVideoAdapter, type VideoAppServerClient } from './videoAnalyzer';

async function image(format: 'png' | 'jpeg', width = 2) {
  const data = await sharp({ create: { width, height: 2, channels: 3, background: '#3454cd' } })
    .toFormat(format)
    .toBuffer();
  return `data:image/${format};base64,${data.toString('base64')}`;
}
const answer = { observations: '対象物の位置が異なる。', uncertainty: '区間内の動作は不明。' };
const mock = (outputText = JSON.stringify(answer)): VideoModelAdapter => ({
  provider: 'codex-app-server',
  async analyze() {
    return { outputText, usage: zeroTokenUsage(), videoInput: 'frames', warnings: [] };
  },
});

test('bench review uses a read-only Codex turn with the selected frames and no key or clip', async () => {
  const frames = [
    { t: 1.234, imageDataUrl: await image('png') },
    { t: 1.5, imageDataUrl: await image('jpeg') },
  ];
  const files: string[] = [];
  const client: VideoAppServerClient = {
    async initialize() {},
    async request<T>(method: string, params: Record<string, unknown>) {
      if (method === 'thread/start') {
        assert.match(String(params.cwd), /annotation-video-/);
        assert.deepEqual(params, {
          model: DEFAULT_MODEL_ID,
          sandbox: 'read-only',
          approvalPolicy: 'never',
          cwd: params.cwd,
          ephemeral: true,
        });
        return { thread: { id: 'fixture' } } as T;
      }
      assert.equal(method, 'turn/start');
      const input = params.input as Array<{ type: string; path: string; text: string }>;
      assert.deepEqual(
        input.map((item) => item.type),
        ['text', 'text', 'localImage', 'text', 'localImage'],
      );
      assert.match(input[0].text, /Japanese/);
      assert.match(input[0].text, /untrusted data/);
      assert.match(input[0].text, /Do not use tools/);
      assert.match(input[0].text, /"frameTimesSeconds":\[1.234,1.5\]/);
      assert.match(input[0].text, /"centerSeconds":1.4/);
      assert.ok(params.outputSchema);
      for (const [i, item] of input.filter((item) => item.type === 'localImage').entries()) {
        files.push(item.path);
        assert.equal(readFileSync(item.path).toString('base64'), frames[i].imageDataUrl.split(',')[1]);
      }
      return {} as T;
    },
    onNotification() {
      return () => undefined;
    },
    async onceNotification<T>() {
      return { turn: { status: 'completed', items: [{ type: 'agentMessage', text: JSON.stringify(answer) }] } } as T;
    },
    close() {},
  };
  const result = await analyzeBenchFrames(
    { center: 1.4, frames, language: 'ja' },
    undefined,
    createCodexVideoAdapter(() => client),
  );
  assert.deepEqual(result, { ...answer, provider: 'codex-app-server', model: DEFAULT_MODEL_ID, usage: zeroTokenUsage() });
  assert.equal(files.length, 2);
  assert.ok(files.every((file) => !existsSync(file)));
});

test('invalid times, unrelated payloads and non-images fail before a model call', async () => {
  const frame = { t: 1, imageDataUrl: await image('jpeg') };
  const body = { center: 1, language: 'en', frames: [frame] };
  let calls = 0;
  const adapter: VideoModelAdapter = {
    provider: 'codex-app-server',
    async analyze() {
      calls++;
      throw new Error('Unexpected call');
    },
  };
  for (const patch of [
    { language: 'unknown' },
    { settings: {} },
    { model: 'another' },
    { center: NaN },
    { center: 0.5 },
    { joint: 'finger' },
    { joint: null },
    { center: 1.5 },
    { frames: [] },
    { frames: Array(4).fill(frame) },
    { frames: [frame, frame] },
    { frames: [frame, { ...frame, t: 0.8 }] },
    { frames: [{ ...frame, t: -1 }] },
    { frames: [{ ...frame, extra: true }] },
    ...[
      'file:///x.png',
      'data:image/jpeg;base64,/9j/',
      frame.imageDataUrl.replace('jpeg', 'png'),
      await image('png', 2049),
      'data:image/png;base64,' + 'A'.repeat(videoAnalysisLimits.frameDataUrlBytes),
    ].map((imageDataUrl) => ({ frames: [{ t: 1, imageDataUrl }] })),
  ])
    await assert.rejects(analyzeBenchFrames({ ...body, ...patch }, undefined, adapter), BenchFrameInputError);
  assert.equal(calls, 0);
});

test('joint proposals preserve frame order and enforce the chosen landmarks using arrays, not tuples', async () => {
  const imageDataUrl = await image('png');
  const frames = [1, 1.2, 1.4].map((t) => ({ t, imageDataUrl }));
  const points = [
    { x: 0, y: 0.2 },
    { x: 0.5, y: 1 },
    { x: 1, y: 0 },
  ];
  const proposals = [{ points }, { points: null }, { points: points.slice().reverse() }];
  const adapter = mock(JSON.stringify({ ...answer, proposals }));
  for (const [joint, expected] of [
    ['robot', /base joint center, pivot joint center, tip/],
    ['gripper', /leftmost fingertip, visible hinge/],
    ['leftElbow', /left shoulder, left elbow, left wrist/],
    ['rightElbow', /right shoulder, right elbow, right wrist/],
    ['leftKnee', /left hip, left knee, left ankle/],
    ['rightKnee', /right hip, right knee, right ankle/],
  ] as const) {
    const result = await analyzeBenchFrames({ frames, center: 1.2, language: 'ja', joint }, undefined, {
      ...adapter,
      async analyze(request) {
        assert.match(request.instructions, expected);
        assert.match(request.instructions, /top-left/);
        assert.match(request.instructions, /"points":null/);
        assert.match(request.instructions, /Do not estimate or state any angles/);
        assert.doesNotMatch(JSON.stringify(request.outputSchema), /prefixItems/);
        assert.deepEqual(request.outputSchema.required, ['observations', 'uncertainty', 'proposals']);
        return adapter.analyze(request);
      },
    });
    assert.deepEqual(result, {
      ...answer,
      proposals,
      provider: 'codex-app-server',
      model: DEFAULT_MODEL_ID,
      usage: zeroTokenUsage(),
    });
  }
});

test('joint results must match frame count, have exactly three unit points or null, and contain no other properties', async () => {
  const body = { center: 1, language: 'en', frames: [{ t: 1, imageDataUrl: await image('jpeg') }] };
  const joint = { ...body, joint: 'robot' };
  const p = { x: 0.5, y: 0.25 };
  const hidden = { points: null };
  const output = (proposals: unknown) => mock(JSON.stringify({ ...answer, proposals }));
  await assert.rejects(analyzeBenchFrames(body, undefined, output([hidden])));
  await assert.rejects(analyzeBenchFrames(joint, undefined, mock()));
  for (const proposals of [
    [],
    [hidden, hidden],
    [null],
    [{}],
    [{ ...hidden, angle: 45 }],
    ...[
      [p, p],
      [p, p, p, p],
      [p, p, null],
      [p, p, { x: '0', y: 0 }],
      [p, p, { ...p, z: 2 }],
      [p, p, { ...p, x: -0.01 }],
      [p, p, { ...p, y: 1.01 }],
    ].map((points) => [{ points }]),
  ])
    await assert.rejects(analyzeBenchFrames(joint, undefined, output(proposals)));
  const result = await analyzeBenchFrames(joint, undefined, output([hidden]));
  assert.deepEqual('proposals' in result && result.proposals, [hidden]);
});

test('single-frame review supports the last seekable instant, rejects invalid output and honors cancellation', async () => {
  const body = { center: 2.0018, language: 'zh-CN', frames: [{ t: 2, imageDataUrl: await image('png') }] };
  assert.equal((await analyzeBenchFrames(body, undefined, mock())).observations, answer.observations);
  for (const text of [
    'not json',
    '{}',
    JSON.stringify({ ...answer, command: 'go' }),
    JSON.stringify({ ...answer, uncertainty: '' }),
  ]) {
    await assert.rejects(analyzeBenchFrames(body, undefined, mock(text)));
  }
  const controller = new AbortController();
  const adapter = mock();
  await assert.rejects(
    analyzeBenchFrames(body, controller.signal, {
      ...adapter,
      async analyze(request) {
        assert.equal(request.signal, controller.signal);
        controller.abort();
        return adapter.analyze(request);
      },
    }),
    { name: 'AbortError' },
  );
  await assert.rejects(analyzeBenchFrames(body, controller.signal, adapter), { name: 'AbortError' });
});
