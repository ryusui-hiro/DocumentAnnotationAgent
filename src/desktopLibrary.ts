// src/desktopLibrary.ts
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';
import type { TokenUsage } from './types';

export interface LibraryEntry {
  /** UUID created once per document and never reused, including after deletion. */
  id: string;
  fileName: string;
  updatedAt: number;
  sourceHash: string;
  pageCount: number;
  layout?: string;
  previousLayouts?: { updatedAt: number; pageCount: number; pages: PaperPageResult[] }[];
  worksheets: 'all' | 'visible';
  instruction: string;
  labelRules: { name: string; description: string }[];
  pages: PaperPageResult[];
}

interface FileRecord { id: string; blob: Blob; name: string; lastModified: number }

const DB_NAME = 'astra-annotator-library';
const FILES = 'files';
const ENTRIES = 'entries';
const uuidPattern = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Copies only the named fields, so unexpected properties never reach the disk. */
function pick<T extends object, K extends keyof T>(value: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]])) as Pick<T, K>;
}

/** A run cannot survive a restart, so a saved running page is an incomplete one. */
export function persistedStatus(status: PaperPageResult['status']): PaperPageResult['status'] {
  return status === 'running' ? 'incomplete' : status;
}

function sanitizeBlock(block: PaperBlock): PaperBlock {
  return {
    ...pick(block, ['id', 'type', 'shape', 'extractedText', 'latex', 'uncertain', 'uncertaintyReason', 'label', 'note', 'source', 'provisional', 'editedByHuman', 'agent', 'imported']),
    bbox: pick(block.bbox, ['x', 'y', 'width', 'height']),
    ...(block.recipe ? { recipe: pick(block.recipe, ['id', 'revision']) } : {}),
    ...(block.run ? { run: pick(block.run, ['provider', 'model', 'generatedAt', 'route']) } : {}),
  };
}

/** Error text is dropped because provider errors can echo keys or session IDs; the status is kept. */
export function sanitizePage(page: PaperPageResult): PaperPageResult {
  const usage = page.usage && Object.fromEntries(
    Object.entries(page.usage).filter(([, value]) => value === null || typeof value === 'number'),
  ) as unknown as TokenUsage;
  return {
    ...pick(page, ['pageNumber', 'sourcePageNumber', 'warnings', 'model', 'provider', 'generatedAt', 'route', 'extractionInstruction']),
    blocks: page.blocks.map(sanitizeBlock),
    ...(page.extractionFields ? { extractionFields: page.extractionFields.map(({name,description}) => ({name,description})) } : {}),
    ...(usage ? { usage } : {}),
    ...(page.status ? { status: persistedStatus(page.status) } : {}),
  };
}

export function sanitizeEntry(entry: LibraryEntry): LibraryEntry {
  return {
    ...pick(entry, ['id', 'fileName', 'updatedAt', 'sourceHash', 'pageCount', 'worksheets', 'instruction']),
    labelRules: entry.labelRules.map((rule) => pick(rule, ['name', 'description'])),
    pages: entry.pages.map(sanitizePage),
    ...(entry.layout ? { layout: entry.layout } : {}),
    ...(entry.previousLayouts ? { previousLayouts: entry.previousLayouts.map(({ updatedAt, pageCount, pages }) =>
      ({ updatedAt, pageCount, pages: pages.map(sanitizePage) })) } : {}),
  };
}

let database: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(FILES, { keyPath: 'id' });
      request.result.createObjectStore(ENTRIES, { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => { database = undefined; };
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
  });
  database = opening;
  opening.catch(() => { database = undefined; });
  return opening;
}

/** Resolves only after commit. `fail` rolls back the whole transaction with a specific error. */
async function transact<T = void>(
  stores: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, fail: (error: unknown) => void) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let request: IDBRequest<T> | void;
    let failure: unknown;
    const fail = (error: unknown) => { failure = error; tx.abort(); };
    tx.oncomplete = () => resolve(request ? request.result : (undefined as T));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('The library transaction was aborted.'));
    try { request = run(tx, fail); } catch (error) { fail(error); }
  });
}

let queue: Promise<unknown> = Promise.resolve();
const deletedIds = new Set<string>();

/** Runs operations in call order, so reads also see every earlier write. A failure does not block later ones. */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task);
  queue = result.catch(() => undefined);
  return result;
}

/** Metadata only, newest first. File contents are loaded one document at a time with `readFile`. */
export async function listEntries(): Promise<LibraryEntry[]> {
  const entries = await enqueue(() => transact<LibraryEntry[]>([ENTRIES], 'readonly', (tx) => tx.objectStore(ENTRIES).getAll()));
  return entries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function readFile(id: string): Promise<File> {
  const record = await enqueue(() => transact<FileRecord | undefined>([FILES], 'readonly', (tx) => tx.objectStore(FILES).get(id)));
  if (!record) throw new Error('The saved file was not found.');
  return new File([record.blob], record.name, { type: record.blob.type, lastModified: record.lastModified });
}

/** Pass `file` when adding a document or replacing its file. Omit it for edits so the blob is not rewritten. */
export async function saveEntry(entry: LibraryEntry, file?: File): Promise<void> {
  if (!uuidPattern.test(entry.id)) throw new Error('A library entry needs a UUID.');
  // Snapshot now: the caller may change the entry while this write waits its turn.
  const metadata = structuredClone(sanitizeEntry(entry));
  return enqueue(async () => {
    if (deletedIds.has(metadata.id)) throw new Error('This document was deleted from the library.');
    await transact([FILES, ENTRIES], 'readwrite', (tx, fail) => {
      const files = tx.objectStore(FILES);
      const entries = tx.objectStore(ENTRIES);
      if (file) {
        const record: FileRecord = { id: metadata.id, blob: file.slice(0, file.size, file.type), name: file.name, lastModified: file.lastModified };
        files.put(record);
        entries.put(metadata);
        return;
      }
      const existing = files.getKey(metadata.id);
      existing.onsuccess = () => {
        if (existing.result === undefined) fail(new Error('Cannot update a document that has no saved file.'));
        else entries.put(metadata);
      };
    });
  });
}

export async function deleteEntry(id: string): Promise<void> {
  return enqueue(async () => {
    await transact([FILES, ENTRIES], 'readwrite', (tx) => {
      tx.objectStore(FILES).delete(id);
      tx.objectStore(ENTRIES).delete(id);
    });
    // Also stops a late save that still carries the file from bringing the document back.
    deletedIds.add(id);
  });
}
