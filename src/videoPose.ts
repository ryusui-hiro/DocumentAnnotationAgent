// Browser-only video helpers: pose estimation, frame sampling, overlay drawing
// and clip export. Nothing here uploads the video; MediaPipe runs in the page.
import type { PoseKeypoint, PoseTrack, VideoTimeRange } from './types';
import { BLAZEPOSE_KEYPOINT_COUNT, poseAt, skeletonConnections } from './videoMotion';

/**
 * Video sources here are object URLs of files the user opened, inline video
 * data, or this app's own bundled samples. Refuse anything else (for example a
 * javascript: URL or another site) before it reaches a media element.
 */
export function trustedVideoSource(source: string): string {
  if (/^blob:/i.test(source)) return source;
  if (/^data:video\/[\w.+-]+;base64,/i.test(source)) return source;
  const url = new URL(source, window.location.href);
  if (url.protocol === window.location.protocol && url.host === window.location.host) return url.href;
  throw new Error('This video source is not allowed. Open the file from this device instead.');
}

/**
 * Pose model weights. MediaPipe's own hosting is the default; set
 * VITE_POSE_MODEL_URL to self-host (for offline desktop installs).
 * The full BlazePose GHUM model trades ~9 MB for better accuracy on
 * partially occluded workers than the lite variant.
 */
// Four decimals is ~0.06 px at 640 px wide, well under landmark noise, and keeps exported tracks small.
const round4 = (value: number) => Math.round(value * 1e4) / 1e4;

export const poseModelUrl = import.meta.env?.VITE_POSE_MODEL_URL?.trim()
  || 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
export const poseModelName = 'mediapipe-pose-landmarker-full@1';

export interface PoseEstimator {
  readonly model: string;
  detect(source: HTMLVideoElement | HTMLCanvasElement, timestampMs: number): PoseKeypoint[] | null;
  close(): void;
}

/** Loads MediaPipe Pose Landmarker lazily; its wasm is bundled with the app, not fetched from a CDN. */
export async function createMediaPipePoseEstimator(): Promise<PoseEstimator> {
  const [{ PoseLandmarker }, loader, binary] = await Promise.all([
    import('@mediapipe/tasks-vision'),
    import('@mediapipe/tasks-vision/vision_wasm_internal.js?url'),
    import('@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'),
  ]);
  const options = (delegate: 'GPU' | 'CPU') => ({
    baseOptions: { modelAssetPath: poseModelUrl, delegate },
    runningMode: 'VIDEO' as const, numPoses: 1,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  const fileset = { wasmLoaderPath: loader.default, wasmBinaryPath: binary.default };
  let landmarker;
  try { landmarker = await PoseLandmarker.createFromOptions(fileset, options('GPU')); }
  catch { landmarker = await PoseLandmarker.createFromOptions(fileset, options('CPU')); }
  let last = -1;
  return {
    model: poseModelName,
    detect(source, timestampMs) {
      // MediaPipe requires strictly increasing timestamps in VIDEO mode.
      const timestamp = Math.max(last + 1, Math.round(timestampMs)); last = timestamp;
      const result = landmarker.detectForVideo(source, timestamp);
      const pose = result.landmarks[0];
      if (!pose || pose.length < BLAZEPOSE_KEYPOINT_COUNT) return null;
      return pose.slice(0, BLAZEPOSE_KEYPOINT_COUNT).map((point) => ({ x: round4(point.x), y: round4(point.y), z: round4(point.z), visibility: round4(point.visibility ?? 0) }));
    },
    close() { landmarker.close(); },
  };
}

export function seekVideo(video: HTMLVideoElement, time: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const target = Math.min(Math.max(0, time), Math.max(0, (video.duration || 0) - 0.001));
    if (Math.abs(video.currentTime - target) < 0.0005 && video.readyState >= 2) { resolve(); return; }
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('The video could not be decoded at this position.')); };
    const abort = () => { cleanup(); reject(signal?.reason ?? new DOMException('Aborted', 'AbortError')); };
    const cleanup = () => { video.removeEventListener('seeked', done); video.removeEventListener('error', fail); signal?.removeEventListener('abort', abort); };
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('error', fail, { once: true });
    signal?.addEventListener('abort', abort, { once: true });
    video.currentTime = target;
  });
}

/**
 * Steps through the clip by seeking (deterministic, independent of playback
 * speed) and records one pose per sample. Uses a detached video element so
 * the visible player is not disturbed.
 */
export async function estimatePoseTrack(source: string, estimator: PoseEstimator, options: { sampleFps?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<PoseTrack> {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = trustedVideoSource(source);
  await new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('This video format cannot be decoded by the browser. Try MP4 (H.264) or WebM.')), { once: true });
  });
  const sampleFps = Math.min(30, Math.max(2, options.sampleFps ?? 10));
  const total = Math.max(1, Math.floor(video.duration * sampleFps));
  const frames: PoseTrack['frames'] = [];
  try {
    for (let index = 0; index < total; index++) {
      options.signal?.throwIfAborted();
      const t = index / sampleFps;
      await seekVideo(video, t, options.signal);
      frames.push({ t: Number(t.toFixed(4)), keypoints: estimator.detect(video, t * 1000) });
      if (index % 5 === 0 || index === total - 1) options.onProgress?.(index + 1, total);
    }
    return { keypointFormat: 'blazepose-33', source: 'mediapipe', model: estimator.model, sampleFps, frameWidth: video.videoWidth, frameHeight: video.videoHeight, frames };
  } finally { video.removeAttribute('src'); video.load(); }
}

/** Draws the skeleton at time `t` onto a canvas sized to the displayed video. */
export function drawSkeleton(context: CanvasRenderingContext2D, track: PoseTrack | null, t: number, size: { width: number; height: number }, color = '#22d3a6') {
  context.clearRect(0, 0, size.width, size.height);
  if (!track) return;
  const points = poseAt(track.frames, t, 0.4);
  if (!points) return;
  const visible = (point: PoseKeypoint | undefined) => Boolean(point && point.visibility >= 0.4);
  const scale = Math.max(1.5, Math.min(size.width, size.height) / 160);
  context.lineCap = 'round'; context.lineJoin = 'round';
  context.strokeStyle = 'rgba(10, 20, 16, 0.55)'; context.lineWidth = scale * 2.6;
  const path = () => { context.beginPath(); for (const [a, b] of skeletonConnections) { if (!visible(points[a]) || !visible(points[b])) continue; context.moveTo(points[a].x * size.width, points[a].y * size.height); context.lineTo(points[b].x * size.width, points[b].y * size.height); } };
  path(); context.stroke();
  context.strokeStyle = color; context.lineWidth = scale * 1.3; path(); context.stroke();
  context.fillStyle = '#ffffff';
  points.forEach((point, index) => {
    if (!visible(point) || (index > 0 && index < 11)) return;
    context.beginPath(); context.arc(point.x * size.width, point.y * size.height, scale * 1.4, 0, Math.PI * 2); context.fill();
  });
}

/** JPEG stills at the given times, with the skeleton drawn in, for the model. */
export async function sampleFrames(source: string, track: PoseTrack | null, times: number[], options: { maxSide?: number; signal?: AbortSignal; quality?: number } = {}): Promise<Array<{ t: number; imageDataUrl: string }>> {
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = trustedVideoSource(source);
  await new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('The video could not be decoded for frame sampling.')), { once: true });
  });
  const maxSide = options.maxSide ?? 640;
  const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale)); canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas rendering is unavailable.');
  const overlay = document.createElement('canvas'); overlay.width = canvas.width; overlay.height = canvas.height;
  const overlayContext = overlay.getContext('2d')!;
  const frames: Array<{ t: number; imageDataUrl: string }> = [];
  try {
    for (const t of times) {
      await seekVideo(video, t, options.signal);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      drawSkeleton(overlayContext, track, t, canvas, '#22d3a6');
      context.globalAlpha = 0.85; context.drawImage(overlay, 0, 0); context.globalAlpha = 1;
      frames.push({ t: Number(t.toFixed(3)), imageDataUrl: canvas.toDataURL('image/jpeg', options.quality ?? 0.72) });
    }
    return frames;
  } finally { video.removeAttribute('src'); video.load(); }
}

/** Evenly spaced sample times, plus the given anchor times (cycle boundaries), capped at `limit`. */
export function frameTimes(durationS: number, anchors: number[], limit = 24): number[] {
  const evenCount = Math.max(4, Math.min(limit, Math.round(limit * 0.6)));
  const even = Array.from({ length: evenCount }, (_, index) => ((index + 0.5) / evenCount) * durationS);
  const anchorTimes = anchors.filter((time) => time > 0 && time < durationS).map((time) => Math.min(durationS - 0.05, time + 0.2));
  const merged = [...even, ...anchorTimes].sort((a, b) => a - b);
  const result: number[] = [];
  for (const time of merged) if (!result.length || time - result.at(-1)! >= Math.max(0.3, durationS / (limit * 3))) result.push(time);
  if (result.length <= limit) return result;
  return Array.from({ length: limit }, (_, index) => result[Math.round((index / (limit - 1)) * (result.length - 1))]);
}

/** Reads a File or Blob as a data URL. */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.')); reader.readAsDataURL(blob); });
}

export function clipRecordingSupported() {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
}

/**
 * Re-records one time range in real time through a canvas (works where
 * video.captureStream does not), optionally with the skeleton burned in.
 */
export async function recordSegmentClip(source: string, track: PoseTrack | null, range: VideoTimeRange, options: { overlay?: boolean; signal?: AbortSignal; maxSide?: number } = {}): Promise<{ blob: Blob; extension: string }> {
  if (!clipRecordingSupported()) throw new Error('This browser cannot record clips. Export timestamps instead.');
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = trustedVideoSource(source);
  await new Promise<void>((resolve, reject) => {
    video.addEventListener('loadeddata', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('The video could not be decoded for clip export.')), { once: true });
  });
  const scale = Math.min(1, (options.maxSide ?? 960) / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(video.videoWidth * scale / 2) * 2); canvas.height = Math.max(2, Math.round(video.videoHeight * scale / 2) * 2);
  const context = canvas.getContext('2d')!;
  const overlay = document.createElement('canvas'); overlay.width = canvas.width; overlay.height = canvas.height;
  const overlayContext = overlay.getContext('2d')!;
  const mimeType = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
  const stream = canvas.captureStream(30);
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 2_500_000 } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
  const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
  let frame = 0;
  const draw = () => {
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    if (options.overlay) { drawSkeleton(overlayContext, track, video.currentTime, canvas); context.drawImage(overlay, 0, 0); }
    if (video.currentTime < range.end && !video.paused && !options.signal?.aborted) frame = requestAnimationFrame(draw);
    else { video.pause(); if (recorder.state !== 'inactive') recorder.stop(); }
  };
  try {
    await seekVideo(video, range.start, options.signal);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    recorder.start(250);
    await video.play();
    frame = requestAnimationFrame(draw);
    await stopped;
    options.signal?.throwIfAborted();
    const type = recorder.mimeType || mimeType || 'video/webm';
    return { blob: new Blob(chunks, { type }), extension: type.includes('mp4') ? 'mp4' : 'webm' };
  } finally {
    cancelAnimationFrame(frame); stream.getTracks().forEach((item) => item.stop());
    video.pause(); video.removeAttribute('src'); video.load();
  }
}
