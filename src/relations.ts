import type { PaperBlock } from './paperOcrTypes';
import type { ShapePoint } from './shapes';
import { shapeBox } from './shapes';
import type { NormalizedTextBox } from './types';

/** Lines between two annotations (Issue #40). A relation is an annotation of its own that names its ends; its arrow is worked out from them. */
export const relationName = { ja: '関連', en: 'Relation', 'zh-CN': '关联' };

/** From the edge of one box to the edge of the other. Boxes that overlap are joined at their centres. */
export function linePoints(from: NormalizedTextBox, to: NormalizedTextBox): [ShapePoint, ShapePoint] {
  const centre = (box: NormalizedTextBox) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }); const a = centre(from); const b = centre(to);
  const reach = (box: NormalizedTextBox) => Math.min(b.x === a.x ? Infinity : box.width / 2 / Math.abs(b.x - a.x), b.y === a.y ? Infinity : box.height / 2 / Math.abs(b.y - a.y));
  const [start, end] = [reach(from), 1 - reach(to)]; const on = (share: number) => ({ x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share });
  return start < end ? [on(start), on(end)] : [a, b];
}

export const canRelate = (blocks: readonly PaperBlock[], from: string, to: string) => from !== to && [from, to].every((id) => blocks.some((block) => block.id === id && !block.link))
  && !blocks.some((block) => block.link && (block.link.from === from && block.link.to === to || block.link.from === to && block.link.to === from));

/**
 * Moves the arrows of a page with their ends. A relation goes away with an end a person deleted (`removed`). When an end is missing for
 * another reason the relation stays where it was and waits for a person. Pages without a change keep their list.
 */
export function settleRelations(blocks: PaperBlock[], removed: ReadonlySet<string> = new Set(), missing = ''): PaperBlock[] {
  if (!blocks.some((block) => block.link)) return blocks;
  const places = new Map(blocks.filter((block) => !block.link).map((block) => [block.id, block.bbox])); let changed = false;
  const next = blocks.flatMap((block): PaperBlock[] => {
    if (!block.link) return [block];
    const { from, to } = block.link; const [a, b] = [places.get(from), places.get(to)];
    if (!a || !b) {
      if (removed.has(from) || removed.has(to)) { changed = true; return []; }
      if (!missing || block.uncertain) return [block];
      changed = true; return [{ ...block, uncertain: true, uncertaintyReason: missing }];
    }
    const points = linePoints(a, b); if (JSON.stringify(points) === JSON.stringify(block.shape?.points)) return [block];
    changed = true; return [{ ...block, bbox: shapeBox(points), shape: { kind: 'arrow', points } }];
  });
  return changed ? next : blocks;
}
