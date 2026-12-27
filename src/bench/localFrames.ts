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
  const times = [-300, 0, 300].map((delta) => Math.max(0, Math.min(last, Math.round(center * 1000) + delta)) / 1000);
  return [...new Set(times)];
}
