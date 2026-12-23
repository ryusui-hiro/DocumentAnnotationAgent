import { restoreBlock, revertBlocks } from './annotationEditing';
import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

/** Undo, redo and the revisions of one annotation (Issue #40). Pure, so the app, the saved record and the tests agree on what changed. */
const revised = ['type', 'label', 'note', 'extractedText', 'latex', 'bbox', 'shape', 'uncertain', 'uncertaintyReason', 'provisional', 'editedByHuman'] as const;
export type RevisedField = (typeof revised)[number];
export const editors = ['person', 'ai', 'rule', 'agent', 'import'] as const;
export type Editor = (typeof editors)[number];
/** What the changed fields held before. Null stands for a field that was absent. */
export type Revision = { by: Editor; at: string; was: { [name in RevisedField]?: PaperBlock[name] | null } };
export const historyLimits = { revisions: 50, steps: 100, mergeMs: 3000 } as const;

const equal = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const before = (block: PaperBlock, { was }: Pick<Revision, 'was'>): PaperBlock => {
  const { revisions: _own, ...next } = block as PaperBlock & Record<string, unknown>;
  for (const [name, value] of Object.entries(was)) if (value === null && name !== 'latex') delete next[name]; else next[name] = value;
  return next;
};

/** Adds a revision for what differs. Quick changes to the same fields, such as typing, stay one revision. */
export function recordEdit(from: PaperBlock, to: PaperBlock, at: string, by: Editor = 'person', join = true): PaperBlock {
  // The arrow of a relation follows its ends, so its place is nobody's edit.
  const changed = (a: PaperBlock) => revised.filter((name) => !equal(a[name], to[name]) && !(to.link && (name === 'bbox' || name === 'shape')));
  const names = changed(from); const past = from.revisions ?? [];
  if (!names.length) return { ...to, ...(past.length ? { revisions: past } : {}) };
  const last = past.at(-1); const quick = join && last && last.by === by && Date.parse(at) - Date.parse(last.at) < historyLimits.mergeMs && names.every((name) => name in last.was);
  const start = quick ? before(from, last) : from; const kept = quick ? past.slice(0, -1) : past;
  const was = Object.fromEntries(changed(start).map((name) => [name, start[name] ?? null])) as Revision['was'];
  const next = Object.keys(was).length ? [...kept, { by, at, was }] : kept;
  const { revisions: _old, ...rest } = to;
  // The first answer is never dropped: the oldest two become one.
  while (next.length > historyLimits.revisions) next.splice(0, 2, { ...next[1]!, was: { ...next[1]!.was, ...next[0]!.was } });
  return { ...rest, ...(next.length ? { revisions: next } : {}) };
}

export type Version = { block: PaperBlock; by: Editor; at: string };
const maker = (block: PaperBlock): Editor => block.imported ? 'import' : block.agent ? 'agent' : block.source === 'manual' ? 'person' : block.source === 'recipe' ? 'rule' : 'ai';
/** Every state of an annotation, the first one first. */
export function versions(block: PaperBlock, page?: Pick<PaperPageResult, 'generatedAt'>): Version[] {
  const list: Version[] = []; const { revisions = [], ...current } = block; let state: PaperBlock = current;
  for (const revision of [...revisions].reverse()) { list.unshift({ block: state, by: revision.by, at: revision.at }); state = before(state, revision); }
  const by = maker(block);
  return [{ block: state, by, at: block.createdAt ?? (by === 'ai' ? block.run?.generatedAt ?? page?.generatedAt ?? '' : '') }, ...list];
}
export type ContentField = Extract<RevisedField, 'type' | 'label' | 'note' | 'extractedText' | 'latex' | 'bbox' | 'shape'>;
const content: ContentField[] = ['label', 'type', 'note', 'extractedText', 'latex', 'bbox', 'shape'];
export const changedContent = (a: PaperBlock, b: PaperBlock) => content.filter((name) => !equal(a[name] || null, b[name] || null));

/** Reads saved revisions. `check` refuses a state that could not have been saved on its own. */
export function parseRevisions(value: unknown, block: PaperBlock, check: (state: PaperBlock) => unknown): Revision[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > historyLimits.revisions) throw new Error('Invalid revisions.');
  const read = value.map((item): Revision => {
    const by = editors.find((name) => name === item?.by);
    if (!by || typeof item.at !== 'string' || item.at.length > 40 || !item.was || typeof item.was !== 'object') throw new Error('Invalid revisions.');
    return { by, at: item.at, was: Object.fromEntries(revised.filter((name) => Object.hasOwn(item.was, name)).map((name) => [name, item.was[name]])) };
  });
  for (const { block: state } of versions({ ...block, revisions: read })) check(state);
  return read;
}

export type EditKind = 'edit' | 'add' | 'delete' | 'confirm' | 'label' | 'merge' | 'restore';
export type Change = { pageNumber: number; index: number; before: PaperBlock | null; after: PaperBlock | null };
export type Step = { kind: EditKind; key: string; at: number; changes: Change[] };
export type EditStack = { done: Step[]; undone: Step[] };
export const emptyStack: EditStack = { done: [], undone: [] };

/** What a person's action changed, block by block. Runs and agents add to the same pages meanwhile, so whole pages are never put back. */
export function changesBetween(from: readonly PaperPageResult[], to: readonly PaperPageResult[]): Change[] {
  const changes: Change[] = [];
  for (const page of to) {
    const old = from.find((item) => item.pageNumber === page.pageNumber); if (old === page) continue;
    const earlier = new Map(old?.blocks.map((block) => [block.id, block])); const later = new Set(page.blocks.map((block) => block.id));
    old?.blocks.forEach((block, index) => { if (!later.has(block.id)) changes.push({ pageNumber: page.pageNumber, index, before: block, after: null }); });
    page.blocks.forEach((block, index) => { const was = earlier.get(block.id); if (was !== block) changes.push({ pageNumber: page.pageNumber, index, before: was ?? null, after: block }); });
  }
  return changes;
}

/** Steps with the same key in quick succession become one, like typing a name. */
export const stepKey = (changes: readonly Change[]) => changes.every((change) => change.before && change.after) ? changes.map(({ before: from, after: to }) => `${to!.id}:${revised.filter((name) => !equal(from![name], to![name])).join()}`).join(' ') : '';

export function pushStep(stack: EditStack, step: Step): EditStack {
  if (!step.changes.length) return stack;
  const last = stack.done.at(-1);
  if (step.key && last?.key === step.key && step.at - last.at < historyLimits.mergeMs && step.changes.length === last.changes.length) {
    const joined = { ...step, changes: step.changes.map((change, index) => ({ ...change, before: last.changes[index]!.before })) };
    return { done: [...stack.done.slice(0, -1), joined], undone: [] };
  }
  return { done: [...stack.done, step].slice(-historyLimits.steps), undone: [] };
}

/** Takes one step back or forward. A block that a later run removed stays away; which run made a block is kept. */
export function moveStep(pages: readonly PaperPageResult[], step: Step, direction: 'undo' | 'redo'): PaperPageResult[] {
  return pages.map((page) => {
    const changes = step.changes.filter((change) => change.pageNumber === page.pageNumber).map((change) => direction === 'undo' ? { index: change.index, to: change.before, from: change.after } : { index: change.index, to: change.after, from: change.before });
    if (!changes.length) return page;
    const now = new Map(page.blocks.map((block) => [block.id, block])); const gone = new Set(changes.flatMap(({ to, from }) => to ? [] : [from!.id]));
    const put = changes.flatMap(({ to }) => { const run = to && now.get(to.id)?.run; return to ? [run ? { ...to, run } : to] : []; });
    const back = changes.filter(({ from }) => !from).sort((a, b) => a.index - b.index);
    return back.reduce((result, { to, index }) => restoreBlock(result, to!, index), revertBlocks({ ...page, blocks: page.blocks.filter((block) => !gone.has(block.id)) }, put));
  });
}
