import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createCodexVideoAdapter, parseVideoAnalysisRequest, runVideoAnalysis, type VideoAppServerClient } from './videoAnalyzer';
import { createLocalMeasurementAdapter } from '../src/videoAnalysis';
import { createSampleClip } from '../src/videoSample';

test('the Codex adapter sends timestamped frames as local images and grounds the answer', async () => {
  const clip = createSampleClip({ operators: ['veteran', 'trainee'] });
  const request = parseVideoAnalysisRequest({
    instruction: 'Find the veteran movements.', track: clip.track,
    frames: [{ t: 1.5, imageDataUrl: 'data:image/jpeg;base64,/9j/4AAQ' }, { t: 6, imageDataUrl: 'data:image/png;base64,iVBORw0K' }],
    clip: { dataUrl: 'data:video/mp4;base64,AAAAIGZ0eXA=' },
  });
  // Reuse the provider-free answer as the "model" output, so evidence values are real.
  const local = await createLocalMeasurementAdapter().analyze({ model: 'x', instructions: '', summaryText: (await import('../src/videoAnalysis')).motionSummaryText((await import('../src/videoAnalysis')).prepareVideoAnalysis(request).summary), frames: [], outputSchema: {} });
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  let imagePaths: string[] = [];
  let closed = 0;
  const client: VideoAppServerClient = {
    async initialize() { /* ready */ },
    async request<T>(method: string, params: Record<string, unknown>) {
      calls.push({ method, params });
      if (method === 'thread/start') return { thread: { id: 'thread-1' } } as T;
      if (method === 'turn/start') imagePaths = (params.input as Array<{ type: string; path?: string }>).filter((item) => item.type === 'localImage').map((item) => item.path!);
      return {} as T;
    },
    onNotification() { return () => undefined; },
    async onceNotification<T>() {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { turn: { status: 'completed', items: [{ type: 'agentMessage', text: local.outputText }] } } as T;
    },
    close() { closed++; },
  };
  const result = await runVideoAnalysis(request, createCodexVideoAdapter(() => client), { model: 'gpt-6.3-astra' });
  assert.equal(result.provider, 'codex-app-server');
  assert.equal(result.videoInput, 'frames');
  assert.match(result.warnings[0], /does not accept video/);
  assert.equal(result.segments.length, 2);
  const turn = calls.find((call) => call.method === 'turn/start')!;
  const input = turn.params.input as Array<{ type: string; text?: string; path?: string }>;
  assert.match(input[0].text ?? '', /untrusted data/);
  assert.match(input[0].text ?? '', /Motion summary \(JSON\)/);
  assert.deepEqual(input.filter((item) => item.type === 'text').slice(1).map((item) => item.text), ['Frame at t=1.50 s', 'Frame at t=6.00 s']);
  assert.equal(imagePaths.length, 2);
  assert.match(imagePaths[1], /\.png$/);
  assert.ok(turn.params.outputSchema, 'structured output schema is enforced');
  assert.ok(imagePaths.every((path) => !existsSync(path)), 'temporary frames are removed');
  assert.ok(closed >= 1);
});
