import type { UiLanguage } from '../settings';
import { newSession, type SketchPlanner } from './host';
import { currentOf, parseObservation, parsePatchRequest, referenceOf, SketchError, type Capabilities, type Observation, type PatchOp, type PatchRequest, type PolicyProfile, type SketchSession, type Summary } from './sketch';
import { contentHash } from './sketchFile';

type Names = Record<UiLanguage, string>;
type Recording = { kind: string; id: string; taskId: string; stepId: string; mode: Capabilities['mode']; referenceId: string; name: Names; instruction: Names; patch: PatchOp[]; observations: Array<{ regions: Array<{ name: Names }> }> };

const profile = (action: PolicyProfile['action']): PolicyProfile => ({ id: 'fake-policy-1', robot: 'fake-arm', environment: 'desk', image: [480, 640, 3], state: 8, action, units: 'm, rad', normalization: 'mean-std' });
/** What this page can do: everything behind it is a fake in this tab. */
export function fakeCapabilities(mode: Capabilities['mode'], name: string, options: { propose?: boolean; actionMismatch?: boolean } = {}): Capabilities {
  const accepts = profile([10, 7]);
  return {
    executor: { id: 'fake-arm', name, kind: 'fake' }, mode, primitives: ['box', 'point'], relations: mode === 'handoff' ? [] : ['move-to'], ...(mode === 'policy-native-action' ? { policy: profile(options.actionMismatch ? [16, 7] : [10, 7]), accepts } : {}),
    freshnessMs: 8000, stops: 'chunk-boundary', propose: options.propose ?? false, simulate: mode !== 'handoff', execute: mode !== 'handoff',
  };
}

/** Opens one of the recordings as a session of its own. */
export async function readRecording(value: unknown, language: UiLanguage, sessionId: string): Promise<{ session: SketchSession; mode: Capabilities['mode'] }> {
  const recording = value as Recording;
  if (recording?.kind !== 'astra-sketch-recording') throw new SketchError('not-a-sketch');
  const observations = recording.observations.map((item) => parseObservation({ ...item, regions: item.regions.map((region) => ({ ...region, name: region.name[language] })) }));
  for (const item of observations) if (item.image && await contentHash(item.image) !== item.contentHash) throw new SketchError('image-differs', item.id);
  const reference = referenceOf(observations.find((item) => item.id === recording.referenceId)!);
  const session = newSession({ id: sessionId, taskId: recording.taskId, stepId: recording.stepId, name: recording.name[language], instruction: recording.instruction[language], observations, reference, at: new Date().toISOString(), primitives: recording.patch });
  return { session, mode: recording.mode };
}

/** A picture of the user's own, as a session with nothing known about depth, camera or robot. */
export async function readStill(file: Blob & { name: string }, sessionId: string): Promise<SketchSession> {
  const mediaType = file.type as NonNullable<Observation['image']>['mediaType'];
  if (!['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp'].includes(mediaType) || file.size > 25_000_000) throw new SketchError('not-a-sketch');
  const bytes = new Uint8Array(await file.arrayBuffer()); let binary = ''; if (mediaType !== 'image/svg+xml') for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  const image = { mediaType, data: mediaType === 'image/svg+xml' ? new TextDecoder().decode(bytes) : btoa(binary) };
  const url = URL.createObjectURL(file); const picture = new Image();
  try { picture.src = url; await picture.decode(); } catch { throw new SketchError('unreadable', file.name); } finally { URL.revokeObjectURL(url); }
  const at = new Date().toISOString();
  const observation: Observation = { id: `still-${sessionId.slice(0, 8)}`, contentHash: await contentHash(image), cameraId: file.name, capturedAt: at, calibrationRevision: 0, width: picture.naturalWidth || 640, height: picture.naturalHeight || 480, source: 'recorded', image, regions: [] };
  return newSession({ id: sessionId, taskId: 'still', stepId: 'step-01', name: file.name.replace(/\.[^.]+$/u, ''), instruction: '', observations: [observation], reference: referenceOf(observation), at });
}

const centre = ([a, b, c, d]: readonly number[]): [number, number] => [(a! + c!) / 2, (b! + d!) / 2];
/** Fixed proposals read off the marks in the recording. No model runs. */
export function createFakePlanner(say: (names: Names, values?: Record<string, string>) => string, delayMs = 500): SketchPlanner {
  return {
    async propose(request, session, signal) {
      await new Promise<void>((done, stop) => { const timer = setTimeout(done, delayMs); signal.addEventListener('abort', () => { clearTimeout(timer); stop(new Error('aborted')); }, { once: true }); });
      const sketch = session.sketches.find((item) => item.sketchId === request.sketchId)!; const plan = sketch.revisions.find((item) => item.revision === request.basePlanRevision) ?? currentOf(sketch);
      const regions = session.observations.find((item) => item.id === request.observation.id && item.contentHash === request.observation.contentHash)?.regions ?? [];
      const of = (role: string) => regions.filter((item) => item.role === role);
      const answer = (index: number, patch: PatchOp[], summary: Summary): { request: PatchRequest; summary: Summary } => ({ summary, request: parsePatchRequest({
        schemaVersion: '0.1', type: 'sketch.patch.request', eventId: `${request.requestId}-${index}`, requestId: `${request.requestId}-${index}`, sessionId: request.sessionId, taskId: session.taskId, stepId: session.stepId, sketchId: request.sketchId,
        referenceObservationId: request.observation.id, basePlanRevision: request.basePlanRevision, observation: request.observation, displayAssetRevision: session.display.revision, viewportRevision: 0, patch, provenance: { kind: 'model', modelRunId: `fake-${request.requestId}` },
      }) });
      const inspect = of('inspect')[0];
      if (inspect) {
        const old = plan.primitives.filter((item) => item.role === 'inspect').map((item): PatchOp => ({ op: 'remove', id: item.id }));
        return [answer(1, [...old, { op: 'add', primitive: { id: `ai-${request.requestId.slice(0, 6)}`, kind: 'box', role: 'inspect', xyxy: inspect.xyxy } }], { goal: say({ ja: '{name}を検査', en: 'Inspect: {name}', 'zh-CN': '检查{name}' }, { name: inspect.name }), target: inspect.name, constraint: '', evidence: request.observation.id })];
      }
      const grasp = of('grasp')[0]; const object = of('object')[0]; const mat = of('free').at(-1); const avoid = of('keepout')[0]; const goal = plan.primitives.find((item) => item.role === 'goal');
      return [
        ...(grasp && object ? [answer(1, [{ op: 'add', primitive: { id: `grasp-${request.requestId.slice(0, 6)}`, kind: 'point', role: 'grasp', xy: centre(grasp.xyxy) } }], { goal: say({ ja: '{name}を持つ', en: 'Hold: {name}', 'zh-CN': '抓住{name}' }, { name: grasp.name }), target: object.name, constraint: '', evidence: request.observation.id })] : []),
        ...(mat && object && goal ? [answer(2, [{ op: 'update', primitive: { id: goal.id, kind: 'point', role: 'goal', xy: centre(mat.xyxy) } }], { goal: say({ ja: '{name}へ置く', en: 'Put on: {name}', 'zh-CN': '放到{name}' }, { name: mat.name }), target: object.name, constraint: avoid ? say({ ja: '{name}を避ける', en: 'Avoid: {name}', 'zh-CN': '避开{name}' }, { name: avoid.name }) : '', evidence: request.observation.id })] : []),
      ];
    },
  };
}
