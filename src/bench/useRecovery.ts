import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { z } from 'zod';
import { isTauriRuntime } from '../api';
import type { Book } from './notebook';
import { finishBeforeClose, lostCopy, createAutosave, type RecoveryCopy, type RecoveryState, type RecoveryStore } from './recovery';

const copySchema = z.object({
  version: z.string().min(1),
  savedAtMs: z.number().nonnegative(),
  bytes: z.number().nonnegative(),
  damaged: z.boolean(),
});
/** Throws for anything but a real status, such as a test double returning a URL. */
export const parseStatus = (value: unknown): RecoveryCopy | null => copySchema.nullable().parse(value);

const codes = ['conflict', 'damaged', 'forbidden', 'missing', 'too_large', 'unavailable'];
export const isRecoveryCode = (error: unknown) => typeof error === 'string' && codes.includes(error);

const store: RecoveryStore = {
  status: async () => parseStatus(await invoke('recovery_status')),
  read: async (version) => z.string().parse(await invoke('recovery_read', { version })),
  save: async (expected, content) => copySchema.parse(await invoke('recovery_save', { expected, content })),
  discard: async (version) => {
    await invoke('recovery_discard', { version });
  },
};
type Saver = ReturnType<typeof createAutosave>;
export type Recovery = ReturnType<typeof useRecovery>;

/** `capture` must close over one render's book, never a mutable "current book". */
export function useRecovery(open: boolean, book: Book | undefined, dirty: boolean, capture?: () => string) {
  const saver = useRef<Saver | undefined>(undefined);
  const latest = useRef(capture);
  const visible = useRef(open);
  const kind = useRef<RecoveryState['kind']>('off');
  const epoch = useRef(0);
  const lookup = useRef(0);
  const stopping = useRef<Promise<unknown>>(Promise.resolve());
  const [ready, setReady] = useState(false);
  const [checking, check] = useState(false);
  const [on, setOn] = useState(false);
  const [found, setFound] = useState<RecoveryCopy | null>(null);
  const [state, setState] = useState<RecoveryState>({ kind: 'off' });

  const show = (next: RecoveryState) => {
    kind.current = next.kind;
    setState(next);
  };
  const refresh = async () => {
    const request = ++lookup.current;
    await stopping.current;
    const copy = await store.status();
    if (request === lookup.current) setFound(copy);
    return copy;
  };
  /** Ends consent synchronously. The last copy stays on disk. */
  const leave = () => {
    epoch.current++;
    check(false);
    const old = saver.current;
    saver.current = undefined;
    setOn(false);
    show({ kind: 'off' });
    if (!old) return;
    stopping.current = old.stop().catch(() => null);
    void refresh().catch(() => undefined);
  };
  const enable = (expected: string | null) => {
    const take = latest.current;
    if (!take) return;
    leave();
    const next: Saver = createAutosave(
      store,
      expected,
      (value) => {
        if (saver.current !== next) return;
        show(value);
        if (value.kind === 'saved') setFound(value.copy);
      },
      750,
    );
    saver.current = next;
    setOn(true);
    next.changed(take);
    void next.flush();
  };
  /** `confirm` runs only when an existing copy would be replaced. */
  const start = async (confirm: (go: () => void) => void) => {
    if (checking) return;
    const request = ++epoch.current;
    check(true);
    try {
      const copy = await refresh();
      if (request !== epoch.current) return;
      const go = () => {
        if (request === epoch.current) enable(copy?.version ?? null);
      };
      if (copy) confirm(go);
      else go();
    } catch (error) {
      if (request === epoch.current) show({ kind: 'failed', error });
    } finally {
      if (request === epoch.current) check(false);
    }
  };
  /** With autosave off, retry may only look. Writing needs the checkbox. */
  const recheck = async () => {
    if (checking) return;
    const request = ++epoch.current;
    check(true);
    try {
      await refresh();
      if (request === epoch.current) show({ kind: 'off' });
    } catch (error) {
      if (request === epoch.current) show({ kind: 'failed', error });
    } finally {
      if (request === epoch.current) check(false);
    }
  };
  const retry = (confirm: (go: () => void) => void) => {
    const active = saver.current;
    if (!active) void recheck();
    else if (latest.current && active.changed(latest.current)) void active.flush();
    else void start(confirm);
  };
  const discard = async (version: string) => {
    if (checking || saver.current) return;
    const request = ++epoch.current;
    check(true);
    try {
      await store.discard(version);
      if (request === epoch.current) show({ kind: 'off' });
    } catch (error) {
      if (request === epoch.current) show({ kind: 'failed', error });
    }
    await refresh().catch(() => undefined);
    if (request === epoch.current) check(false);
  };

  useLayoutEffect(() => {
    latest.current = capture;
    visible.current = open;
  });
  useEffect(() => {
    if (!on) return;
    let live = true;
    let unlisten: (() => void) | undefined;
    const listen = async () => {
      const off = await getCurrentWindow().onCloseRequested(async (event) => {
        if (!live) return;
        const active = saver.current;
        const safe = await finishBeforeClose(active, kind.current);
        if (!safe && live && visible.current && active === saver.current) {
          event.preventDefault();
          if (kind.current === 'pending') show({ kind: 'failed', error: 'unavailable' });
        }
      });
      if (live) unlisten = off;
      else off();
    };
    void listen().catch(() => undefined);
    return () => {
      live = false;
      unlisten?.();
    };
  }, [on]);
  useLayoutEffect(() => {
    if (dirty && capture) saver.current?.changed(capture);
  }, [book]);
  useEffect(() => {
    if (!open || !book || !isTauriRuntime()) return;
    check(false);
    let live = true;
    const visit = epoch.current;
    refresh().then(
      () => {
        if (!live) return;
        setReady(true);
        // Do not clear an error from an action started after this lookup.
        if (!saver.current && visit === epoch.current) show({ kind: 'off' });
      },
      (error) => {
        // Unknown errors mean this is not our desktop API, so stay hidden.
        if (!live || visit !== epoch.current || !isRecoveryCode(error)) return;
        setReady(true);
        if (!saver.current) show({ kind: 'failed', error });
      },
    );
    return () => {
      live = false;
      epoch.current++; // A late status must not open a prompt on the next visit.
      if (kind.current === 'pending') void saver.current?.flush();
    };
  }, [open, !!book]);
  useEffect(() => {
    // Only pending edits: focus changes must not retry a failed write.
    const flush = () => {
      if (kind.current === 'pending') void saver.current?.flush();
    };
    const verify = () => {
      const active = saver.current;
      if (!active) return;
      void lostCopy(active, () => kind.current, store.status).then((lost) => {
        if (!lost || active !== saver.current) return;
        void active.stop();
        show({ kind: 'failed', error: 'conflict' });
      });
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('focus', verify);
    window.addEventListener('pagehide', flush);
    window.addEventListener('blur', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('focus', verify);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('blur', flush);
      document.removeEventListener('visibilitychange', hidden);
      const old = saver.current;
      saver.current = undefined;
      if (old) void old.flush().then(() => old.stop());
    };
  }, []);

  return { ready, checking, on, found, state, refresh, leave, start, retry, discard, read: store.read };
}
