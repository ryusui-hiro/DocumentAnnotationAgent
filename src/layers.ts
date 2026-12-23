import { humanReviewed, needsReview, type PaperBlock } from './paperOcrTypes';

/** What can be shown or hidden on the page (Issue #40). `source` is the text of the page itself; the others are annotations. */
export const annotationLayers = ['manual', 'candidate', 'approved', 'warning'] as const;
export type AnnotationLayer = typeof annotationLayers[number];
export type Layer = 'source' | AnnotationLayer;

/** Every annotation is on one layer. Doubt comes first, so hiding a layer never hides something that still has to be checked. */
export const layerOf = (block: PaperBlock): AnnotationLayer => needsReview(block) ? 'warning' : block.source === 'manual' ? 'manual' : humanReviewed(block) ? 'approved' : 'candidate';

export const layerNames: Record<Layer, { ja: string; en: string; 'zh-CN': string }> = {
  source: { ja: '元の文字', en: 'Source text', 'zh-CN': '原文文字' }, manual: { ja: '手動', en: 'Manual', 'zh-CN': '手动' }, candidate: { ja: 'AI候補', en: 'AI candidates', 'zh-CN': 'AI 候选' },
  approved: { ja: '承認済み', en: 'Approved', 'zh-CN': '已批准' }, warning: { ja: '要確認', en: 'To review', 'zh-CN': '待核对' },
};

/** The IDs to leave out of the page. A relation goes with either of its ends, and what is selected always stays. */
export function hiddenBlocks(blocks: readonly PaperBlock[], hidden: ReadonlySet<Layer>, selected: readonly string[] = []): Set<string> {
  const gone = new Set(blocks.filter((block) => hidden.has(layerOf(block)) && !selected.includes(block.id)).map((block) => block.id));
  for (const { id, link } of blocks) if (link && !selected.includes(id) && (gone.has(link.from) || gone.has(link.to))) gone.add(id);
  return gone;
}
