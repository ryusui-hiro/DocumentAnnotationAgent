import type { PaperBlock, PaperPageResult } from './paperOcrTypes';

export const confirmedWorkspaceBlock = (block: PaperBlock) => !block.provisional && !block.uncertain;

/** Stream and final IDs use the same run namespace; later runs cannot collide with retained human edits. */
export function scopeIntentResult(result: PaperPageResult, runId: string): PaperPageResult {
  return { ...result, blocks: result.blocks.map((block) => ({ ...block, id: `${runId}:${block.id}` })) };
}

/** A successful final model response replaces provisional/old AI output, while human work and annotations added by check steps or a connected agent are kept. */
export function reconcileIntentPage(previous: PaperPageResult | undefined, result: PaperPageResult): PaperPageResult {
  // An answer that a person's relation points at is part of that person's work.
  const ends = new Set((previous?.blocks ?? []).flatMap((block) => block.link && !block.provisional ? [block.link.from, block.link.to] : []));
  const keptBlocks = (previous?.blocks ?? []).filter((block) => ends.has(block.id) || block.source === 'manual' || block.source === 'recipe' || block.editedByHuman || block.agent || block.imported)
    .map((block) => block.source === 'ai' && !block.agent && !block.imported && !block.run && previous?.model ? { ...block, run: { provider: previous.provider, model: previous.model, generatedAt: previous.generatedAt, ...(previous.route ? { route: previous.route } : {}) } } : block);
  const keptIds = new Set(keptBlocks.map((block) => block.id));
  return { ...result, status: 'complete', blocks: [...keptBlocks, ...result.blocks.filter((block) => !keptIds.has(block.id)).map((block) => ({ ...block, source: 'ai' as const, provisional: false }))] };
}

export function markIntentPageIncomplete(page: PaperPageResult, error: string): PaperPageResult {
  return { ...page, status: 'incomplete', error, blocks: page.blocks.map((block) => block.provisional ? { ...block, uncertain: true, uncertaintyReason: block.uncertaintyReason || error } : block) };
}
