import { useI18n } from '../i18n';
import { elementName, groundBlock, type PageElements } from '../pageElements';
import type { PaperBlock } from '../paperOcrTypes';

/** Names the elements of the original an annotation stands on, or says that only its position is known. */
export default function SourceElements({ block, elements }: { block: PaperBlock; elements: PageElements }) {
  const { tr } = useI18n();
  const names = groundBlock(block, elements).elements.map(elementName).filter(Boolean);
  return <p className="ocr-source-elements" data-testid="source-elements"><span>{tr({ ja: '元の要素', en: 'Source', 'zh-CN': '源元素' })}</span>{names.length ? `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3}` : ''}` : tr({ ja: '位置のみ', en: 'Position only', 'zh-CN': '仅位置' })}</p>;
}
