import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, LoaderCircle, X } from 'lucide-react';
import { humanReviewed } from '../annotationContract';
import { datasetFiles, datasetFormats, labelOf, planDataset, splits, type DatasetFormat, type DatasetOptions, type DatasetWarning, type PageImage } from '../datasetExport';
import { useI18n } from '../i18n';
import type { PageElements } from '../pageElements';
import type { PaperOcrDemo } from '../paperOcrTypes';
import './dataset-dialog.css';

const formatNames: Record<DatasetFormat, string> = { jsonl: 'JSON Lines', coco: 'COCO', yolo: 'YOLO', w3c: 'W3C' };

/** Chooses what goes into a training set. Every open document takes part; a document is never cut across the split. */
export default function DatasetDialog({ sessions, drawPage, loadElements, onSave, onClose }: {
  sessions: PaperOcrDemo[]; drawPage: (documentId: string, pageNumber: number) => Promise<PageImage & { png: Blob }>;
  loadElements: (session: PaperOcrDemo) => Promise<ReadonlyMap<number, PageElements>>; onSave: (blob: Blob, name: string) => void; onClose: () => void;
}) {
  const { tr } = useI18n();
  const blocks = useMemo(() => sessions.flatMap((session) => session.pages.flatMap((page) => page.blocks)), [sessions]);
  const reviewed = blocks.filter(humanReviewed).length;
  const [scope, setScope] = useState<DatasetOptions['scope']>(reviewed ? 'reviewed' : 'all');
  const [off, setOff] = useState<ReadonlySet<string>>(new Set()); const [formats, setFormats] = useState<DatasetFormat[]>(['jsonl', 'coco']);
  const [ratio, setRatio] = useState({ train: 80, validation: 10, test: 10 });
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null); const [error, setError] = useState('');
  const open = useRef(true); const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { open.current = true; close.current?.focus(); return () => { open.current = false; }; }, []);
  const labels = useMemo(() => { const counts = new Map<string, number>(); for (const block of blocks) if (scope === 'all' || humanReviewed(block)) counts.set(labelOf(block), (counts.get(labelOf(block)) ?? 0) + 1); return [...counts].sort(([a], [b]) => a.localeCompare(b)); }, [blocks, scope]);
  const options: DatasetOptions = { scope, labels: off.size ? labels.map(([name]) => name).filter((name) => !off.has(name)) : null, formats, ratio };
  const plan = useMemo(() => planDataset(sessions, options), [sessions, scope, off, formats, ratio]);
  const splitNames = { train: tr({ ja: '学習', en: 'Train', 'zh-CN': '训练' }), validation: tr({ ja: '検証', en: 'Validation', 'zh-CN': '验证' }), test: tr({ ja: 'テスト', en: 'Test', 'zh-CN': '测试' }) };
  const describe = ({ code, format, count }: DatasetWarning) => {
    const name = format ? formatNames[format] : '';
    switch (code) {
      case 'shape_left_out': return tr({ ja: '{name}に入らない点・線・矢印 {count}件', en: 'Points, lines and arrows left out of {name}: {count}', 'zh-CN': '{name} 不支持的点、线、箭头 {count} 个' }, { name, count });
      case 'shape_as_box': return tr({ ja: '{name}では外枠になる多角形・ハイライト {count}件', en: 'Polygons and highlights written as boxes in {name}: {count}', 'zh-CN': '{name} 中变为外框的多边形和高亮 {count} 个' }, { name, count });
      case 'relation_left_out': return tr({ ja: '{name}に入らない関連 {count}件', en: 'Relations left out of {name}: {count}', 'zh-CN': '{name} 不支持的关联 {count} 个' }, { name, count });
      case 'relation_without_end': return tr({ ja: '片方が対象外のため省く関連 {count}件', en: 'Relations left out because one end is: {count}', 'zh-CN': '因一端不在范围内而省略的关联 {count} 个' }, { count });
      case 'unreviewed_on_page': return tr({ ja: '未確認の注釈が残るページ {count}', en: 'Pages with unreviewed annotations: {count}', 'zh-CN': '仍有未审核注释的页面 {count}' }, { count });
      case 'page_warning': return tr({ ja: '変換の警告があるページ {count}', en: 'Pages with conversion warnings: {count}', 'zh-CN': '有转换警告的页面 {count}' }, { count });
      case 'single_document': return tr({ ja: '文書が1つのため、分割できません', en: 'One document can’t be split', 'zh-CN': '只有一个文档，无法划分' });
      case 'demo_data': return tr({ ja: 'デモの文書 {count}', en: 'Demo documents: {count}', 'zh-CN': '演示文档 {count}' }, { count });
    }
  };
  const save = async () => {
    setError('');
    try {
      const names = [...new Map(plan.items.map((item) => [item.image, item] as const)).values()]; setProgress({ done: 0, total: names.length });
      const elements = new Map<string, ReadonlyMap<number, PageElements>>();
      for (const session of new Set(names.map((item) => item.session))) elements.set(session.document.documentId, await loadElements(session));
      const full = planDataset(sessions, options, (documentId, pageNumber) => elements.get(documentId)?.get(pageNumber) ?? []);
      const { default: JSZip } = await import('jszip'); const zip = new JSZip(); const images = new Map<string, PageImage>();
      for (const [index, item] of names.entries()) {
        const { png, width, height } = await drawPage(item.session.document.documentId, item.pageNumber);
        if (!open.current) return;
        zip.file(item.image, await png.arrayBuffer()); images.set(item.image, { width, height }); setProgress({ done: index + 1, total: names.length });
      }
      for (const file of datasetFiles(full, options, images)) zip.file(file.path, file.text);
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
      if (open.current) { onSave(blob, 'dataset.zip'); onClose(); }
    } catch (cause) { if (open.current) { setError(cause instanceof Error ? cause.message : String(cause)); setProgress(null); } }
  };

  return <div className="dataset-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="dataset-dialog" role="dialog" aria-modal="true" aria-labelledby="dataset-title" onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}>
      <header><h2 id="dataset-title">{tr({ ja: '学習データ', en: 'Training data', 'zh-CN': '训练数据' })}</h2><button ref={close} className="ocr-icon-button" aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={onClose}><X size={17} /></button></header>
      <div className="dataset-body">
        <div className="dataset-choice" role="radiogroup" aria-label={tr({ ja: '対象', en: 'Annotations', 'zh-CN': '对象' })}>
          {([['reviewed', tr({ ja: '人が確認済み', en: 'Reviewed by a person', 'zh-CN': '人工已审核' }), reviewed], ['all', tr({ ja: 'すべて', en: 'All', 'zh-CN': '全部' }), blocks.length]] as const).map(([value, name, count]) => <button key={value} role="radio" aria-checked={scope === value} onClick={() => setScope(value)}>{name}<b>{count}</b></button>)}
        </div>
        {labels.length > 0 && <fieldset><legend>{tr({ ja: 'ラベル', en: 'Labels', 'zh-CN': '标签' })}</legend><div className="dataset-chips">{labels.map(([name, count]) => <label key={name}><input type="checkbox" checked={!off.has(name)} onChange={() => { const next = new Set(off); if (!next.delete(name)) next.add(name); setOff(next); }} /><span>{name}</span><b>{count}</b></label>)}</div></fieldset>}
        <fieldset><legend>{tr({ ja: '形式', en: 'Formats', 'zh-CN': '格式' })}</legend><div className="dataset-chips">{datasetFormats.map((format) => <label key={format}><input type="checkbox" checked={formats.includes(format)} onChange={() => setFormats(datasetFormats.filter((item) => item === format ? !formats.includes(item) : formats.includes(item)))} /><span>{formatNames[format]}</span></label>)}</div></fieldset>
        <fieldset><legend>{tr({ ja: '文書ごとの分割（%）', en: 'Split by document (%)', 'zh-CN': '按文档划分（%）' })}</legend><div className="dataset-split">{splits.map((split) => <label key={split}>{splitNames[split]}<input type="number" min={0} max={100} value={ratio[split]} data-testid={`dataset-${split}`} onChange={(event) => setRatio({ ...ratio, [split]: Math.min(100, Math.max(0, Number(event.target.value) || 0)) })} /><small data-testid={`dataset-${split}-count`}>{tr({ ja: '{count}文書', en: 'Documents: {count}', 'zh-CN': '{count} 个文档' }, { count: plan.documents[split].length })}</small></label>)}</div></fieldset>
        {plan.warnings.length > 0 && <ul className="dataset-warnings" data-testid="dataset-warnings">{plan.warnings.map((warning) => <li key={`${warning.code}${warning.format ?? ''}`}>{describe(warning)}</li>)}</ul>}
        {error && <p className="dataset-error" role="alert">{error}</p>}
      </div>
      <footer><button className="ocr-button ocr-dark" data-testid="dataset-save" disabled={Boolean(progress) || !plan.items.length || !formats.length} onClick={() => void save()}>{progress ? <><LoaderCircle className="spin" size={15} />{progress.done} / {progress.total}</> : <><Download size={15} />{tr({ ja: '{count}件を書き出す', en: 'Export {count}', 'zh-CN': '导出 {count} 条' }, { count: plan.items.length })}</>}</button></footer>
    </section>
  </div>;
}
