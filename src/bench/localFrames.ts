import { isTauriRuntime, shouldResolveManagedApiUrl } from '../api';
import { usesBrowserRuntime } from '../runtime';

export function canReviewFrames(apiServerUrl: string) {
  return (
    !usesBrowserRuntime(apiServerUrl) &&
    (shouldResolveManagedApiUrl(apiServerUrl, isTauriRuntime()) ||
      (!apiServerUrl.trim() && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)))
  );
}

export function timesAround(center: number, duration: number) {
  const last = Math.max(0, Math.min(86_400_000, Math.floor(duration * 1000) - 1));
  // Clamping an out-of-range neighbor onto a nearby boundary can create
  // a 1 ms interval from two views of the same decoded frame.
  const anchor = Math.max(0, Math.min(last, Math.round(center * 1000)));
  return [Math.max(0, anchor - 300), anchor, Math.min(last, anchor + 300)]
    .filter((ms, i) => i === 1 || Math.abs(ms - anchor) >= 100)
    .map((ms) => ms / 1000);
}
