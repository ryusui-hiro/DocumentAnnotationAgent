import { useState } from 'react';
import { Check, Link2, Merge, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { needsReview, type PaperBlock } from '../paperOcrTypes';

/** Takes the place of a single annotation's fields while several are selected. */
export default function BulkEdit({ blocks, disabled, canRelate, onLabel, onConfirm, onMerge, onRelate, onDelete, onClear }: {
  blocks: PaperBlock[]; disabled: boolean; canRelate: boolean;
  onLabel: (label: string) => void; onConfirm: () => void; onMerge: () => void; onRelate: () => void; onDelete: () => void; onClear: () => void;
}) {
  const { tr } = useI18n(); const labels = new Set(blocks.map((block) => block.label ?? '')); const shared = labels.size === 1 ? [...labels][0]! : '';
  const [draft, setDraft] = useState<string | null>(null); const label = draft ?? shared; const waiting = blocks.filter(needsReview).length;
  const apply = (value: string) => { onLabel(value.trim()); setDraft(null); };
  return <section className="ocr-bulk" data-testid="bulk-edit" aria-label={tr({ ja: '選択中の注釈', en: 'Selected annotations', 'zh-CN': '所选注释' })}>
    <header><b role="status">{tr({ ja: '{count}件を選択', en: '{count} selected', 'zh-CN': '已选择 {count} 条' }, { count: blocks.length })}</b><button className="ocr-icon-button" aria-label={tr({ ja: '選択を解除', en: 'Clear selection', 'zh-CN': '取消选择' })} title="Esc" onClick={onClear}><X size={15} /></button></header>
    <form onSubmit={(event) => { event.preventDefault(); if (label.trim()) apply(label); }}>
      <input aria-label={tr({ ja: 'まとめて付けるラベル', en: 'Label for all selected', 'zh-CN': '统一设置的标签' })} placeholder={labels.size > 1 ? tr({ ja: 'ラベル（複数の値）', en: 'Label (several values)', 'zh-CN': '标签（多个值）' }) : tr({ ja: 'ラベル', en: 'Label', 'zh-CN': '标签' })} value={label} maxLength={120} disabled={disabled} onChange={(event) => setDraft(event.target.value)} />
      <button className="ocr-button" type="submit" disabled={disabled || !label.trim() || labels.size === 1 && label.trim() === shared}>{tr({ ja: '適用', en: 'Apply', 'zh-CN': '应用' })}</button>
    </form>
    <div className="ocr-result-actions">
      {waiting > 0 && <button className="ocr-confirm" disabled={disabled} onClick={onConfirm}><Check size={13} />{tr({ ja: '確定 ({count})', en: 'Confirm ({count})', 'zh-CN': '确认 ({count})' }, { count: waiting })}</button>}
      <button disabled={disabled || blocks.every((block) => !block.label)} onClick={() => apply('')}>{tr({ ja: 'ラベルを外す', en: 'Remove labels', 'zh-CN': '移除标签' })}</button>
      <button disabled={disabled || blocks.filter((block) => !block.link).length < 2} onClick={onMerge}><Merge size={13} />{tr({ ja: '統合', en: 'Merge', 'zh-CN': '合并' })}</button>
      {blocks.length === 2 && <button disabled={disabled || !canRelate} onClick={onRelate}><Link2 size={13} />{tr({ ja: '関連付け', en: 'Relate', 'zh-CN': '关联' })}</button>}
      <button className="ocr-result-delete" disabled={disabled} aria-label={tr({ ja: '選択した注釈を削除', en: 'Delete selected annotations', 'zh-CN': '删除所选注释' })} onClick={onDelete}><Trash2 size={13} /></button>
    </div>
  </section>;
}
