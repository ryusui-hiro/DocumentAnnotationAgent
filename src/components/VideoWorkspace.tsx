import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Download, Eye, Film, LoaderCircle, Pause, Pencil, PersonStanding, Play, Sparkles, StopCircle, Upload, X } from 'lucide-react';
import { apiFetch } from '../api';
import { readResponseJson } from '../responseJson';
import { missingApiKey, requestModel } from '../settings';
import { useI18n } from '../i18n';
import { escapeCsvCell } from '../csv';
import { safeExtractionName } from '../extraction';
import { mergeVideoSegmentResults, reviewVideoSegment, videoSegmentRecord, videoSegmentStatus, type VideoReviewDecision } from '../documentAnnotations';
import type { AppSettings, PoseTrack, ProviderId, TokenUsage, VeteranAspect, VeteranAssessment, VideoSegmentAnnotation } from '../types';
import { buildMotionSeries, idleIntervals, motionMetricCatalog, scoreVeteranLikeness, trackCycles, type MotionFeatures, type MotionMetricKey } from '../videoMotion';
import { poseTrackSchema, referenceFeatures, type VideoAnalysisResult } from '../videoAnalysis';
import { modelCapabilities, videoCapableModelLabels, videoUnavailableReason } from '../modelCapabilities';
import { readVideoBlob, PoseDurationError, parseTimeRange, resolveVideoDuration, blobToDataUrl, clipRecordingSupported, createMediaPipePoseEstimator, drawSkeleton, estimatePoseTrack, frameTimes, recordSegmentClip, sampleFrames, trustedVideoSource } from '../videoPose';
import './video-workspace.css';

const PoseStudio = lazy(() => import('../bench/PoseStudio'));

export type VideoSession = {
  id: string;
  fileName: string;
  url: string;
  file?: File;
  demo?: boolean;
  durationS: number;
  width: number;
  height: number;
  track: PoseTrack | null;
  segments: VideoSegmentAnnotation[];
  reference?: { label: string; track: PoseTrack; features: MotionFeatures };
  result?: Omit<VideoAnalysisResult, 'segments'>;
  instruction?: string;
};

type Props = {
  session: VideoSession;
  settings: AppSettings;
  apiKey: string;
  headerSlot: HTMLElement | null;
  sidebarList: React.ReactNode;
  onUpdate: (id: string, update: (value: VideoSession) => VideoSession) => void;
  onOpenFile: () => void;
  onOpenSettings?: () => void;
  onUsage?: (provider: ProviderId, model: string, usage: TokenUsage) => void;
  onBusyChange: (busy: boolean) => void;
  onPoseStudy?: (file: File) => void;
  onSampleReference?: () => PoseTrack;
};

const aspects: VeteranAspect[] = ['posture', 'timing', 'economy', 'consistency', 'safety'];
const maxClipBytes = 20 * 1024 * 1024;
const formatTime = (seconds: number) => {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, '0')}`;
};
const formatMetric = (key: string, value: number) => {
  const unit = motionMetricCatalog[key as MotionMetricKey]?.unit ?? '';
  if (unit === 'ratio') return `${Math.round(value * 100)}%`;
  if (unit === 'deg') return `${value.toFixed(0)}°`;
  if (unit === 's') return `${value.toFixed(1)} s`;
  if (unit === 'score') return value.toFixed(2);
  if (unit === 'count') return Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${value.toFixed(2)} ${unit}`;
};
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function VideoWorkspace({ session, settings, apiKey, headerSlot, sidebarList, onUpdate, onOpenFile, onOpenSettings, onUsage, onBusyChange, onSampleReference, onPoseStudy }: Props) {
  const { tr, language } = useI18n();
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const referenceInput = useRef<HTMLInputElement>(null);
  const keypointInput = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const durationProbe = useRef<AbortController | null>(null);
  useEffect(() => () => durationProbe.current?.abort(), [session.url]);
  const [poseTime, setPoseTime] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [showSkeleton, setShowSkeleton] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; label: string; start: string; end: string; assessment: VeteranAssessment; note: string } | null>(null);
  const [task, setTask] = useState<{ kind: 'pose' | 'reference' | 'run' | 'clips'; label: string; done?: number; total?: number } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [measureOnly, setMeasureOnly] = useState(false);
  const [labelsText, setLabelsText] = useState('');
  const defaultInstruction = tr({
    ja: 'この作業で熟練者らしい動きを見つけてください。各区間の動作名と、姿勢・タイミング・動作の無駄のなさ・ばらつきの少なさ・安全面のどこが熟練者らしいかを根拠付きで示してください。',
    en: 'Find the movements that look like a veteran\'s in this task. Name each action and explain, with evidence, what about posture, timing, economy of motion, consistency and safety reads as veteran-like.',
    'zh-CN': '找出这项作业中像熟练工的动作。为每个片段命名动作，并结合依据说明姿势、节奏、动作经济性、一致性和安全方面哪些地方像熟练工。',
  });
  const instruction = session.instruction ?? defaultInstruction;
  const busy = task !== null;
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => { setSelectedId(null); setEditing(null); setTime(0); setPlaying(false); setError(''); }, [session.id]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);

  const series = useMemo(() => session.track ? buildMotionSeries(session.track) : null, [session.track]);
  const cycles = useMemo(() => series ? trackCycles(series) : null, [series]);
  const idle = useMemo(() => series ? idleIntervals(series.t, series.handSpeed, undefined, undefined, series.tracked) : [], [series]);
  const trackedShare = series ? series.tracked.filter(Boolean).length / Math.max(1, series.tracked.length) : 0;
  const duration = session.durationS || (series ? series.t.at(-1) ?? 0 : 0);
  const segments = session.segments;
  const pending = segments.filter((segment) => videoSegmentStatus(segment) === 'needs_review');
  const confirmed = segments.filter((segment) => ['auto', 'approved', 'corrected'].includes(videoSegmentStatus(segment)));
  const selected = segments.find((segment) => segment.id === selectedId) ?? null;
  const current = segments.find((segment) => time >= segment.timeRange.start && time < segment.timeRange.end && !segment.rejected);
  // The capability table decides whether the clip can be sent; frames, skeleton and measurements are always sent.
  const model = requestModel(settings);
  const clipUnavailable = videoUnavailableReason(model, settings.provider);
  const videoCapable = clipUnavailable === null;
  const modelLabel = modelCapabilities(model)?.label ?? model;
  const exportReady = segments.length > 0 && pending.length === 0 && !busy;
  const primary: 'pose' | 'run' | 'review' | 'export' = !session.track ? 'pose' : !segments.length ? 'run' : pending.length ? 'review' : 'export';
  const providerName = settings.provider === 'codex-app-server' ? 'Codex App Server' : settings.provider === 'azure-openai' ? 'Azure OpenAI' : settings.provider === 'openai-compatible' ? 'Compatible API' : 'OpenAI API';
  const clipNote = clipUnavailable === 'model'
    ? tr({ ja: '{model}は動画を受け付けないため、骨格入りのフレームと計測値だけを送ります。動画も送るには設定で{models}を選んでください。', en: '{model} doesn’t accept video, so it gets frames with the skeleton and the measurements only. To send the clip too, choose {models} in Settings.', 'zh-CN': '{model} 不接受视频，因此只发送带骨架的帧和测量值。若要同时发送视频，请在设置中选择 {models}。' }, { model: modelLabel, models: videoCapableModelLabels().join(' / ') })
    : clipUnavailable === 'provider'
      ? tr({ ja: '{provider}では動画を送れないため、{model}には骨格入りのフレームと計測値だけを送ります。動画も送るにはOpenAI APIかOpenAI互換APIを選んでください。', en: '{provider} can’t carry video, so {model} gets frames with the skeleton and the measurements only. To send the clip too, choose OpenAI API or a compatible API.', 'zh-CN': '{provider} 无法传送视频，因此 {model} 只收到带骨架的帧和测量值。若要同时发送视频，请选择 OpenAI API 或兼容 API。' }, { provider: providerName, model: modelLabel })
      : '';
  const assessmentName = (value: VeteranAssessment) => ({
    veteran: tr({ ja: '熟練', en: 'Veteran', 'zh-CN': '熟练' }), developing: tr({ ja: '習熟中', en: 'Developing', 'zh-CN': '熟练中' }),
    novice: tr({ ja: '未熟', en: 'Novice', 'zh-CN': '新手' }), unclear: tr({ ja: '判定不可', en: 'Unclear', 'zh-CN': '无法判断' }),
  })[value];
  const assessmentLabel = (segment: VideoSegmentAnnotation) => segment.detail.assessment === 'unclear'
    ? assessmentName('unclear')
    : assessmentName(segment.detail.assessment) + ' ' + Math.round(segment.detail.veteranLikeness * 100);
  const aspectName = (value: VeteranAspect) => ({
    posture: tr({ ja: '姿勢', en: 'Posture', 'zh-CN': '姿势' }), timing: tr({ ja: 'タイミング', en: 'Timing', 'zh-CN': '节奏' }),
    economy: tr({ ja: '無駄のなさ', en: 'Economy', 'zh-CN': '经济性' }), consistency: tr({ ja: '一貫性', en: 'Consistency', 'zh-CN': '一致性' }),
    safety: tr({ ja: '安全', en: 'Safety', 'zh-CN': '安全' }),
  })[value];

  // Keep the skeleton overlay in step with playback and seeking.
  useEffect(() => {
    const video = videoRef.current; const canvas = canvasRef.current;
    if (!video || !canvas) return;
    let frame = 0;
    const render = () => {
      cancelAnimationFrame(frame);
      const rect = video.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      // Fit the overlay to the letterboxed picture inside the element.
      const aspect = (video.videoWidth || session.width || 16) / (video.videoHeight || session.height || 9);
      const width = Math.min(rect.width, rect.height * aspect); const height = width / aspect;
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
      canvas.style.left = `${(rect.width - width) / 2}px`; canvas.style.top = `${(rect.height - height) / 2}px`;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) { canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio); }
      const context = canvas.getContext('2d');
      if (context) {
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        drawSkeleton(context, showSkeleton ? session.track : null, video.currentTime, { width, height }, current?.color ?? '#22d3a6');
      }
      setTime(video.currentTime);
      if (!video.paused) frame = requestAnimationFrame(render);
    };
    const onPlay = () => { setPlaying(true); render(); };
    const onPause = () => { setPlaying(false); render(); };
    video.addEventListener('play', onPlay); video.addEventListener('pause', onPause);
    video.addEventListener('seeked', render); video.addEventListener('loadeddata', render);
    const observer = new ResizeObserver(render); observer.observe(video);
    render();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); video.removeEventListener('play', onPlay); video.removeEventListener('pause', onPause); video.removeEventListener('seeked', render); video.removeEventListener('loadeddata', render); };
  }, [session.track, session.width, session.height, showSkeleton, current?.color]);
  useEffect(() => { if (videoRef.current) videoRef.current.playbackRate = rate; }, [rate]);

  const seek = (seconds: number) => { const video = videoRef.current; if (!video) return; video.currentTime = Math.min(Math.max(0, seconds), Math.max(0, duration - 0.02)); setTime(video.currentTime); };
  const togglePlay = () => { const video = videoRef.current; if (!video) return; if (video.paused) void video.play(); else video.pause(); };
  const focusSegment = (segment: VideoSegmentAnnotation, play = false) => {
    setSelectedId(segment.id); seek(segment.timeRange.start + 0.01);
    if (play) void videoRef.current?.play();
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-segment-id="${CSS.escape(segment.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const stepSegment = (direction: 1 | -1) => {
    const visible = segments.filter((segment) => !segment.rejected);
    if (!visible.length) return;
    const index = visible.findIndex((segment) => segment.id === selectedId);
    const next = index < 0 ? (direction > 0 ? visible.find((segment) => segment.timeRange.start > time) ?? visible[0] : [...visible].reverse().find((segment) => segment.timeRange.end <= time) ?? visible.at(-1)!) : visible[(index + direction + visible.length) % visible.length];
    focusSegment(next);
  };
  const nextToReview = () => {
    if (!pending.length) return;
    const after = pending.find((segment) => segment.timeRange.start > (selected?.timeRange.start ?? -1)) ?? pending[0];
    focusSegment(after);
  };
  const update = (change: (value: VideoSession) => VideoSession) => onUpdate(session.id, change);
  const loadVideoMetadata = async (video: HTMLVideoElement) => {
    const probe = new AbortController();
    durationProbe.current?.abort(); durationProbe.current = probe;
    const src = video.currentSrc;
    try {
      const durationS = await resolveVideoDuration(video, probe.signal);
      if (!probe.signal.aborted && src === video.currentSrc) update(value => ({ ...value, durationS, width: video.videoWidth, height: video.videoHeight }));
    } catch {
      if (!probe.signal.aborted && src === video.currentSrc) setError(tr({ ja: '動画の長さを確認できません。MP4（H.264）で保存して開き直してください。', en: 'Cannot read the video duration. Save as MP4 (H.264) and try again.', 'zh-CN': '无法读取视频时长。请保存为 MP4（H.264）后重试。' }));
    }
  };
  const decide = (segment: VideoSegmentAnnotation, decision: VideoReviewDecision) => {
    update((value) => ({ ...value, segments: value.segments.map((item) => item.id === segment.id ? reviewVideoSegment(item, decision) : item).sort((a, b) => a.timeRange.start - b.timeRange.start) }));
    setEditing(null);
  };
  const startEditing = (segment: VideoSegmentAnnotation) => setEditing({ id: segment.id, label: segment.label, start: segment.timeRange.start.toFixed(2), end: segment.timeRange.end.toFixed(2), assessment: segment.detail.assessment, note: segment.note });
  const saveCorrection = (segment: VideoSegmentAnnotation) => {
    if (!editing) return;
    const timeRange = parseTimeRange(editing.start, editing.end, duration);
    if (!timeRange) { setError(tr({ ja: '開始は終了より前に、動画の長さの範囲で入力してください。', en: 'Enter a start before the end, within the video length.', 'zh-CN': '请输入早于结束时间、且在视频长度内的开始时间。' })); return; }
    decide(segment, { action: 'correct', patch: { label: editing.label, note: editing.note, timeRange, assessment: editing.assessment } });
  };

  const stop = () => abortRef.current?.abort();
  const runPose = async (target: 'main' | 'reference', file?: File) => {
    if (busy) return;
    const abort = new AbortController(); abortRef.current = abort; setError('');
    const url = target === 'main' ? session.url : URL.createObjectURL(file!);
    setTask({ kind: target === 'main' ? 'pose' : 'reference', label: tr({ ja: '姿勢推定の準備中', en: 'Loading the pose model', 'zh-CN': '正在加载姿态模型' }) });
    let estimator: Awaited<ReturnType<typeof createMediaPipePoseEstimator>> | undefined;
    try {
      estimator = await createMediaPipePoseEstimator(abort.signal);
      const track = await estimatePoseTrack(url, estimator, {
        sampleFps: 10, signal: abort.signal,
        onProgress: (done, total) => setTask({ kind: target === 'main' ? 'pose' : 'reference', label: tr({ ja: '骨格を推定中', en: 'Estimating skeleton', 'zh-CN': '正在估计骨架' }), done, total }),
      });
      if (!track.frames.some((frame) => frame.keypoints)) throw new Error(tr({ ja: '人物を検出できませんでした。作業者の全身か上半身が映っている動画を選んでください。', en: 'No person was detected. Choose footage where the worker\'s body is visible.', 'zh-CN': '未检测到人物。请选择能看到作业者身体的视频。' }));
      if (target === 'main') update((value) => ({ ...value, track }));
      else update((value) => ({ ...value, reference: { label: file!.name, track, features: referenceFeatures(track) } }));
    } catch (cause) {
      if (abort.signal.aborted) return;
      if (cause instanceof PoseDurationError) {
        setError({
          short: tr({ ja: '0.3秒以上の動画を選んでください。', en: 'Choose a video that is at least 0.3 seconds long.', 'zh-CN': '请选择时长至少为 0.3 秒的视频。' }),
          long: tr({ ja: '骨格の推定は100分までです。動画を分割してから開いてください。', en: 'Split the video into clips of at most 100 minutes to estimate poses.', 'zh-CN': '请将视频拆分为不超过 100 分钟的片段，再进行姿态估计。' }),
          unknown: tr({ ja: '動画の長さを読み取れません。MP4（H.264）で保存して開き直してください。', en: 'Cannot read the video duration. Save as MP4 (H.264) and try again.', 'zh-CN': '无法读取视频时长。请保存为 MP4（H.264）后重试。' }),
        }[cause.reason]);
      } else setError(cause instanceof Error ? cause.message : String(cause));
    } finally { estimator?.close(); if (target === 'reference') URL.revokeObjectURL(url); setTask(null); }
  };
  const importKeypoints = async (file: File, target: 'main' | 'reference') => {
    setError('');
    try {
      const parsed = poseTrackSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success && parsed.error.issues.some(issue => issue.code === 'custom' || (issue.path[0] === 'frames' && issue.code === 'too_big'))) {
        throw new Error(tr({ ja: '骨格の時刻は重複のない昇順にし、指定のサンプリング頻度で12,000点以内に収めてください。', en: 'Check that pose times increase strictly and the requested sampling rate gives at most 12,000 frames.', 'zh-CN': '请确保骨架时间严格递增，且按指定采样率不超过 12,000 帧。' }));
      }
      if (!parsed.success) throw new Error(tr({ ja: 'BlazePose 33点形式の骨格JSONではありません。', en: 'This is not a 33-point BlazePose keypoint file.', 'zh-CN': '这不是 33 点 BlazePose 骨架 JSON。' }));
      const track = { ...parsed.data, source: 'imported' as const };
      if (target === 'main') update((value) => ({ ...value, track }));
      else update((value) => ({ ...value, reference: { label: file.name, track, features: referenceFeatures(track) } }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  const run = async () => {
    if (busy || !session.track || instruction.trim().length < 2) return;
    if (!measureOnly && missingApiKey(settings, apiKey)) { onOpenSettings?.(); setError(tr({ ja: '設定にAPIエンドポイントとキーを入力してください。', en: 'Enter your API endpoint and key in Settings to run AI.', 'zh-CN': '请在设置中输入 API 端点和密钥以运行 AI。' })); return; }
    const abort = new AbortController(); abortRef.current = abort; setError(''); setNotice('');
    const actionLabels = [...new Set(labelsText.split(/\n|,|、/u).map((label) => label.trim()).filter(Boolean))].slice(0, 24);
    try {
      const times = frameTimes(duration, cycles?.boundaries ?? [], 24);
      setTask({ kind: 'run', label: tr({ ja: 'フレームを抽出中', en: 'Sampling frames', 'zh-CN': '正在抽取帧' }) });
      const frames = measureOnly ? [] : await sampleFrames(session.url, session.track, times, { signal: abort.signal });
      let clip: { dataUrl: string } | undefined;
      if (!measureOnly && videoCapable) {
        const blob: Blob = session.file ?? await readVideoBlob(session.url, tr({ ja: '動画を解析できませんでした。', en: 'The video could not be analyzed.', 'zh-CN': '无法分析视频。' }), abort.signal);
        const type = blob.type || 'video/mp4';
        if (blob.size <= maxClipBytes && /^video\/(mp4|webm|quicktime)$/u.test(type)) clip = { dataUrl: (await blobToDataUrl(blob)).replace(/^data:[^;]+;/u, `data:${type};`) };
        else setNotice(tr({ ja: 'この動画は{size} MBを超えるかMP4・WebM・MOV以外のため、フレームと計測値だけを送ります。', en: 'This video is over {size} MB or not MP4, WebM or MOV, so only frames and measurements are sent.', 'zh-CN': '该视频超过 {size} MB 或不是 MP4、WebM、MOV，因此只发送帧和测量值。' }, { size: String(Math.floor(maxClipBytes / 1_000_000)) }));
      }
      setTask({ kind: 'run', label: measureOnly ? tr({ ja: '計測中', en: 'Measuring', 'zh-CN': '正在测量' }) : tr({ ja: '{model} が解析中', en: '{model} is analyzing', 'zh-CN': '{model} 正在分析' }, { model: settings.model }) });
      const response = await apiFetch('/api/ai/video-analysis', {
        method: 'POST', signal: abort.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoId: session.id, instruction, track: session.track, frames, ...(clip ? { clip } : {}),
          ...(session.reference ? { reference: { track: session.reference.track, label: session.reference.label } } : {}),
          ...(actionLabels.length ? { actionLabels } : {}), model, measureOnly, settings: { ...settings, apiKey },
        }),
      }, settings.apiServerUrl);
      const result = await readResponseJson<VideoAnalysisResult & { error?: string }>(response);
      if (!response.ok) throw new Error(result.error || tr({ ja: '動画を解析できませんでした。', en: 'The video could not be analyzed.', 'zh-CN': '无法分析视频。' }));
      const { segments: incoming, ...meta } = result;
      update((value) => ({ ...value, segments: mergeVideoSegmentResults(value.segments, incoming), result: meta }));
      if (result.usage?.totalTokens && result.provider !== 'local-measurement') onUsage?.(result.provider as ProviderId, result.model, result.usage);
      setSelectedId(null);
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setTask(null); }
  };

  const baseName = safeExtractionName(session.fileName.replace(/\.[^.]+$/u, ''));
  const exportJson = () => {
    setExportOpen(false);
    const payload = {
      schemaVersion: 1,
      video: { videoId: session.id, fileName: session.fileName, durationS: duration, width: session.width, height: session.height },
      analysis: session.result ? { model: session.result.model, provider: session.result.provider, videoInput: session.result.videoInput, generatedAt: session.result.generatedAt, warnings: session.result.warnings, referenceComparison: session.result.referenceComparison, motion: session.result.motion } : null,
      reference: session.reference ? { label: session.reference.label, features: session.reference.features } : null,
      documentAnnotations: segments.map((segment) => videoSegmentRecord(session.id, undefined, segment)),
    };
    download(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `${baseName}-video-segments.json`);
  };
  const exportCsv = () => {
    setExportOpen(false);
    const metrics: MotionMetricKey[] = ['cycleCount', 'meanCycleTimeS', 'cycleTimeCv', 'idleRatio', 'submovementsPerCycle', 'smoothnessLdlj', 'trajectoryRms', 'trunkFlexionP90Deg', 'stoopRatio', 'overheadRatio', 'trackedRatio', 'veteranScore'];
    const rows = [
      ['id', 'start_s', 'end_s', 'duration_s', 'action', 'step', 'status', 'assessment', 'veteran_likeness', 'confidence', 'rationale', 'unverified_evidence', 'review_reason', ...metrics],
      ...segments.map((segment) => [
        segment.id, segment.timeRange.start.toFixed(2), segment.timeRange.end.toFixed(2), (segment.timeRange.end - segment.timeRange.start).toFixed(2), segment.label, segment.detail.step ?? '',
        videoSegmentStatus(segment), segment.detail.assessment, segment.detail.assessment === 'unclear' ? '' : segment.detail.veteranLikeness, segment.confidence ?? '',
        segment.detail.rationale.map((item) => `[${item.aspect}] ${item.claim}`).join(' '),
        segment.detail.rationale.flatMap((item) => item.evidence.filter((evidence) => evidence.verified === false).map((evidence) => `${evidence.metric}: claimed ${evidence.claimed}, measured ${evidence.value}`)).join('; '),
        segment.reviewReason ?? '', ...metrics.map((metric) => segment.detail.features[metric] ?? ''),
      ]),
    ];
    download(new Blob(['﻿' + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${baseName}-video-segments.csv`);
  };
  const exportTimestamps = () => {
    setExportOpen(false);
    const vtt = (seconds: number) => { const hours = Math.floor(seconds / 3600); const minutes = Math.floor((seconds % 3600) / 60); return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${(seconds % 60).toFixed(3).padStart(6, '0')}`; };
    const chapters = ['WEBVTT', '', ...confirmed.flatMap((segment, index) => [`${index + 1}`, `${vtt(segment.timeRange.start)} --> ${vtt(segment.timeRange.end)}`, `${segment.label} — ${assessmentLabel(segment)}`, ''])].join('\n');
    const quoted = `'${session.fileName.replaceAll("'", "'\\''")}'`;
    const script = ['#!/bin/sh', '# Cuts the confirmed segments with ffmpeg. Run next to the source video.', ...confirmed.map((segment, index) => `ffmpeg -y -ss ${segment.timeRange.start.toFixed(3)} -to ${segment.timeRange.end.toFixed(3)} -i ${quoted} -c copy '${String(index + 1).padStart(2, '0')}-${safeExtractionName(segment.label)}.mp4'`)].join('\n');
    void import('jszip').then(async ({ default: JSZip }) => {
      const archive = new JSZip(); archive.file('chapters.vtt', chapters); archive.file('cut-segments.sh', script, { unixPermissions: '755' });
      download(await archive.generateAsync({ type: 'blob', platform: 'UNIX' }), `${baseName}-timestamps.zip`);
    });
  };
  const exportClips = async () => {
    setExportOpen(false);
    if (busy || !confirmed.length) return;
    const abort = new AbortController(); abortRef.current = abort; setError('');
    try {
      const { default: JSZip } = await import('jszip'); const archive = new JSZip();
      for (const [index, segment] of confirmed.entries()) {
        setTask({ kind: 'clips', label: tr({ ja: 'クリップを書き出し中', en: 'Recording clips', 'zh-CN': '正在导出片段' }), done: index, total: confirmed.length });
        const { blob, extension } = await recordSegmentClip(session.url, session.track, segment.timeRange, { overlay: showSkeleton, signal: abort.signal });
        archive.file(`${String(index + 1).padStart(2, '0')}-${safeExtractionName(segment.label)}-${segment.timeRange.start.toFixed(1)}s.${extension}`, blob);
      }
      archive.file('segments.json', JSON.stringify(confirmed.map((segment) => videoSegmentRecord(session.id, undefined, segment)), null, 2));
      const zip = await archive.generateAsync({ type: 'blob' });
      abort.signal.throwIfAborted();
      download(zip, `${baseName}-clips.zip`);
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setTask(null); }
  };
  const exportKeypoints = () => { setExportOpen(false); if (session.track) download(new Blob([JSON.stringify(session.track)], { type: 'application/json' }), `${baseName}-keypoints.json`); };

  const onTimelinePointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    seek(((event.clientX - rect.left) / rect.width) * duration);
  };
  const onKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select') || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === ' ' || event.key === 'k') { if (event.key === ' ' && target.closest('button')) return; togglePlay(); }
    else if (event.key === 'ArrowLeft') seek(time - (event.shiftKey ? 0.1 : 1));
    else if (event.key === 'ArrowRight') seek(time + (event.shiftKey ? 0.1 : 1));
    else if (event.key === 'j' || event.key === 'n') stepSegment(1);
    else if (event.key === 'p') stepSegment(-1);
    else return;
    event.preventDefault();
  };

  const sparkline = (values: number[], max: number, className: string) => {
    if (!series || !values.length || !duration) return null;
    const step = Math.max(1, Math.floor(values.length / 600));
    const runs: string[][] = [];
    for (let i = 0; i < values.length; i++) {
      if (!series.tracked[i]) continue;
      if (!series.tracked[i - 1]) runs.push([]);
      else if (i % step && series.tracked[i + 1]) continue;
      runs.at(-1)!.push(`${(series.t[i] / duration * 1000).toFixed(1)},${(30 - Math.min(1, values[i] / max) * 28).toFixed(1)}`);
    }
    return runs.map((points, i) => points.length > 1 && <polyline key={i} points={points.join(' ')} className={className} />);
  };
  const percent = (seconds: number) => `${Math.min(100, Math.max(0, (seconds / Math.max(0.001, duration)) * 100))}%`;
  const taskProgress = task?.total ? Math.round(((task.done ?? 0) / task.total) * 100) : null;
  const trackLabel = !session.track ? '' : session.track.source === 'synthetic' ? tr({ ja: 'サンプルの正解骨格', en: 'Sample ground truth', 'zh-CN': '样本真实骨架' }) : session.track.source === 'imported' ? tr({ ja: '読み込んだ骨格', en: 'Imported keypoints', 'zh-CN': '导入的骨架' }) : 'MediaPipe Pose';
  const exportMenu = <div className="ocr-export-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setExportOpen(false); }} onKeyDown={(event) => { if (event.key === 'Escape') setExportOpen(false); }}>
    <button className={`ocr-button${exportReady ? ' ocr-dark' : ''}`} disabled={busy || (!segments.length && !session.track)} onClick={() => setExportOpen(!exportOpen)} aria-haspopup="menu" aria-expanded={exportOpen} data-testid="video-export"><Download size={15} />{tr({ ja: '書き出す', en: 'Export', 'zh-CN': '导出' })}<ChevronDown size={13} /></button>
    {exportOpen && <div className="ocr-export-menu" role="menu">
      {!!segments.length && <>
        <div role="group" aria-label={tr({ ja: '確定した区間', en: 'Confirmed segments', 'zh-CN': '已确认的片段' })}>
          <div className="ocr-export-group" aria-hidden="true"><span>{tr({ ja: '確定した区間', en: 'Confirmed segments', 'zh-CN': '已确认的片段' })}</span><b>{confirmed.length}</b></div>
          {pending.length > 0 && <p className="ocr-export-caveat" aria-hidden="true"><CircleAlert size={12} />{tr({ ja: '要確認の{count}件は含まれません', en: '{count} awaiting review are left out', 'zh-CN': '不含待审核的 {count} 条' }, { count: pending.length })}</p>}
          <button role="menuitem" disabled={!confirmed.length || !clipRecordingSupported()} onClick={() => void exportClips()}>{tr({ ja: '短いクリップ（ZIP）', en: 'Short clips (ZIP)', 'zh-CN': '短片段（ZIP）' })}</button>
          <button role="menuitem" disabled={!confirmed.length} onClick={exportTimestamps}>{tr({ ja: 'タイムスタンプ（VTT・ffmpeg）', en: 'Timestamps (VTT, ffmpeg)', 'zh-CN': '时间戳（VTT、ffmpeg）' })}</button>
        </div>
        <div role="group" aria-label={tr({ ja: 'すべての区間', en: 'All segments', 'zh-CN': '全部片段' })}>
          <div className="ocr-export-group" aria-hidden="true"><span>{tr({ ja: 'すべての区間', en: 'All segments', 'zh-CN': '全部片段' })}</span><b>{segments.length}</b></div>
          <button role="menuitem" onClick={exportJson}>JSON</button><button role="menuitem" onClick={exportCsv}>CSV</button>
        </div>
      </>}
      <button role="menuitem" disabled={!session.track} onClick={exportKeypoints}>{tr({ ja: '骨格キーポイント（JSON）', en: 'Keypoints (JSON)', 'zh-CN': '骨架关键点（JSON）' })}</button>
    </div>}
  </div>;

  return <>
    {headerSlot && createPortal(exportMenu, headerSlot)}
    {poseTime !== null && onPoseStudy && <Suspense fallback={null}><PoseStudio key={session.id} session={session} center={poseTime} apiServerUrl={settings.apiServerUrl}
      onClose={() => setPoseTime(null)} onSeek={seek} onOpen={onPoseStudy} /></Suspense>}
    <input ref={referenceInput} className="visually-hidden" type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v,.json" data-testid="reference-file-input" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; if (/\.json$/iu.test(file.name)) void importKeypoints(file, 'reference'); else void runPose('reference', file); }} />
    <input ref={keypointInput} className="visually-hidden" type="file" accept=".json,application/json" data-testid="keypoint-file-input" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importKeypoints(file, 'main'); }} />
    <aside className="ocr-documents vid-side" aria-label={tr({ ja: '動画と骨格', en: 'Video and skeleton', 'zh-CN': '视频与骨架' })}>
      <div className="ocr-doc-head">
        <h1 title={session.fileName}>{session.fileName}</h1>
        <p className="ocr-file-meta">{session.fileName.split('.').pop()?.toUpperCase()} · {formatTime(duration)}{session.width ? ` · ${session.width}×${session.height}` : ''}</p>
      </div>
      {sidebarList}
      <button className="ocr-button ocr-open-file" onClick={onOpenFile} disabled={busy}><Upload size={14} />{tr({ ja: 'ファイルを開く', en: 'Open file', 'zh-CN': '打开文件' })}</button>
      {onPoseStudy && <button className="ocr-button ocr-open-file" data-testid="pose-launch" disabled={busy || !session.width || !session.height || !Number.isFinite(duration) || duration <= 0 || duration > 86400}
        onClick={() => {videoRef.current?.pause(); setPoseTime(videoRef.current?.currentTime ?? time);}}><PersonStanding size={15}/>{tr({ja:'姿勢を計測 · 人／ロボット',en:'Measure human or robot pose','zh-CN':'测量人体或机器人姿态'})}</button>}
      <section className="vid-step" aria-labelledby="vid-skeleton-heading">
        <h2 id="vid-skeleton-heading"><span className={`vid-step-mark${session.track ? ' is-done' : ''}`}>{session.track ? <Check size={11} /> : '1'}</span>{tr({ ja: '骨格', en: 'Skeleton', 'zh-CN': '骨架' })}</h2>
        {session.track ? <dl className="vid-facts">
          <div><dt>{tr({ ja: '取得元', en: 'Source', 'zh-CN': '来源' })}</dt><dd>{trackLabel}</dd></div>
          <div><dt>{tr({ ja: '骨格の記録頻度', en: 'Pose sample rate', 'zh-CN': '骨架采样率' })}</dt><dd>{Number(session.track.sampleFps.toFixed(3))} Hz</dd></div>
          <div><dt>{tr({ ja: '追跡率', en: 'Tracked', 'zh-CN': '跟踪率' })}</dt><dd className={trackedShare < 0.6 ? 'is-warn' : ''}>{Math.round(trackedShare * 100)}%</dd></div>
          <div><dt>{tr({ ja: '周期', en: 'Cycle', 'zh-CN': '周期' })}</dt><dd>{cycles?.period ? `${cycles.period.toFixed(1)} s × ${cycles.ranges?.length ?? 0}` : '—'}</dd></div>
          <div><dt>{tr({ ja: '作業する手', en: 'Working hand', 'zh-CN': '作业手' })}</dt><dd>{series?.dominant === 'left' ? tr({ ja: '左', en: 'Left', 'zh-CN': '左' }) : tr({ ja: '右', en: 'Right', 'zh-CN': '右' })}</dd></div>
        </dl> : task?.kind === 'pose' ? null :
          <button className={`ocr-button${primary === 'pose' ? ' ocr-dark' : ''}`} disabled={busy} onClick={() => void runPose('main')} data-testid="estimate-pose"><PersonStanding size={14} />{tr({ ja: '骨格を推定', en: 'Estimate skeleton', 'zh-CN': '估计骨架' })}</button>}
        <p className="vid-privacy"><Eye size={12} />{tr({
          ja: '姿勢推定は端末内で行い、標準モデル（約9 MB）はGoogleから取得します。MediaPipeは使用状況や処理性能の統計をGoogleに送ることがあります。',
          en: 'Pose estimation runs on this device. The default model (about 9 MB) is downloaded from Google. MediaPipe may send usage and performance metrics to Google.',
          'zh-CN': '姿态估计在本机进行。默认模型（约 9 MB）从 Google 下载。MediaPipe 可能会向 Google 发送使用情况和性能统计数据。',
        })}</p>
        {(task?.kind === 'pose') && <div className="vid-task" role="status"><LoaderCircle className="spin" size={13} /><span>{task.label}{taskProgress !== null ? ` ${taskProgress}%` : ''}</span><button className="ocr-text-button" onClick={stop}>{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button></div>}
        <div className="vid-inline-actions">
          <button className="ocr-text-button" disabled={busy} onClick={() => keypointInput.current?.click()}>{tr({ ja: '骨格JSONを読み込む', en: 'Import keypoints', 'zh-CN': '导入骨架 JSON' })}</button>
          {session.track && session.track.source !== 'synthetic' && <button className="ocr-text-button" disabled={busy} onClick={() => void runPose('main')}>{tr({ ja: '再推定', en: 'Re-estimate', 'zh-CN': '重新估计' })}</button>}
        </div>
      </section>
      <section className="vid-step" aria-labelledby="vid-reference-heading">
        <h2 id="vid-reference-heading"><span className={`vid-step-mark${session.reference ? ' is-done' : ''}`}>{session.reference ? <Check size={11} /> : '2'}</span>{tr({ ja: '熟練者の手本', en: 'Veteran reference', 'zh-CN': '熟练工示范' })}<small>{tr({ ja: '任意', en: 'Optional', 'zh-CN': '可选' })}</small></h2>
        {session.reference ? <>
          <p className="vid-reference-name" title={session.reference.label}><Film size={12} />{session.reference.label}</p>
          <dl className="vid-facts">
            <div><dt>{tr({ ja: '周期', en: 'Cycle', 'zh-CN': '周期' })}</dt><dd>{session.reference.features.meanCycleTimeS.toFixed(1)} s</dd></div>
            <div><dt>{tr({ ja: '待ち', en: 'Idle', 'zh-CN': '等待' })}</dt><dd>{Math.round(session.reference.features.idleRatio * 100)}%</dd></div>
          </dl>
          <button className="ocr-text-button" disabled={busy} onClick={() => update((value) => ({ ...value, reference: undefined }))}>{tr({ ja: '外す', en: 'Remove', 'zh-CN': '移除' })}</button>
        </> : task?.kind === 'reference' ? <div className="vid-task" role="status"><LoaderCircle className="spin" size={13} /><span>{task.label}{taskProgress !== null ? ` ${taskProgress}%` : ''}</span><button className="ocr-text-button" onClick={stop}>{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button></div> : <div className="vid-inline-actions">
          <button className="ocr-text-button" disabled={busy} onClick={() => referenceInput.current?.click()}>{tr({ ja: '手本の動画を選ぶ', en: 'Choose a clip', 'zh-CN': '选择示范视频' })}</button>
          {session.demo && onSampleReference && <button className="ocr-text-button" disabled={busy} data-testid="use-sample-reference" onClick={() => { const track = onSampleReference(); update((value) => ({ ...value, reference: { label: tr({ ja: 'サンプルの熟練者', en: 'Sample veteran', 'zh-CN': '样本熟练工' }), track, features: referenceFeatures(track) } })); }}>{tr({ ja: 'サンプルの熟練者', en: 'Sample veteran', 'zh-CN': '样本熟练工' })}</button>}
        </div>}
      </section>
    </aside>
    <main className="ocr-viewer vid-viewer" onKeyDown={onKey}>
      <div className="ocr-viewer-toolbar">
        <div className="vid-transport">
          <button onClick={togglePlay} aria-label={playing ? tr({ ja: '一時停止', en: 'Pause', 'zh-CN': '暂停' }) : tr({ ja: '再生', en: 'Play', 'zh-CN': '播放' })} data-testid="video-play">{playing ? <Pause size={15} /> : <Play size={15} />}</button>
          <span className="vid-clock"><b>{formatTime(time)}</b> / {formatTime(duration)}</span>
        </div>
        <div className="ocr-pager">
          <button disabled={!segments.length} onClick={() => stepSegment(-1)} aria-label={tr({ ja: '前の区間', en: 'Previous segment', 'zh-CN': '上一个片段' })} title="P"><ChevronLeft size={16} /></button>
          <span>{current ? <b className="vid-current" style={{ '--seg-color': current.color } as CSSProperties}>{current.label}</b> : <span>{segments.length ? tr({ ja: '{count}区間', en: '{count} segments', 'zh-CN': '{count} 个片段' }, { count: segments.length }) : '—'}</span>}</span>
          <button disabled={!segments.length} onClick={() => stepSegment(1)} aria-label={tr({ ja: '次の区間', en: 'Next segment', 'zh-CN': '下一个片段' })} title="J"><ChevronRight size={16} /></button>
        </div>
        <div className="ocr-view-controls">
          <button className={showSkeleton ? 'is-active' : ''} aria-pressed={showSkeleton} disabled={!session.track} onClick={() => setShowSkeleton(!showSkeleton)}><PersonStanding size={15} /><span>{tr({ ja: '骨格', en: 'Skeleton', 'zh-CN': '骨架' })}</span></button>
          <i aria-hidden="true" />
          <select className="vid-rate" aria-label={tr({ ja: '再生速度', en: 'Playback speed', 'zh-CN': '播放速度' })} value={rate} onChange={(event) => setRate(Number(event.target.value))}>{[0.25, 0.5, 1, 1.5, 2].map((value) => <option key={value} value={value}>{value}×</option>)}</select>
        </div>
      </div>
      <div className="vid-stage" ref={stageRef}>
        <video ref={videoRef} src={trustedVideoSource(session.url)} playsInline muted preload="auto" data-testid="video-player" onClick={togglePlay}
          onLoadedMetadata={(event) => { if (Number.isFinite(event.currentTarget.duration) && (!session.durationS || !session.width)) void loadVideoMetadata(event.currentTarget); }}
          onLoadedData={(event) => { if (event.currentTarget.duration === Infinity) void loadVideoMetadata(event.currentTarget); }} />
        <canvas ref={canvasRef} className="vid-overlay" aria-hidden="true" />
      </div>
      <div className="vid-timeline-wrap">
        <div className="vid-timeline" role="slider" tabIndex={0} aria-label={tr({ ja: 'タイムライン', en: 'Timeline', 'zh-CN': '时间轴' })} aria-valuemin={0} aria-valuemax={Math.round(duration * 10) / 10} aria-valuenow={Math.round(time * 10) / 10} aria-valuetext={formatTime(time)}
          onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); onTimelinePointer(event); }} onPointerMove={(event) => { if (event.buttons === 1) onTimelinePointer(event); }}>
          <div className="vid-lane vid-segment-lane">
            {segments.map((segment, index) => {
              const status = videoSegmentStatus(segment);
              return <button key={segment.id} className={`vid-segment is-${status}${segment.id === selectedId ? ' is-selected' : ''}`} style={{ left: percent(segment.timeRange.start), width: `calc(${percent(segment.timeRange.end - segment.timeRange.start)} - 2px)`, '--seg-color': segment.color ?? '#6b7280' } as CSSProperties}
                onPointerDown={(event) => event.stopPropagation()} onClick={() => focusSegment(segment)} title={`${segment.label} · ${formatTime(segment.timeRange.start)}–${formatTime(segment.timeRange.end)}`}>
                <span>{index + 1}</span>
              </button>;
            })}
          </div>
          {series && <svg className="vid-lane vid-signal" viewBox="0 0 1000 32" preserveAspectRatio="none" aria-hidden="true">
            {idle.map((interval) => <rect key={interval.start} x={interval.start / duration * 1000} width={(interval.end - interval.start) / duration * 1000} y="0" height="32" className="vid-idle" />)}
            {sparkline(series.handSpeed, 3, 'vid-speed')}
            {sparkline(series.trunkFlexion, 90, 'vid-trunk')}
          </svg>}
          {cycles?.boundaries.map((boundary) => <i key={boundary} className="vid-cycle" style={{ left: percent(boundary) }} />)}
          <i className="vid-playhead" style={{ left: percent(time) }} />
        </div>
        {series && <div className="vid-legend" aria-hidden="true"><span className="is-speed">{tr({ ja: '手の速さ', en: 'Hand speed', 'zh-CN': '手速' })}</span><span className="is-trunk">{tr({ ja: '前傾', en: 'Trunk lean', 'zh-CN': '前倾' })}</span><span className="is-idle">{tr({ ja: '静止', en: 'Still', 'zh-CN': '静止' })}</span><span className="is-cycle">{tr({ ja: '周期', en: 'Cycle', 'zh-CN': '周期' })}</span></div>}
      </div>
    </main>
    <aside className="ocr-inspector vid-inspector" aria-label={tr({ ja: '指示と区間', en: 'Instruction and segments', 'zh-CN': '指令与片段' })}>
      <section className="ocr-instruction">
        <div className="ocr-inspector-heading"><h2>{tr({ ja: '何を見つけますか？', en: 'What do you need?', 'zh-CN': '你想找到什么？' })}</h2></div>
        <label className="visually-hidden" htmlFor="vid-instruction">{tr({ ja: '指示', en: 'Instruction', 'zh-CN': '指令' })}</label>
        <textarea id="vid-instruction" value={instruction} maxLength={4000} disabled={busy} onChange={(event) => update((value) => ({ ...value, instruction: event.target.value }))} />
        <details className="ocr-label-rules">
          <summary><span>{tr({ ja: '動作名を指定 · 任意', en: 'Action names · optional', 'zh-CN': '动作名称 · 可选' })}</span></summary>
          <textarea className="vid-labels" aria-label={tr({ ja: '動作名（1行に1つ）', en: 'Action names, one per line', 'zh-CN': '动作名称（每行一个）' })} value={labelsText} disabled={busy} onChange={(event) => setLabelsText(event.target.value)} placeholder={'Pick part\nPlace on fixture\nFasten'} />
        </details>
        <div className="ocr-run-row">
          <select className="vid-mode" aria-label={tr({ ja: '解析方法', en: 'Analysis', 'zh-CN': '分析方式' })} value={measureOnly ? 'measure' : 'ai'} disabled={busy} onChange={(event) => setMeasureOnly(event.target.value === 'measure')} data-testid="video-mode">
            <option value="ai">{`${providerName} · ${modelLabel}${videoCapable ? '' : ` (${tr({ ja: 'フレームのみ', en: 'frames only', 'zh-CN': '仅帧' })})`}`}</option>
            <option value="measure">{tr({ ja: '計測のみ（AIなし）', en: 'Measure only (no AI)', 'zh-CN': '仅测量（不用 AI）' })}</option>
          </select>
          {task?.kind === 'run' ? <button className="ocr-button" onClick={stop}><StopCircle size={14} />{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button>
            : <button className={`ocr-button${primary === 'run' ? ' ocr-dark' : ''}`} data-testid="run-video" disabled={busy || !session.track || instruction.trim().length < 2} onClick={() => void run()}><Sparkles size={14} />{segments.length ? tr({ ja: 'もう一度実行', en: 'Run again', 'zh-CN': '重新运行' }) : tr({ ja: '実行', en: 'Run', 'zh-CN': '运行' })}</button>}
        </div>
        {!measureOnly && clipNote && <p className="vid-privacy vid-clip-note" role="note" data-testid="video-clip-unavailable"><CircleAlert size={12} /><span>{clipNote}{onOpenSettings && <> <button className="ocr-text-button" disabled={busy} onClick={onOpenSettings}>{tr({ ja: '設定を開く', en: 'Open Settings', 'zh-CN': '打开设置' })}</button></>}</span></p>}
        {task?.kind === 'run' && <div className="vid-task" role="status"><LoaderCircle className="spin" size={13} /><span>{task.label}</span></div>}
        {task?.kind === 'clips' && <div className="vid-task" role="status"><LoaderCircle className="spin" size={13} /><span>{task.label} {(task.done ?? 0) + 1}/{task.total}</span><button className="ocr-text-button" onClick={stop}>{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button></div>}
      </section>
      <section className="ocr-review">
        {pending.length > 0 ? <div className="ocr-review-bar"><span><CircleAlert size={15} />{tr({ ja: '要確認', en: 'To review', 'zh-CN': '待审核' })}<b>{pending.length}</b></span><button className={`ocr-button${primary === 'review' ? ' ocr-dark' : ''}`} onClick={nextToReview} data-testid="next-video-review">{tr({ ja: '次の要確認へ', en: 'Next to review', 'zh-CN': '下一条待审核' })}<ArrowRight size={14} /></button></div>
          : segments.length > 0 && <div className="ocr-review-bar is-done"><span><CircleCheck size={15} />{tr({ ja: 'すべて確定', en: 'All confirmed', 'zh-CN': '全部已确认' })}<b>{confirmed.length}</b></span></div>}
        {session.result?.referenceComparison && <p className="vid-comparison">{session.result.referenceComparison}</p>}
        <div className="ocr-results-heading"><h3>{tr({ ja: '区間', en: 'Segments', 'zh-CN': '片段' })}<span>{segments.length}</span></h3></div>
        <div className="ocr-results" ref={listRef}>{segments.length ? segments.map((segment, index) => {
          const status = videoSegmentStatus(segment); const open = segment.id === selectedId; const editingThis = editing?.id === segment.id;
          const measured = scoreVeteranLikeness(segment.detail.features as MotionFeatures, session.reference?.features);
          return <article key={segment.id} data-segment-id={segment.id} className={`ocr-result vid-result is-${status}${open ? ' is-selected' : ''}${status === 'needs_review' ? ' needs-review' : ''}`} style={{ '--block-color': segment.color ?? '#6b7280' } as CSSProperties}>
            <button className="ocr-result-title" aria-expanded={open} onClick={() => { if (open) setSelectedId(null); else focusSegment(segment); }}>
              <span className="ocr-result-number">{index + 1}</span><b>{segment.label}</b>
              <span className={`vid-badge is-${segment.detail.assessment}`}>{assessmentLabel(segment)}</span>
              {status === 'needs_review' ? <span className="ocr-review-badge">{tr({ ja: '要確認', en: 'Review', 'zh-CN': '待审核' })}</span> : status === 'rejected' ? <span className="ocr-result-origin is-rejected">{tr({ ja: '却下', en: 'Rejected', 'zh-CN': '已拒绝' })}</span> : status === 'approved' || status === 'corrected' ? <Check className="vid-confirmed" size={14} aria-label={status} /> : null}
              <ChevronDown size={14} />
            </button>
            <p className="vid-range">{formatTime(segment.timeRange.start)}–{formatTime(segment.timeRange.end)}</p>
            {open && <div className="ocr-result-detail vid-detail">
              {segment.reviewReason && status === 'needs_review' && <p className="ocr-review-reason"><CircleAlert size={13} />{segment.reviewReason}</p>}
              {measured.assessment === 'unclear' ? <p className="vid-privacy">{tr({ ja: '骨格や手の動きを十分に計測できず、熟練度は判定できません。', en: 'Insufficient pose or movement data to assess this segment.', 'zh-CN': '骨架或运动数据不足，无法评估该片段。' })}</p> : <div className="vid-aspects" aria-label={tr({ ja: '計測した熟練度', en: 'Measured veteran-likeness', 'zh-CN': '测得的熟练度' })}>
                {aspects.map((aspect) => <div key={aspect} className="vid-aspect"><span>{aspectName(aspect)}</span><i><b style={{ width: `${Math.round(measured.aspects[aspect] * 100)}%` }} /></i><em>{Math.round(measured.aspects[aspect] * 100)}</em></div>)}
              </div>}
              {segment.detail.rationale.map((item, itemIndex) => <div className="vid-rationale" key={itemIndex}>
                <h4>{aspectName(item.aspect)}</h4>
                <p>{item.claim}</p>
                {item.evidence.length > 0 && <ul>{item.evidence.map((evidence) => <li key={evidence.metric} className={evidence.verified === false ? 'is-unverified' : ''} title={motionMetricCatalog[evidence.metric as MotionMetricKey]?.description}>
                  <code>{evidence.metric}</code><b>{formatMetric(evidence.metric, evidence.value)}</b>
                  {evidence.reference !== undefined && <span>{tr({ ja: '手本', en: 'ref', 'zh-CN': '示范' })} {formatMetric(evidence.metric, evidence.reference)}</span>}
                  {evidence.verified === false && <span className="vid-claimed"><CircleAlert size={11} />{tr({ ja: 'AIの値', en: 'AI said', 'zh-CN': 'AI 给出' })} {formatMetric(evidence.metric, evidence.claimed ?? 0)}</span>}
                </li>)}</ul>}
              </div>)}
              {segment.detail.keyFrameTimes.length > 0 && <div className="vid-keyframes">{segment.detail.keyFrameTimes.map((keyTime) => <button key={keyTime} onClick={() => seek(keyTime)}>{formatTime(keyTime)}</button>)}</div>}
              {editingThis ? <div className="vid-edit">
                <label>{tr({ ja: '動作名', en: 'Action', 'zh-CN': '动作' })}<input value={editing.label} maxLength={120} onChange={(event) => setEditing({ ...editing, label: event.target.value })} /></label>
                <div className="vid-edit-row">
                  <label>{tr({ ja: '開始 (秒)', en: 'Start (s)', 'zh-CN': '开始（秒）' })}<input inputMode="decimal" value={editing.start} onChange={(event) => setEditing({ ...editing, start: event.target.value })} /></label>
                  <label>{tr({ ja: '終了 (秒)', en: 'End (s)', 'zh-CN': '结束（秒）' })}<input inputMode="decimal" value={editing.end} onChange={(event) => setEditing({ ...editing, end: event.target.value })} /></label>
                  <label>{tr({ ja: '判定', en: 'Assessment', 'zh-CN': '判定' })}<select value={editing.assessment} onChange={(event) => setEditing({ ...editing, assessment: event.target.value as VeteranAssessment })}>{(['veteran', 'developing', 'novice', 'unclear'] as const).map((value) => <option key={value} value={value}>{assessmentName(value)}</option>)}</select></label>
                </div>
                <label>{tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' })}<textarea value={editing.note} maxLength={2000} onChange={(event) => setEditing({ ...editing, note: event.target.value })} /></label>
                <div className="ocr-result-actions"><button className="ocr-confirm" onClick={() => saveCorrection(segment)}><Check size={13} />{tr({ ja: '修正して確定', en: 'Save correction', 'zh-CN': '保存修正' })}</button><button onClick={() => setEditing(null)}>{tr({ ja: 'キャンセル', en: 'Cancel', 'zh-CN': '取消' })}</button></div>
              </div> : <div className="ocr-result-actions">
                {status !== 'approved' && status !== 'corrected' && <button className="ocr-confirm" disabled={busy} onClick={() => decide(segment, { action: 'approve' })} data-testid="approve-segment"><Check size={13} />{tr({ ja: '承認', en: 'Approve', 'zh-CN': '批准' })}</button>}
                <button disabled={busy} onClick={() => startEditing(segment)}><Pencil size={13} />{tr({ ja: '修正', en: 'Correct', 'zh-CN': '修正' })}</button>
                <button disabled={busy} onClick={() => focusSegment(segment, true)}><Play size={13} />{tr({ ja: '再生', en: 'Play', 'zh-CN': '播放' })}</button>
                {status !== 'rejected' && <button className="ocr-result-delete" disabled={busy} onClick={() => decide(segment, { action: 'reject' })} data-testid="reject-segment"><X size={13} />{tr({ ja: '却下', en: 'Reject', 'zh-CN': '拒绝' })}</button>}
              </div>}
            </div>}
            {!open && status === 'needs_review' && <div className="ocr-result-quick">
              {segment.reviewReason && <p className="ocr-review-reason"><CircleAlert size={13} />{segment.reviewReason}</p>}
              <button className="ocr-confirm" disabled={busy} onClick={() => decide(segment, { action: 'approve' })}><Check size={13} />{tr({ ja: '承認', en: 'Approve', 'zh-CN': '批准' })}</button>
              <button className="ocr-result-delete" disabled={busy} onClick={() => decide(segment, { action: 'reject' })}><X size={13} />{tr({ ja: '却下', en: 'Reject', 'zh-CN': '拒绝' })}</button>
            </div>}
          </article>;
        }) : <div className="ocr-no-results"><Film size={22} /><p>{session.track ? tr({ ja: '指示を実行すると、ここに区間が並びます。', en: 'Run the instruction to list segments here.', 'zh-CN': '运行指令后，片段会显示在这里。' }) : tr({ ja: '先に骨格を推定します。', en: 'Estimate the skeleton first.', 'zh-CN': '请先估计骨架。' })}</p></div>}</div>
      </section>
      {session.result && <div className="ocr-quality-note">
        {session.result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
        <small>{session.result.model} · {session.result.videoInput === 'clip' ? tr({ ja: '動画＋フレーム', en: 'clip + frames', 'zh-CN': '视频 + 帧' }) : tr({ ja: 'フレーム', en: 'frames', 'zh-CN': '帧' })} · {new Date(session.result.generatedAt).toLocaleString(language)}{session.result.usage?.totalTokens ? ` · ${session.result.usage.totalTokens.toLocaleString(language)} tokens` : ''}</small>
      </div>}
    </aside>
    {(error || notice) && <div className={`ocr-notice${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}><span>{error || notice}</span><button aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={() => { setError(''); setNotice(''); }}><X size={15} /></button></div>}
  </>;
}
