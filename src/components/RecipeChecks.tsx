import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleX, Download, LoaderCircle, Minus, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { createRecipe, type InspectionRecipe } from '../inspectionRecipe';
import type { HumanLabelRule } from '../documentLabelRules';
import type { PaperOcrDemo } from '../paperOcrTypes';
import { canApply, checkLimits, dryRun, plannedAnnotations, stepFromAnnotation, suggestRequirement, type CheckPage, type PlannedAnnotation, type RecipeChecks as Checks, type RecipeStep, type StepCheck, type StepResult, type StepStatus } from '../recipeChecks';
import { latestRecipes, readRecipes, saveRecipe } from '../recipeLibrary';
import { extractPositionedTextBlocks } from '../textTarget';
import './recipe-checks.css';

const statusNames: Record<StepStatus, { ja: string; en: string; 'zh-CN': string }> = {
  pass: { ja: '適合', en: 'Pass', 'zh-CN': '符合' }, fail: { ja: '不適合', en: 'Fail', 'zh-CN': '不符合' },
  found: { ja: '取得', en: 'Found', 'zh-CN': '已找到' }, skipped: { ja: 'なし', en: 'Not present', 'zh-CN': '不存在' },
  missing: { ja: '見つかりません', en: 'Not found', 'zh-CN': '未找到' }, ambiguous: { ja: '同じ文字が複数あります', en: 'The text appears more than once', 'zh-CN': '该文字出现多次' },
  type_mismatch: { ja: '値を読めません', en: 'Value is unclear', 'zh-CN': '无法读取数值' }, unit_mismatch: { ja: '単位が違います', en: 'Different unit', 'zh-CN': '单位不同' },
  reference_unresolved: { ja: '比較先の値がありません', en: 'Nothing to compare with', 'zh-CN': '没有可比较的值' }, invalid_check: { ja: '条件の値を直してください', en: 'Fix the condition', 'zh-CN': '请修正条件' },
};
const relationNames = { right: { ja: '右', en: 'Right', 'zh-CN': '右侧' }, below: { ja: '下', en: 'Below', 'zh-CN': '下方' }, same: { ja: '同じ行の続き', en: 'Same text', 'zh-CN': '同一文本' } };
const typeNames = { number: { ja: '数値', en: 'Number', 'zh-CN': '数值' }, date: { ja: '日付', en: 'Date', 'zh-CN': '日期' }, text: { ja: '文字', en: 'Text', 'zh-CN': '文本' } };
const opNames = { lte: '≤', gte: '≥', between: '〜', eq: '=' };

const placeholderLabels = new Set(['新しい注釈', 'New annotation', '新注释', 'メモ', 'Note', '备注']);

const emptyStep = (): RecipeStep => ({ id: crypto.randomUUID(), label: '', note: '', anchor: '', relation: 'right', valueType: 'number', unit: '', required: true });
const newChecks = (): Checks => ({ id: crypto.randomUUID(), revision: 1, requires: [], steps: [] });

/** Edits check steps while showing what each one finds in the open document. The preview changes nothing until it is applied. */
export default function RecipeChecks({ session, opened, instruction, labels, apiServerUrl, locked, onLoad, onApply, onDownload, onShow, onClose }: {
  session: PaperOcrDemo; opened: InspectionRecipe | null; instruction: string; labels: HumanLabelRule[]; apiServerUrl: string; locked: boolean;
  onLoad: (recipe: InspectionRecipe) => void;
  onApply: (documentId: string, layout: string, planned: PlannedAnnotation[]) => void;
  onDownload: (recipe: InspectionRecipe) => void;
  onShow: (pageNumber: number) => void;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const [name, setName] = useState(opened?.name ?? session.document.fileName.replace(/\.[^.]+$/, ''));
  const [checks, setChecks] = useState<Checks>(() => opened?.checks ?? newChecks());
  const [pages, setPages] = useState<CheckPage[] | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [saved, setSaved] = useState<InspectionRecipe[]>(() => { try { return latestRecipes(readRecipes(localStorage)); } catch { return []; } });
  const closeRef = useRef<HTMLButtonElement>(null);
  const { document: source } = session;

  useEffect(() => { closeRef.current?.focus(); }, []);
  useEffect(() => {
    const abort = new AbortController(); setPages(null);
    void (async () => {
      try {
        const loaded: CheckPage[] = [];
        for (const page of source.pages) {
          const response = await apiFetch(`/api/documents/${source.documentId}/pages/${page.pageNumber}.svg`, { signal: abort.signal }, apiServerUrl);
          if (!response.ok) throw new Error(`Page ${page.pageNumber}: HTTP ${response.status}`);
          loaded.push({ pageNumber: page.pageNumber, layoutHash: page.layoutHash, blocks: extractPositionedTextBlocks(await response.text(), 1000) });
        }
        if (!abort.signal.aborted) setPages(loaded);
      } catch (cause) { if (!abort.signal.aborted) setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); }
    })();
    return () => abort.abort();
  }, [source.documentId, apiServerUrl]);

  const run = useMemo(() => pages && dryRun(checks, source.documentId, pages), [checks, pages, source.documentId]);
  const change = (update: (value: Checks) => Checks) => { setChecks(update); setMessage(null); };
  const changeStep = (id: string, patch: Partial<RecipeStep>) => change((value) => ({ ...value, steps: value.steps.map((step) => step.id === id ? { ...step, ...patch } : step) }));
  const condition = (step: RecipeStep) => {
    if (!step.check) return '';
    const other = checks.steps.find((item) => item.id === step.check!.step);
    const target = other ? other.label || other.anchor : step.check.value;
    return step.check.op === 'between' ? `${target}〜${step.check.max ?? ''}${step.unit ? ` ${step.unit}` : ''}` : `${opNames[step.check.op]} ${target}${!other && step.unit ? ` ${step.unit}` : ''}`;
  };
  const planned = run ? plannedAnnotations(run, ({ step, status }) => ({
    note: [step.note, step.check ? `${tr(statusNames[status])} (${condition(step)})` : ''].filter(Boolean).join('\n'),
    reason: tr({ ja: '条件 {condition} を満たしていません', en: 'Does not meet {condition}', 'zh-CN': '不满足条件 {condition}' }, { condition: condition(step) }),
  })) : [];
  const unresolved = run?.results.filter((result) => !['pass', 'fail', 'found', 'skipped'].includes(result.status)).length ?? 0;

  const annotations = session.pages.flatMap((page) => page.blocks.filter((block) => !block.provisional && !block.uncertain && block.source !== 'recipe').map((block) => ({ block, pageNumber: page.pageNumber })));
  const addFromAnnotations = () => {
    if (!pages) return;
    const known = new Set(checks.steps.map((step) => `${step.relation}:${step.anchor}`));
    const steps = annotations.flatMap(({ block, pageNumber }) => {
      const step = stepFromAnnotation(block, pageNumber, pages, crypto.randomUUID()); const key = step && `${step.relation}:${step.anchor}`;
      if (!step || known.has(key!)) return [];
      // An annotation nobody named takes the printed label instead of the placeholder.
      known.add(key!); return [{ ...step, label: !step.label || placeholderLabels.has(step.label) ? step.anchor : step.label }];
    }).slice(0, checkLimits.steps - checks.steps.length);
    change((value) => ({ ...value, requires: value.requires.length || !steps.length ? value.requires : [suggestRequirement(pages)].filter(Boolean), steps: [...value.steps, ...steps] }));
    if (!steps.length) setMessage({ tone: 'error', text: tr({ ja: '注釈の近くに、目印にできる文字が見つかりませんでした。', en: 'No usable label text was found next to the annotations.', 'zh-CN': '在注释附近未找到可用作标记的文字。' }) });
  };
  const current = () => createRecipe({ name, instruction, labels, checks: { ...checks, requires: checks.requires.map((text) => text.trim()).filter(Boolean) } });
  /** Unsaved steps stay available, so they can be tried on the next document. */
  const keep = () => { if (checks.steps.length) onLoad(current()); };
  const close = () => { keep(); onClose(); };
  const save = () => {
    try {
      const recipe = saveRecipe(localStorage, current());
      setChecks(recipe.checks!); setSaved(latestRecipes(readRecipes(localStorage))); onLoad(recipe);
      setMessage({ tone: 'ok', text: tr({ ja: '版{revision}を保存しました', en: 'Saved version {revision}', 'zh-CN': '已保存版本 {revision}' }, { revision: recipe.checks!.revision }) });
    } catch (cause) { setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); }
  };
  const load = (id: string) => {
    const recipe = saved.find((item) => item.checks!.id === id);
    if (!recipe) { setChecks(newChecks()); return; }
    setName(recipe.name); setChecks(recipe.checks!); setMessage(null); onLoad(recipe);
  };

  const result = (item: StepResult | undefined) => {
    if (!item) return null;
    const tone = item.status === 'pass' || item.status === 'found' ? 'ok' : item.status === 'fail' ? 'fail' : item.status === 'skipped' ? 'none' : 'stop';
    const Icon = { ok: CircleCheck, fail: CircleX, none: Minus, stop: CircleAlert }[tone];
    return <button className={`recipe-result is-${tone}`} data-status={item.status} disabled={!item.pageNumber && !item.candidatePages} onClick={() => onShow(item.pageNumber ?? item.candidatePages![0]!)}>
      <Icon size={14} aria-hidden="true" /><span><b>{item.text ?? tr(statusNames[item.status])}</b>{item.text && <small>{tr(statusNames[item.status])} · P.{item.pageNumber}</small>}{item.candidatePages && <small>P.{item.candidatePages.join(', ')}</small>}</span>
    </button>;
  };

  return <div className="recipe-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
    <section className="recipe-dialog" role="dialog" aria-modal="true" aria-labelledby="recipe-title" data-testid="recipe-checks">
      <header>
        <h2 id="recipe-title">{tr({ ja: 'チェック手順', en: 'Check steps', 'zh-CN': '检查步骤' })}</h2>
        {saved.length > 0 && <select aria-label={tr({ ja: '保存した手順', en: 'Saved steps', 'zh-CN': '已保存的步骤' })} data-testid="recipe-saved" value={saved.some((item) => item.checks!.id === checks.id) ? checks.id : ''} onChange={(event) => load(event.target.value)}><option value="">{tr({ ja: '新しい手順', en: 'New steps', 'zh-CN': '新步骤' })}</option>{saved.map((item) => <option key={item.checks!.id} value={item.checks!.id}>{item.name} · v{item.checks!.revision}</option>)}</select>}
        <button ref={closeRef} className="ocr-icon-button" aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={close}><X size={16} /></button>
      </header>
      <div className="recipe-scope">
        <label>{tr({ ja: '名前', en: 'Name', 'zh-CN': '名称' })}<input value={name} maxLength={120} onChange={(event) => setName(event.target.value)} /></label>
        <label className={run?.missingRequirements.length ? 'is-missing' : ''}>{tr({ ja: '対象の文書に必ずある文字（1行に1つ）', en: 'Text every matching document contains (one per line)', 'zh-CN': '适用文档必含的文字（每行一个）' })}
          <textarea data-testid="recipe-requires" rows={Math.max(1, Math.min(4, checks.requires.length))} value={checks.requires.join('\n')} onChange={(event) => { const requires = event.target.value.split('\n').slice(0, checkLimits.requires).map((text) => text.slice(0, checkLimits.text)); change((value) => ({ ...value, requires: event.target.value ? requires : [] })); }} /></label>
      </div>
      {run && run.missingRequirements.length > 0 && <p className="recipe-alert" role="alert"><CircleAlert size={14} />{tr({ ja: 'この文書には「{text}」がないため、適用できません。', en: 'This document does not contain “{text}”, so the steps can’t be applied.', 'zh-CN': '此文档不包含“{text}”，因此无法应用。' }, { text: run.missingRequirements.join('」「') })}</p>}
      {run && !run.hasText && <p className="recipe-alert" role="alert"><CircleAlert size={14} />{tr({ ja: 'この文書のプレビューには読み取れる文字がありません。', en: 'This document’s preview has no readable text.', 'zh-CN': '此文档的预览中没有可读取的文字。' })}</p>}
      <div className="recipe-steps">
        {checks.steps.length > 0 && <div className="recipe-step recipe-head" aria-hidden="true"><span>{tr({ ja: '項目', en: 'Item', 'zh-CN': '项目' })}</span><span>{tr({ ja: '目印の文字', en: 'Label text', 'zh-CN': '标记文字' })}</span><span>{tr({ ja: '値の位置', en: 'Value is', 'zh-CN': '值的位置' })}</span><span>{tr({ ja: '種類・単位', en: 'Type, unit', 'zh-CN': '类型和单位' })}</span><span>{tr({ ja: '条件', en: 'Condition', 'zh-CN': '条件' })}</span><span>{tr({ ja: 'この文書', en: 'This document', 'zh-CN': '此文档' })}</span></div>}
        {checks.steps.map((step, index) => {
          const setCheck = (patch: Partial<StepCheck>) => changeStep(step.id, { check: { op: 'lte', value: '', ...step.check, ...patch } });
          const others = checks.steps.filter((item) => item.id !== step.id && item.valueType === step.valueType);
          return <div className="recipe-step" key={step.id} data-testid="recipe-step">
            <input aria-label={tr({ ja: '項目 {index}', en: 'Item {index}', 'zh-CN': '项目 {index}' }, { index: index + 1 })} value={step.label} maxLength={checkLimits.text} onChange={(event) => changeStep(step.id, { label: event.target.value })} />
            <input aria-label={tr({ ja: '目印の文字 {index}', en: 'Label text {index}', 'zh-CN': '标记文字 {index}' }, { index: index + 1 })} value={step.anchor} maxLength={checkLimits.text} onChange={(event) => changeStep(step.id, { anchor: event.target.value })} />
            <select aria-label={tr({ ja: '値の位置 {index}', en: 'Value position {index}', 'zh-CN': '值的位置 {index}' }, { index: index + 1 })} value={step.relation} onChange={(event) => changeStep(step.id, { relation: event.target.value as RecipeStep['relation'] })}>{Object.entries(relationNames).map(([value, label]) => <option key={value} value={value}>{tr(label)}</option>)}</select>
            <span className="recipe-pair"><select aria-label={tr({ ja: '種類 {index}', en: 'Type {index}', 'zh-CN': '类型 {index}' }, { index: index + 1 })} value={step.valueType} onChange={(event) => changeStep(step.id, { valueType: event.target.value as RecipeStep['valueType'], check: undefined, ...(event.target.value === 'number' ? {} : { unit: '' }) })}>{Object.entries(typeNames).map(([value, label]) => <option key={value} value={value}>{tr(label)}</option>)}</select>
              {step.valueType === 'number' && <input aria-label={tr({ ja: '単位 {index}', en: 'Unit {index}', 'zh-CN': '单位 {index}' }, { index: index + 1 })} value={step.unit} maxLength={40} onChange={(event) => changeStep(step.id, { unit: event.target.value })} />}</span>
            <span className="recipe-pair is-condition"><select aria-label={tr({ ja: '条件 {index}', en: 'Condition {index}', 'zh-CN': '条件 {index}' }, { index: index + 1 })} value={step.check?.op ?? ''} onChange={(event) => { const op = event.target.value as StepCheck['op'] | ''; if (!op) changeStep(step.id, { check: undefined }); else setCheck({ op, ...(op === 'between' ? { step: undefined } : { max: undefined }) }); }}><option value="">{tr({ ja: 'なし', en: 'None', 'zh-CN': '无' })}</option>{Object.entries(opNames).filter(([op]) => step.valueType !== 'text' || op === 'eq').map(([op, label]) => <option key={op} value={op}>{label}</option>)}</select>
              {step.check && step.check.op !== 'between' && others.length > 0 && <select aria-label={tr({ ja: '比較先 {index}', en: 'Compare with {index}', 'zh-CN': '比较对象 {index}' }, { index: index + 1 })} value={step.check.step ?? ''} onChange={(event) => setCheck({ step: event.target.value || undefined })}><option value="">{tr({ ja: '値', en: 'Value', 'zh-CN': '值' })}</option>{others.map((item) => <option key={item.id} value={item.id}>{item.label || item.anchor}</option>)}</select>}
              {step.check && !step.check.step && <input aria-label={tr({ ja: '条件の値 {index}', en: 'Condition value {index}', 'zh-CN': '条件值 {index}' }, { index: index + 1 })} value={step.check.value} maxLength={checkLimits.text} onChange={(event) => setCheck({ value: event.target.value })} />}
              {step.check?.op === 'between' && <input aria-label={tr({ ja: '条件の上限 {index}', en: 'Condition maximum {index}', 'zh-CN': '条件上限 {index}' }, { index: index + 1 })} value={step.check.max ?? ''} maxLength={checkLimits.text} onChange={(event) => setCheck({ max: event.target.value })} />}</span>
            {result(run?.results[index]) ?? <LoaderCircle size={14} className="spin" />}
            <button className="ocr-icon-button" aria-label={tr({ ja: '手順 {index} を削除', en: 'Remove step {index}', 'zh-CN': '删除步骤 {index}' }, { index: index + 1 })} onClick={() => change((value) => ({ ...value, steps: value.steps.filter((item) => item.id !== step.id).map((item) => item.check?.step === step.id ? { ...item, check: undefined } : item) }))}><Trash2 size={14} /></button>
          </div>;
        })}
        <div className="recipe-add">
          <button className="ocr-button ocr-compact" data-testid="recipe-from-annotations" disabled={!pages || !annotations.length || checks.steps.length >= checkLimits.steps} onClick={addFromAnnotations}><Plus size={13} />{tr({ ja: '確定した注釈から追加 ({count})', en: 'Add from confirmed annotations ({count})', 'zh-CN': '从已确认的注释添加 ({count})' }, { count: annotations.length })}</button>
          <button className="ocr-text-button" disabled={checks.steps.length >= checkLimits.steps} onClick={() => change((value) => ({ ...value, steps: [...value.steps, emptyStep()] }))}>{tr({ ja: '空の手順を追加', en: 'Add an empty step', 'zh-CN': '添加空步骤' })}</button>
        </div>
      </div>
      <footer>
        {message && <p role={message.tone === 'error' ? 'alert' : 'status'} className={`is-${message.tone}`}>{message.text}</p>}
        <button className="ocr-text-button" disabled={!checks.steps.length} onClick={() => { try { onDownload(current()); } catch (cause) { setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); } }}><Download size={13} />{tr({ ja: 'ファイル', en: 'File', 'zh-CN': '文件' })}</button>
        <button className="ocr-button" data-testid="recipe-save" disabled={!checks.steps.length} onClick={save}>{tr({ ja: '保存', en: 'Save', 'zh-CN': '保存' })}</button>
        <button className="ocr-button ocr-dark" data-testid="recipe-apply" disabled={locked || !run || !canApply(run)} onClick={() => { if (!run) return; keep(); onApply(source.documentId, run.layout, planned); }}>{tr({ ja: '{count}件の注釈を付ける', en: 'Add {count} annotations', 'zh-CN': '添加 {count} 条注释' }, { count: planned.length })}{unresolved > 0 && planned.length > 0 && <small>{tr({ ja: '未解決 {count}', en: '{count} unresolved', 'zh-CN': '{count} 项未解决' }, { count: unresolved })}</small>}</button>
      </footer>
    </section>
  </div>;
}
