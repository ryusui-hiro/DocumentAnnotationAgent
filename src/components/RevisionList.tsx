import { useMemo } from 'react';
import { RotateCcw } from 'lucide-react';
import { changedContent, versions, type ContentField, type Editor, type Version } from '../editHistory';
import { useI18n } from '../i18n';
import { kindNames, needsReview, type PaperBlock, type PaperPageResult } from '../paperOcrTypes';

/** Who changed what on one annotation, the latest first. An older state is put back as a new edit, so nothing is lost. */
export default function RevisionList({ block, page, disabled, onRestore }: { block: PaperBlock; page?: PaperPageResult; disabled: boolean; onRestore: (state: PaperBlock) => void }) {
  const { tr, language } = useI18n(); const list = useMemo(() => versions(block, page), [block, page]);
  const who: Record<Editor, string> = { person: tr({ ja: '人', en: 'Person', 'zh-CN': '人工' }), ai: 'AI', rule: tr({ ja: 'ルール', en: 'Rule', 'zh-CN': '规则' }), agent: tr({ ja: 'エージェント', en: 'Agent', 'zh-CN': '代理' }), import: tr({ ja: '読み込み', en: 'Import', 'zh-CN': '导入' }) };
  const names: Record<ContentField, string> = { label: tr({ ja: 'ラベル', en: 'Label', 'zh-CN': '标签' }), type: tr({ ja: '分類', en: 'Category', 'zh-CN': '分类' }), note: tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' }), extractedText: tr({ ja: '抜粋', en: 'Excerpt', 'zh-CN': '摘录' }), latex: 'LaTeX', bbox: tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' }), shape: tr({ ja: '形', en: 'Shape', 'zh-CN': '形状' }) };
  const state = (item: PaperBlock) => item.provisional ? tr({ ja: '途中結果', en: 'Provisional', 'zh-CN': '临时结果' }) : needsReview(item) ? tr({ ja: '要確認', en: 'To review', 'zh-CN': '待审核' }) : item.editedByHuman || item.source === 'manual' ? tr({ ja: '確認済み', en: 'Reviewed', 'zh-CN': '已审核' }) : tr({ ja: '未確認', en: 'Not reviewed', 'zh-CN': '未审核' });
  const value = (item: PaperBlock, name: ContentField) => name === 'type' ? kindNames[item.type][language] : name === 'bbox' ? [item.bbox.x, item.bbox.y, item.bbox.width, item.bbox.height].map((part) => (part * 100).toFixed(1)).join(', ') : name === 'shape' ? '' : item[name] ?? '';
  const differences = (from: Version, to: Version) => {
    // A shape always moves together with its box.
    const fields = changedContent(from.block, to.block); const shown = fields.filter((name) => name !== 'shape' || !fields.includes('bbox'));
    const rows = shown.map((name) => ({ name: names[name], from: value(from.block, name), to: value(to.block, name) }));
    return state(from.block) === state(to.block) ? rows : [...rows, { name: tr({ ja: '状態', en: 'State', 'zh-CN': '状态' }), from: state(from.block), to: state(to.block) }];
  };
  const time = (at: string) => { const date = new Date(at); return at && !Number.isNaN(date.getTime()) ? date.toLocaleString(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; };
  return <ol className="ocr-revisions" data-testid="revisions">{list.map((version, index) => <li key={index}>
    <div><b>{who[version.by]}</b><time>{time(version.at)}</time>{index < list.length - 1 && <button type="button" disabled={disabled} aria-label={tr({ ja: '版{number}に戻す', en: 'Restore version {number}', 'zh-CN': '恢复版本 {number}' }, { number: index + 1 })} title={tr({ ja: 'この版に戻す', en: 'Restore this version', 'zh-CN': '恢复此版本' })} onClick={() => onRestore(version.block)}><RotateCcw size={12} /></button>}</div>
    {index > 0 && differences(list[index - 1]!, version).map((row) => <p key={row.name}><span>{row.name}</span>{(row.from || row.to) && <><del>{row.from || '–'}</del><ins>{row.to || '–'}</ins></>}</p>)}
  </li>).reverse()}</ol>;
}
