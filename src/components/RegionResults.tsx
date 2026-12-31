import { useMemo, type CSSProperties } from 'react';
import { CircleAlert } from 'lucide-react';
import { useI18n } from '../i18n';
import type { PageElements } from '../pageElements';
import { cropView, regionLimits, searchRegions, type RegionMatch } from '../regionSearch';
import type { ConvertedPage } from '../types';

const frame = { width: 96, height: 48 };

/** Places in the document itself, each with a piece of its page as evidence. */
export default function RegionResults({ query, elements, pages, images, disabled, onOpen }: { query: string; elements: ReadonlyMap<number, PageElements>; pages: ConvertedPage[]; images: Record<number, string>; disabled: boolean; onOpen: (match: RegionMatch) => void }) {
  const { tr } = useI18n();
  const matches = useMemo(() => searchRegions(elements, query), [elements, query]);
  const inspected = pages.filter(page => elements.has(page.pageNumber)).length;
  const partial = inspected < pages.length;
  const coverage = partial && <p className="ocr-region-none" role="status">{tr({ ja: '検索確認済み {n}/{total} ページ。未処理・失敗ページは検索範囲外です。', en: '{n}/{total} pages checked. Unprocessed or failed pages are outside this search.', 'zh-CN': '已检查 {n}/{total} 页。未处理或失败的页面不在搜索范围内。' }, { n: inspected, total: pages.length })}</p>;
  if (!matches.length) return <>{coverage}<p className="ocr-region-none">{partial ? tr({ ja: '確認済みページに検索可能な一致なし', en: 'No searchable match on checked pages', 'zh-CN': '已检查页面中没有可搜索的匹配' }) : [...elements.values()].some((page) => page.length) ? tr({ ja: '本文に一致なし', en: 'No match in the document', 'zh-CN': '正文中无匹配' }) : tr({ ja: '本文は検索できません（ページが画像です）', en: 'The document can’t be searched: its pages are pictures', 'zh-CN': '无法搜索正文（页面为图片）' })}</p></>;
  return <>{coverage}
    <h4>{tr({ ja: '本文', en: 'Document', 'zh-CN': '正文' })}<span>{matches.length}{matches.length === regionLimits.total ? '+' : ''}</span></h4>
    {matches.map((match, index) => {
      const page = pages.find((item) => item.pageNumber === match.pageNumber)!; const view = cropView(match.bbox, page, frame); const image = images[match.pageNumber];
      return <button key={index} role="listitem" data-testid="region-result" className="ocr-search-result is-region" disabled={disabled} onClick={() => onOpen(match)}>
        <span className="ocr-region-crop" aria-hidden="true" style={{ width: frame.width, height: frame.height, ...(image ? { backgroundImage: `url("${image}")`, backgroundSize: `${view.width}px ${view.height}px`, backgroundPosition: `${view.x}px ${view.y}px` } : {}) } as CSSProperties} />
        <span className="ocr-search-body"><b>P.{match.pageNumber}{match.element && <i>{match.element}</i>}{page.warningCount > 0 && <CircleAlert size={12} aria-label={tr({ ja: '変換の警告あり', en: 'Conversion warnings', 'zh-CN': '有转换警告' })} />}</b><small>{match.snippet}</small></span>
      </button>;
    })}
  </>;
}
