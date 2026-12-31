// src/useDesktopLibrary.ts
import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteEntry, listEntries, saveEntry, type LibraryEntry } from './desktopLibrary';
import { layoutOf, layoutChanged } from './libraryLayout';
import type { PaperOcrDemo } from './paperOcrTypes';

interface Options {
  enabled: boolean;
  sessions: PaperOcrDemo[];
  activeId: string | null;
  instruction: string;
  labelRules: LibraryEntry['labelRules'];
}
interface Link { entry: LibraryEntry; file?: File; dirty: boolean }
export interface LibraryStatus { state: 'idle' | 'saving' | 'saved' | 'error'; error: string }

const SAVE_DELAY_MS = 120;
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
const upsert = (entries: LibraryEntry[], changed: LibraryEntry[]) =>
  [...changed, ...entries.filter((item) => !changed.some((next) => next.id === item.id))].sort((a, b) => b.updatedAt - a.updatedAt);

type LibraryDraft = Pick<LibraryEntry, 'instruction' | 'labelRules'>;
interface ComposerDraft { activeId: string | null; key: string }
export const draftKeyOf = ({ instruction, labelRules }: LibraryDraft) =>
  JSON.stringify([instruction, labelRules.map(({ name, description }) => ({ name, description }))]);

/** Neither page activity (stream, undo, agent) nor changing focus is a draft edit. */
export function updatedEntry(
  entry: LibraryEntry, documentId: string, pages: LibraryEntry['pages'],
  previous: ComposerDraft, current: ComposerDraft, now: number,
): LibraryEntry | null {
  const edited = documentId === current.activeId && previous.activeId === current.activeId
    && previous.key !== current.key && draftKeyOf(entry) !== current.key;
  if (!edited && entry.pages === pages) return null;
  const next = { ...entry, pages, updatedAt: now };
  if (edited) [next.instruction, next.labelRules] = JSON.parse(current.key) as [string, LibraryEntry['labelRules']];
  return next;
}

export function useDesktopLibrary({ enabled, sessions, activeId, instruction, labelRules }: Options) {
  const [entries, setEntries] = useState<LibraryEntry[]>([]);
  const [ids, setIds] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<LibraryStatus>({ state: 'idle', error: '' });
  const links = useRef(new Map<string, Link>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Compared by content, because callers may build a new rules array on every render.
  const draftKey = draftKeyOf({ instruction, labelRules });
  const draft = useRef({ activeId, key: draftKey });

  const enqueue = useCallback(<T>(task: () => Promise<T>): Promise<T> => {
    const result = queue.current.then(task);
    queue.current = result.catch(() => undefined);
    return result;
  }, []);

  /** Writes everything pending. Resolves to false if anything is still unsaved. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current); timer.current = undefined;
    return enqueue(async () => {
      const pending = [...links.current].filter(([, link]) => link.dirty);
      if (!pending.length) return true;
      setStatus({ state: 'saving', error: '' });
      let error = '';
      for (const [documentId, link] of pending) {
        if (links.current.get(documentId) !== link) continue; // removed or replaced while waiting
        link.dirty = false;
        try { await saveEntry(link.entry, link.file); link.file = undefined; }
        catch (cause) { link.dirty = true; error = message(cause); }
      }
      const unsaved = [...links.current.values()].some((link) => link.dirty);
      setStatus({ state: error ? 'error' : unsaved ? 'saving' : 'saved', error });
      return !unsaved;
    });
  }, [enqueue]);

  // Not reset by later edits, so a long streaming run still saves regularly.
  const schedule = useCallback(() => { setStatus({state: 'saving', error: ''}); timer.current ??= setTimeout(() => void flush(), SAVE_DELAY_MS); }, [flush]);

  const load = useCallback(() => enqueue(async () => {
    try {
      const stored = await listEntries();
      setEntries(upsert(stored, [...links.current.values()].map((link) => link.entry)));
      setStatus((previous) => previous.state === 'error' ? { state: 'idle', error: '' } : previous);
    } catch (cause) { setStatus({ state: 'error', error: message(cause) }); }
  }), [enqueue]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const onHide = () => void flush();
    window.addEventListener('pagehide', onHide);
    return () => { window.removeEventListener('pagehide', onHide); void flush(); };
  }, [enabled, flush, load]);

  useEffect(() => {
    const previous = draft.current;
    draft.current = { activeId, key: draftKey };
    if (!enabled) return;
    const changed: LibraryEntry[] = [];
    for (const session of sessions) {
      const id = session.document.documentId;
      const link = links.current.get(id);
      if (!link) continue;
      const next = updatedEntry(link.entry, id, session.pages, previous, draft.current, Date.now());
      if (!next) continue;
      Object.assign(link, { entry: next, dirty: true });
      changed.push(next);
    }
    if (changed.length) { setEntries((previous) => upsert(previous, changed)); schedule(); }
  }, [enabled, sessions, activeId, draftKey, schedule]);

  const register = useCallback((session: PaperOcrDemo, file: File, worksheets: LibraryEntry['worksheets'], existing?: LibraryEntry, initial?: LibraryDraft) => {
    const { document: doc, pages } = session;
    if (!enabled || doc.demo) return null;
    const [text, rules] = JSON.parse(initial ? draftKeyOf(initial) : draft.current.key) as [string, LibraryEntry['labelRules']];
    const migrate = existing && layoutChanged(existing, doc);
    const dirty = !existing || existing.pages !== pages || existing.worksheets !== worksheets || existing.layout !== layoutOf(doc);
    const previousLayouts = [...(existing?.previousLayouts ?? [])];
    if (existing && migrate && existing.pages.length) {
      previousLayouts.push({ updatedAt: existing.updatedAt, pageCount: existing.pageCount, pages: existing.pages });
    }
    const entry: LibraryEntry = {
      layout: layoutOf(doc), previousLayouts,
      id: existing?.id ?? crypto.randomUUID(), fileName: existing?.fileName ?? file.name,
      updatedAt: dirty ? Date.now() : existing.updatedAt, sourceHash: doc.sourceHash ?? '', pageCount: doc.pageCount, worksheets,
      instruction: existing?.instruction ?? text, labelRules: existing?.labelRules ?? rules, pages,
    };
    for (const [id, link] of links.current) if (link.entry.id === entry.id) links.current.delete(id);
    links.current.set(doc.documentId, { entry, file: existing ? undefined : file, dirty });
    setIds((previous) => ({ ...previous, [doc.documentId]: entry.id }));
    setEntries((previous) => upsert(previous, [entry]));
    if (dirty) void flush();
    return entry;
  }, [enabled, flush]);

  const remove = useCallback(async (id: string) => {
    const removed = [...links.current].filter(([, link]) => link.entry.id === id);
    removed.forEach(([documentId]) => links.current.delete(documentId)); // stops autosave recreating it
    try {
      await enqueue(() => deleteEntry(id));
      setEntries((previous) => previous.filter((item) => item.id !== id));
      setIds((previous) => Object.fromEntries(Object.entries(previous).filter(([, entryId]) => entryId !== id)));
      return true;
    } catch (cause) {
      removed.forEach(([documentId, link]) => links.current.set(documentId, { ...link, dirty: true }));
      setStatus({ state: 'error', error: message(cause) });
      return false;
    }
  }, [enqueue]);

  const retry = useCallback(async () => { await load(); return flush(); }, [flush, load]);
  /** Includes edits that are not on disk yet. */
  const entryForDocument = useCallback((documentId: string) => links.current.get(documentId)?.entry, []);
  const openIds = sessions.flatMap((session) => ids[session.document.documentId] ?? []);
  return { entries, openIds, status, register, remove, entryForDocument, flush, retry };
}
