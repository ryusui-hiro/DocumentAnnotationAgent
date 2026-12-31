// Browser-only video helpers: pose estimation, frame sampling, overlay drawing
// and clip export. Nothing here uploads the video; MediaPipe runs in the page.
import { assetUrl } from './runtime';
import type { PoseKeypoint, PoseTrack, VideoTimeRange } from './types';
import { BLAZEPOSE_KEYPOINT_COUNT, MAX_TRACK_FRAMES, poseAt, skeletonConnections } from './videoMotion';

const blockedSource = 'This video source is not allowed. Open the file from this device instead.';

/** Resolves a video in this app's own demos folder, or returns null. */
function bundledVideoUrl(source: string): string | null {
  try {
    const page = new URL(window.location.href);
    const folder = new URL('demos/', new URL(import.meta.env?.BASE_URL || './', page));
    const url = new URL(source, page);
    // Compare protocol and host: file: pages have an opaque origin.
    const local = (item: URL) => item.protocol === page.protocol && item.host === page.host;
    if (!local(folder) || !local(url) || !url.pathname.startsWith(folder.pathname)) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    const name = url.pathname.slice(folder.pathname.length);
    return /^[\w-]+\.(mp4|webm)$/i.test(name) ? new URL(name, folder).href : null;
  } catch { return null; } // For example, about:srcdoc cannot resolve relative URLs.
}

/** Serialized origins this page's own object URLs can carry. */
function blobOwners(): string[] {
  if (typeof window === 'undefined') return [];
  const { protocol, host, origin } = window.location;
  const owners = [window.origin ?? origin];
  // Engines disagree on file: and custom-scheme pages (such as tauri:):
  // the owner can be "null" or the scheme and host.
  if (!/^(?:https?|about|blob|data):$/.test(protocol)) owners.push('null', `${protocol}//${host}`);
  return owners;
}

/** Rebuilds an object URL from a known owner and a plain token, or returns null. */
function ownBlobUrl(source: string): string | null {
  const match = /^blob:(.+)\/([\w-]{1,64})$/.exec(source);
  if (!match) return null;
  const owner = blobOwners().find((item) => item === match[1]);
  // The token grammar makes encoding an identity, so the browser still finds the blob.
  return owner === undefined ? null : `blob:${owner}/${encodeURIComponent(match[2]!)}`;
}

export function trustedVideoSource(source: string): string {
  if (/[<>"'\x00-\x20]/u.test(source)) throw new Error(blockedSource);
  if (/^blob:/i.test(source)) {
    const own = ownBlobUrl(source);
    if (own) return own;
    throw new Error(blockedSource);
  }
  if (/^data:video\/[\w.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(source)) return source;
  const bundled = bundledVideoUrl(source);
  if (bundled) return bundled;
  throw new Error(blockedSource);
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

/** MediaPipe can project hidden joints outside the schema when only the torso is in frame.
 * Keep the landmark index, but never make an invalid observation look visible. */
export function poseLandmark(point: PoseKeypoint): PoseKeypoint {
  const bounded = (n: number) => Number.isFinite(n) && n >= -0.5 && n <= 1.5;
  if (!bounded(point.x) || !bounded(point.y)) return { x: -0.5, y: -0.5, visibility: 0 };
  // Never round a hidden point up past a visibility cutoff or in from outside the image.
  const visible = point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 && Number.isFinite(point.visibility);
  const visibility = visible ? Math.max(0, Math.min(1, point.visibility)) : 0;
  return {
    x: round4(point.x), y: round4(point.y), visibility: Math.floor(visibility * 1e4) / 1e4,
    ...(point.z !== undefined && Number.isFinite(point.z) ? { z: round4(point.z) } : {}),
  };
}

export interface PoseEstimator {
  readonly model: string;
  detect(source: HTMLVideoElement | HTMLCanvasElement, timestampMs: number): PoseKeypoint[] | null;
  close(): void;
}

/** Rejects as soon as `signal` aborts. The work itself continues; a value arriving late goes to `dispose`. */
function abortable<T>(work: Promise<T>, signal?: AbortSignal, dispose?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal?.reason);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    // Both outcomes stay handled after an abort, so a late failure is never unhandled.
    work.then(
      (value) => {
        signal?.removeEventListener('abort', onAbort);
        if (!signal?.aborted) { resolve(value); return; }
        try { dispose?.(value); } catch { /* nobody is waiting for it */ }
      },
      (error) => { signal?.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

export type PoseDelegate = 'GPU' | 'CPU';

/** Tries GPU, then CPU. The caller owns the result; one that arrives after an abort is closed here. */
export async function loadLandmarker<T extends { close(): void }>(
  load: () => Promise<(delegate: PoseDelegate) => Promise<T>>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const create = await abortable(load(), signal);
  const attempt = async (delegate: PoseDelegate) => {
    signal?.throwIfAborted(); // Also prevents the CPU retry after cancellation.
    return abortable(create(delegate), signal, (late) => late.close());
  };
  try { return await attempt('GPU'); }
  catch { return await attempt('CPU'); }
}

/** Loads MediaPipe Pose Landmarker lazily; its wasm is bundled with the app, not fetched from a CDN. */
export async function createMediaPipePoseEstimator(signal?: AbortSignal): Promise<PoseEstimator> {
  const landmarker = await loadLandmarker(async () => {
    const [{ PoseLandmarker }, loader, binary] = await Promise.all([
      import('@mediapipe/tasks-vision'),
      import('@mediapipe/tasks-vision/vision_wasm_internal.js?url'),
      import('@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'),
    ]);
    const fileset = { wasmLoaderPath: loader.default, wasmBinaryPath: binary.default };
    return (delegate: PoseDelegate) => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: poseModelUrl, delegate },
      runningMode: 'VIDEO' as const, numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
  }, signal);
  let last = -1;
  return {
    model: poseModelName,
    detect(source, timestampMs) {
      // MediaPipe requires strictly increasing timestamps in VIDEO mode.
      const timestamp = Math.max(last + 1, Math.round(timestampMs)); last = timestamp;
      const result = landmarker.detectForVideo(source, timestamp);
      const pose = result.landmarks[0];
      if (!pose || pose.length < BLAZEPOSE_KEYPOINT_COUNT) return null;
      return pose.slice(0, BLAZEPOSE_KEYPOINT_COUNT).map(poseLandmark);
    },
    close() { landmarker.close(); },
  };
}

const loadTimeoutMs = 30_000;
const seekTimeoutMs = 15_000;
const recordStallMs = 10_000;
/** Browsers may round currentTime (up to 100 ms in privacy modes), so only larger differences are errors. */
const timeToleranceS = 0.1;
const seekError = 'The video could not be decoded at this position.';

/** Runs `start`, then settles once: when `ready` passes, or on a media error, abort or timeout. */
function waitForMedia(video: HTMLVideoElement, options: { events: string[]; start: () => void; ready: () => boolean; message: string; timeoutMs: number; signal?: AbortSignal }): Promise<void> {
  const { signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const listeners = new AbortController();
    const settle = (finish: () => void) => { if (listeners.signal.aborted) return; clearTimeout(timer); listeners.abort(); finish(); };
    const check = () => { try { if (options.ready()) settle(resolve); } catch (error) { settle(() => reject(error)); } };
    const fail = () => settle(() => reject(new Error(options.message)));
    // Check once more on timeout: readiness can change without another event.
    const timer = setTimeout(() => { check(); settle(() => reject(new Error('The video took too long to respond. Try again or use a shorter clip.'))); }, options.timeoutMs);
    for (const name of options.events) video.addEventListener(name, check, { signal: listeners.signal });
    video.addEventListener('error', fail, { signal: listeners.signal });
    video.addEventListener('emptied', fail, { signal: listeners.signal });
    signal?.addEventListener('abort', () => settle(() => reject(signal.reason)), { signal: listeners.signal });
    try { options.start(); if (video.error) fail(); } catch { fail(); }
  });
}

/** Reads an allowed source without credentials or redirects. Prefer an existing File to avoid a copy. */
export async function readVideoBlob(source: string, message: string, signal?: AbortSignal): Promise<Blob> {
  signal?.throwIfAborted();
  const url = trustedVideoSource(source);
  const request = new AbortController();
  const onAbort = () => request.abort(signal?.reason);
  const timer = setTimeout(() => request.abort(new Error('The video took too long to respond. Try again or use a shorter clip.')), loadTimeoutMs);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetch(url, { mode: /^https?:/i.test(url) ? 'same-origin' : 'cors', credentials: 'omit', redirect: 'error', signal: request.signal });
    if (!response.ok) throw new Error(message);
    const blob = await response.blob();
    request.signal.throwIfAborted();
    return blob;
  } catch (cause) {
    request.signal.throwIfAborted(); // Preserve the cancellation or timeout reason.
    throw new Error(message, { cause });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Object URLs created by openVideo. URLs supplied by callers are not ours to revoke. */
const ownedUrls = new WeakMap<HTMLVideoElement, string>();

function releaseVideo(video: HTMLVideoElement) {
  video.pause(); video.removeAttribute('src'); video.load();
  const owned = ownedUrls.get(video);
  if (owned) { ownedUrls.delete(video); URL.revokeObjectURL(owned); }
}

/** Opens a detached video. The caller must release it; failures release it here. */
async function openVideo(source: string, message: string, signal?: AbortSignal): Promise<HTMLVideoElement> {
  signal?.throwIfAborted();
  const trusted = trustedVideoSource(source);
  // Keep detached players independent from DOM-derived base URLs. For
  // desktop custom protocols the only packaged asset is this fixed sample.
  const local = ownBlobUrl(trusted);
  const direct=local??assetUrl('demos/video-veteran-sample.mp4');
  // Local owned files remain by reference; fetch bundled and inline data into temporary media blobs.
  const owned = !local && /^(?:https?|data):/i.test(trusted) ? URL.createObjectURL(await readVideoBlob(trusted, message, signal)) : null;
  const video = document.createElement('video');
  if (owned) ownedUrls.set(video, owned);
  try {
    await waitForMedia(video, {
      events: ['loadeddata', 'canplay'], ready: () => video.readyState >= 2, message, timeoutMs: loadTimeoutMs, signal,
      start: () => { video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = owned ?? direct; },
    });
    // An unsupported video codec can still load as audio only.
    if (!video.videoWidth || !video.videoHeight) throw new Error(message);
    await resolveVideoDuration(video, signal);
    return video;
  } catch (error) { releaseVideo(video); throw error; }
}

function createCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas rendering is unavailable.');
  return { canvas, context };
}

/** The position actually sought for `time`: the exact end of a clip has no frame. */
function seekTarget(video: HTMLVideoElement, time: number) {
  if (!Number.isFinite(time) || Number.isNaN(video.duration) || video.duration <= 0) throw new Error(seekError);
  return Math.min(Math.max(0, time), Math.max(0, video.duration - 0.001));
}

export async function seekVideo(video: HTMLVideoElement, time: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const target = seekTarget(video, time);
  if (video.error) throw new Error(seekError);
  if (!video.seeking && Math.abs(video.currentTime - target) < 0.0005 && video.readyState >= 2) return;
  await waitForMedia(video, {
    events: ['seeked', 'loadeddata', 'canplay'], message: seekError, timeoutMs: seekTimeoutMs, signal,
    start: () => { video.currentTime = target; },
    ready: () => {
      // A late event from an earlier seek arrives while this one is still running.
      if (video.seeking || video.readyState < 2) return false;
      if (!Number.isFinite(video.currentTime)) throw new Error(seekError);
      if (Math.abs(video.currentTime - target) > timeToleranceS) throw new Error(seekError);
      return true;
    },
  });
}

export class PoseDurationError extends RangeError {
  constructor(readonly reason: 'short' | 'long' | 'unknown', options?: ErrorOptions) { super('Unsupported pose track duration: ' + reason, options); }
}

/**
 * Recorder-produced local WebM files can have no stored duration. Chromium
 * discovers it on the first seek beyond the end. Probe only opened local files,
 * never live streams. Call after loadeddata and before interactive playback.
 */
export async function resolveVideoDuration(video: HTMLVideoElement, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted();
  const source = video.currentSrc || video.src;
  if (video.duration === Infinity && /^(blob:|data:video\/)/i.test(source)) {
    const original = video.currentTime;
    try {
      await waitForMedia(video, {
        events: ['seeked', 'canplay', 'durationchange'], signal, timeoutMs: seekTimeoutMs,
        start: () => { video.currentTime = 86_401; },
        ready: () => {
          if (video.seeking || video.readyState < 2) return false;
          if (!Number.isFinite(video.duration)) throw new PoseDurationError('unknown');
          return true;
        },
        message: 'Could not determine the video duration.',
      });
      if ((video.currentSrc || video.src) !== source) throw new PoseDurationError('unknown');
      await seekVideo(video, original, signal);
    } catch (cause) {
      if ((video.currentSrc || video.src) === source) {
        try { video.currentTime = original; } catch { /* the file was detached */ }
      }
      if (signal?.aborted) throw signal.reason;
      throw new PoseDurationError('unknown', { cause });
    }
  }
  if (!Number.isFinite(video.duration) || video.duration <= 0) throw new PoseDurationError('unknown');
  return video.duration;
}

/**
 * Steps through the clip by seeking (deterministic, independent of playback
 * speed) and records one pose per sample. Uses a detached video element so
 * the visible player is not disturbed.
 */
export async function estimatePoseTrack(source: string, estimator: PoseEstimator, options: { sampleFps?: number; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}): Promise<PoseTrack> {
  const video = await openVideo(source, 'This video format cannot be decoded by the browser. Try MP4 (H.264) or WebM.', options.signal);
  try {
    const requestedFps = options.sampleFps ?? 10;
    const rate = Math.min(30, Math.max(2, Number.isFinite(requestedFps) ? requestedFps : 10));
    const sampleFps = Math.min(rate, MAX_TRACK_FRAMES / video.duration);
    if (sampleFps < 2) throw new PoseDurationError('long');
    const total = sampleFps < rate ? MAX_TRACK_FRAMES : Math.floor(video.duration * sampleFps);
    if (total < 3) throw new PoseDurationError('short');
    const frames: PoseTrack['frames'] = [];
    for (let index = 0; index < total; index++) {
      const t = index / sampleFps;
      await seekVideo(video, t, options.signal);
      options.signal?.throwIfAborted();
      frames.push({ t: Number(t.toFixed(4)), keypoints: estimator.detect(video, t * 1000) });
      if (index % 5 === 0 || index === total - 1) options.onProgress?.(index + 1, total);
    }
    options.signal?.throwIfAborted();
    return { keypointFormat: 'blazepose-33', source: 'mediapipe', model: estimator.model, sampleFps, frameWidth: video.videoWidth, frameHeight: video.videoHeight, frames };
  } finally { releaseVideo(video); }
}

/** Draws the skeleton at time `t` onto a canvas sized to the displayed video. */
export function drawSkeleton(context: CanvasRenderingContext2D, track: PoseTrack | null, t: number, size: { width: number; height: number }, color = '#22d3a6') {
  context.clearRect(0, 0, size.width, size.height);
  if (!track) return;
  const points = poseAt(track.frames, t, 0.5);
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

/** JPEG stills at the given times, with the skeleton drawn in, for the model. Times past the end are labeled with the last seekable time. */
export async function sampleFrames(source: string, track: PoseTrack | null, times: number[], options: { maxSide?: number; signal?: AbortSignal; quality?: number } = {}): Promise<Array<{ t: number; imageDataUrl: string }>> {
  const video = await openVideo(source, 'The video could not be decoded for frame sampling.', options.signal);
  try {
    const scale = Math.min(1, (options.maxSide ?? 640) / Math.max(video.videoWidth, video.videoHeight));
    const { canvas, context } = createCanvas(Math.max(1, Math.round(video.videoWidth * scale)), Math.max(1, Math.round(video.videoHeight * scale)));
    const overlay = track ? createCanvas(canvas.width, canvas.height) : null;
    const frames: Array<{ t: number; imageDataUrl: string }> = [];
    for (const time of times) {
      await seekVideo(video, time, options.signal);
      options.signal?.throwIfAborted();
      const t = seekTarget(video, time);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (track && overlay) {
        drawSkeleton(overlay.context, track, t, canvas, '#22d3a6');
        context.globalAlpha = 0.85; context.drawImage(overlay.canvas, 0, 0); context.globalAlpha = 1;
      }
      frames.push({ t: Number(t.toFixed(3)), imageDataUrl: canvas.toDataURL('image/jpeg', options.quality ?? 0.72) });
    }
    return frames;
  } finally { releaseVideo(video); }
}

/** Evenly spaced sample times, plus the given anchor times (cycle boundaries), capped at `limit`. */
export function frameTimes(durationS: number, anchors: number[], limit = 24): number[] {
  const cap = Number.isFinite(limit) ? Math.min(32, Math.floor(limit)) : 24;
  if (!Number.isFinite(durationS) || durationS <= 0 || cap < 1) return [];
  if (cap === 1) return [durationS / 2];
  const evenCount = Math.min(cap, Math.max(4, Math.round(cap * 0.6)));
  const even = Array.from({ length: evenCount }, (_, index) => ((index + 0.5) / evenCount) * durationS);
  const anchorTimes = anchors.filter((time) => time > 0 && time < durationS).map((time) => Math.max(0, Math.min(durationS - 0.05, time + 0.2)));
  const merged = [...even, ...anchorTimes].sort((a, b) => a - b);
  const result: number[] = [];
  for (const time of merged) if (!result.length || time - result.at(-1)! >= Math.max(0.3, durationS / (cap * 3))) result.push(time);
  if (result.length <= cap) return result;
  return Array.from({ length: cap }, (_, index) => result[Math.round((index / (cap - 1)) * (result.length - 1))]);
}

/** Reads a File or Blob as a data URL. */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.')); reader.readAsDataURL(blob); });
}

/** Segment inputs are seconds. An empty field is not a request to restart at zero. */
export function parseTimeRange(startText: string, endText: string, duration: number): VideoTimeRange | null {
  if (!startText.trim() || !endText.trim() || !Number.isFinite(duration)) return null;
  const start = Number(startText); const end = Number(endText);
  // The editor displays hundredths, so an endpoint may round slightly past the last instant.
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= duration + 0.01 && Math.min(end, duration) > start
    ? { start, end: Math.min(end, duration) } : null;
}

export function clipRecordingSupported() {
  return typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
}

/**
 * Re-records one time range in real time through a canvas (works where
 * video.captureStream does not), optionally with the skeleton burned in.
 * Rejects instead of returning a clip that does not cover the whole range.
 */
export async function recordSegmentClip(source: string, track: PoseTrack | null, range: VideoTimeRange, options: { overlay?: boolean; signal?: AbortSignal; maxSide?: number } = {}): Promise<{ blob: Blob; extension: string }> {
  if (!clipRecordingSupported()) throw new Error('This browser cannot record clips. Export timestamps instead.');
  const { signal } = options;
  const video = await openVideo(source, 'The video could not be decoded for clip export.', signal);
  const finished = new AbortController();
  let stream: MediaStream | undefined; let recorder: MediaRecorder | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined; let frame = 0;
  try {
    const end = Number.isFinite(video.duration) ? Math.min(range.end, video.duration) : range.end;
    if (!Number.isFinite(range.end) || !Number.isFinite(end) || range.end - end > timeToleranceS || !(range.start >= 0 && end > range.start)) throw new Error('This time range is outside the video.');
    const scale = Math.min(1, (options.maxSide ?? 960) / Math.max(video.videoWidth, video.videoHeight));
    const { canvas, context } = createCanvas(Math.max(2, Math.round(video.videoWidth * scale / 2) * 2), Math.max(2, Math.round(video.videoHeight * scale / 2) * 2));
    const { canvas: overlay, context: overlayContext } = createCanvas(canvas.width, canvas.height);
    const paint = () => {
      if (video.readyState < 2) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      if (options.overlay) { drawSkeleton(overlayContext, track, video.currentTime, canvas); context.drawImage(overlay, 0, 0); }
    };
    await seekVideo(video, range.start, signal);
    signal?.throwIfAborted();
    paint();
    const mimeType = ['video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find((type) => MediaRecorder.isTypeSupported(type)) ?? '';
    stream = canvas.captureStream(30);
    const active = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 2_500_000 } : undefined);
    recorder = active;
    const chunks: Blob[] = [];
    active.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    await new Promise<void>((resolve, reject) => {
      const listen = { signal: finished.signal };
      const incomplete = () => reject(new Error('Clip recording stopped before the end of the segment. Try again.'));
      let complete = false; let last = -1;
      // Re-armed whenever playback advances, so it covers stalls in play(), drawing and stop().
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => reject(new Error('Clip recording stalled. Try again or export timestamps instead.')), recordStallMs); };
      const checkHidden = () => { if (document.hidden && !complete) reject(new Error('Clip recording needs a visible page. Keep this tab open and try again.')); };
      const draw = () => {
        if (finished.signal.aborted) return;
        try {
          const now = video.currentTime;
          if (now >= end || video.ended) {
            if (now < end - timeToleranceS) { incomplete(); return; }
            complete = true; video.pause(); arm(); active.stop(); return;
          }
          if (video.paused) { incomplete(); return; }
          paint();
          if (now > last) { last = now; arm(); }
          frame = requestAnimationFrame(draw);
        } catch (error) { reject(error); }
      };
      signal?.addEventListener('abort', () => reject(signal.reason), listen);
      document.addEventListener('visibilitychange', checkHidden, listen);
      video.addEventListener('error', () => reject(new Error('The video could not be decoded for clip export.')), listen);
      active.onerror = () => reject(new Error('The clip could not be recorded.'));
      active.onstop = () => {
        if (!complete) { incomplete(); return; }
        if (!chunks.length) { reject(new Error('The clip could not be recorded.')); return; }
        resolve();
      };

      signal?.throwIfAborted();
      checkHidden();
      if (document.hidden) return;
      arm();
      active.start(1000);
      video.play().then(
        () => {
          if (!finished.signal.aborted) draw();
        },
        () => reject(new Error('The video could not be played for clip export.')),
      );
    });
    signal?.throwIfAborted();
    const type = active.mimeType || mimeType || 'video/webm';
    return {
      blob: new Blob(chunks, { type }),
      extension: type.includes('mp4') ? 'mp4' : 'webm',
    };
  } finally {
    finished.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (recorder) { recorder.onstop = null; recorder.onerror = null; recorder.ondataavailable = null; }
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* already stopped */ }
    }
    stream?.getTracks().forEach((item) => item.stop());
    releaseVideo(video);
  }
}
