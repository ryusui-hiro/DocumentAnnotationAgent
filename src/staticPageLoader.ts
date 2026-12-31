export class PreviewPageError extends Error {
  constructor(message: string, readonly code: 'PREVIEW_CAPACITY' | 'PREVIEW_LAYOUT_CHANGED', readonly status: number) { super(message); }
}

/** A regenerated preview may reuse known evidence only if its bytes agree. */
export function verifyPreviewLayout(expected: string | undefined, actual: string) {
  if (expected && expected !== actual) throw new PreviewPageError('The regenerated page differs from its verified layout. Previous annotations were retained, but cannot be confirmed against this preview.', 'PREVIEW_LAYOUT_CHANGED', 409);
}

/** Bounded, demand-driven page rendering. A caller abort never discards a completed page
 * or cancels another consumer of the same page. Unstarted requests are skipped. */
export function createPageLoader<T>(options: {
  pageCount: number;
  maxBytes: number;
  render: (page: number, signal: AbortSignal) => Promise<T>;
  size: (value: T) => number;
}) {
  type Job = { controller: AbortController; clients: number; promise: Promise<T> };
  const ready = new Map<number, T>();
  const jobs = new Map<number, Job>();
  let tail: Promise<unknown> = Promise.resolve();
  let bytes = 0;
  function get(page: number, signal?: AbortSignal): Promise<T> {
    if (!Number.isSafeInteger(page) || page < 1 || page > options.pageCount) return Promise.reject(new Error('Page not found.'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (ready.has(page)) return Promise.resolve(ready.get(page)!);
    let job = jobs.get(page);
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController();
      const newJob: Job = { controller, clients: 0, promise: tail.then(async () => {
        controller.signal.throwIfAborted();
        const result = await options.render(page, controller.signal);
        controller.signal.throwIfAborted();
        const length = options.size(result);
        if (length > options.maxBytes - bytes) throw new PreviewPageError('Rendered pages exceed the browser memory limit. Free previews, split the PDF or use a backend.', 'PREVIEW_CAPACITY', 413);
        bytes += length;
        ready.set(page, result);
        return result;
      }) };
      job = newJob; jobs.set(page, newJob);
      tail = newJob.promise.then(() => undefined, () => undefined).finally(() => {
        if (jobs.get(page) === newJob) jobs.delete(page);
      });
    }
    const current = job;
    current.clients++;
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      const finish = () => {
        if (finished) return false;
        finished = true; signal?.removeEventListener('abort', cancel);
        current.clients--;
        return true;
      };
      const cancel = () => {
        if (!finish()) return;
        if (!current.clients) current.controller.abort();
        reject(signal?.reason);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      current.promise.then(
        result => { if (finish()) resolve(result); },
        error => { if (finish()) reject(error); },
      );
    });
  }
  /** Wait for existing work; free only completed previews, not another caller's job. */
  function clearReady(): Promise<void> {
    const cleared = tail.then(() => { ready.clear(); bytes = 0; });
    tail = cleared;
    return cleared;
  }
  return { get, clearReady };
}

/** The next request follows the selected page, then its neighbors, then page order. */
export function nextPreviewPage(pending: number[], selected: number): number | undefined {
  if (!pending.length) return undefined;
  let index = 0;
  const priority = (page: number) => Math.abs(page - selected) <= 2 ? Math.abs(page - selected) : 3;
  for (let i = 1; i < pending.length; i++) {
    if (priority(pending[i]!) < priority(pending[index]!)) index = i;
  }
  return pending.splice(index, 1)[0];
}
