/** Metadata only. The native store has one application-owned recovery slot. */
export interface RecoveryCopy {
  version: string;
  savedAtMs: number;
  bytes: number;
  damaged: boolean;
}

export interface RecoveryStore {
  status(): Promise<RecoveryCopy | null>;
  read(version: string): Promise<string>;
  /** Compare and replace atomically. Null means the slot must be absent. */
  save(expected: string | null, content: string): Promise<RecoveryCopy>;
  discard(version: string): Promise<void>;
}

export type RecoveryState =
  { kind: 'off' } | { kind: 'pending' } | { kind: 'saved'; copy: RecoveryCopy } | { kind: 'failed'; error: unknown };

type Capture = () => string;
export interface Autosave {
  /** Accept an edit for lazy serialization; false means the queue was stopped or conflicted. */
  changed(capture: Capture): boolean;
  change(capture: Capture): boolean;
  /** Last acknowledged version, initially the version the user agreed to replace. */
  current(): string | null;
  /** True only after all edits, including those arriving during the save, are committed. */
  flush(): Promise<boolean>;
  /** Cancel unsent work and wait for any issued write. To keep edits, await flush first. */
  stop(): Promise<string | null>;
}

/**
 * One slot, one writer. Edits share the first timer deadline. A timed write
 * schedules another only for a newer edit. An explicit flush drains those edits
 * immediately, and all concurrent flush callers share its result.
 */
export function createAutosave(
  store: Pick<RecoveryStore, 'save'>,
  start: string | null,
  report: (state: RecoveryState) => void,
  delay = 2000,
): Autosave {
  let version = start;
  let pending: Capture | undefined;
  let untried = false;
  let closed = false;
  let draining = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: Promise<boolean> | undefined;

  const emit = (state: RecoveryState) => {
    try {
      report(state);
    } catch {
      // A view callback must not turn an acknowledged write into a retry.
    }
  };
  const disarm = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const close = () => {
    closed = true;
    pending = undefined;
    untried = false;
    disarm();
  };
  const arm = () => {
    if (closed || active || timer !== undefined || !untried) return;
    timer = setTimeout(() => {
      timer = undefined;
      void launch();
    }, delay);
  };

  async function run(): Promise<boolean> {
    try {
      do {
        const capture = pending;
        if (closed || !capture) break;
        pending = undefined;
        untried = false;
        let sent = false;
        try {
          const content = capture();
          if (closed) return false;
          sent = true;
          const copy = await store.save(version, content);
          // A successful native replacement always returns a fresh, intact version.
          if (
            !copy ||
            typeof copy.version !== 'string' ||
            !copy.version.trim() ||
            copy.version === version ||
            copy.version === 'damaged' ||
            copy.damaged !== false
          )
            throw 'conflict';
          version = copy.version; // stop() needs this even if the view has gone.
          if (!closed && !pending) emit({ kind: 'saved', copy });
        } catch (error) {
          if (closed) return false;
          if (sent && (error === 'conflict' || (error instanceof Error && error.message === 'conflict'))) {
            // A fresh queue requires explicit consent to the other writer's version.
            close();
            emit({ kind: 'failed', error: 'conflict' });
            return false;
          }
          if (!pending) {
            // Retain the failed edit for a user retry. No timer for it.
            pending = capture;
            emit({ kind: 'failed', error });
            return false;
          }
          // A newer edit superseded the failed one. Do not resurrect stale content.
        }
      } while (draining && pending && !closed);
      return !closed && !pending;
    } finally {
      active = undefined;
      draining = false;
      arm();
    }
  }

  // Publish the single-flight promise before capture, store or UI callbacks can re-enter.
  function launch() {
    disarm();
    return (active ??= Promise.resolve().then(run));
  }
  const changed = (capture: Capture) => {
    if (closed) return false;
    pending = capture;
    untried = true;
    arm();
    emit({ kind: 'pending' });
    return true;
  };

  return {
    changed,
    change: changed,
    current: () => version,
    flush() {
      if (closed) return Promise.resolve(false);
      if (!active && !pending) return Promise.resolve(true);
      draining = true;
      return launch();
    },
    async stop() {
      close();
      await active;
      return version;
    },
  };
}

/**
 * True when the window may close. A failed write returns false; the state is then
 * 'failed', so the next attempt closes. A stalled disk cannot trap the user.
 */
export async function finishBeforeClose(
  queue: Pick<Autosave, 'flush'> | undefined,
  kind: RecoveryState['kind'],
  limit = 5000, // Longer than the native 3 s lock wait.
): Promise<boolean> {
  if (!queue || kind !== 'pending') return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), limit);
  });
  try {
    return await Promise.race([queue.flush(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** True only if an idle queue's acknowledged copy was replaced, damaged or removed. */
export async function lostCopy(
  queue: Pick<Autosave, 'current'>,
  kind: () => RecoveryState['kind'],
  status: RecoveryStore['status'],
): Promise<boolean> {
  if (kind() !== 'saved') return false;
  const version = queue.current();
  try {
    const copy = await status();
    // An edit or save during the lookup makes this result obsolete.
    return kind() === 'saved' && queue.current() === version && (copy?.version ?? null) !== version;
  } catch {
    return false; // An unreadable status is not proof of replacement.
  }
}
