import { useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleX, Download, LoaderCircle, Minus, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { apiFetch } from '../api';
import { useI18n } from '../i18n';
import { createRecipe, nextRevision, parseRecipe, recipeExample, type InspectionRecipe } from '../inspectionRecipe';
import type { HumanLabelRule } from '../documentLabelRules';
import type { PaperOcrDemo } from '../paperOcrTypes';
import { canApply, checkLimits, dryRun, plannedAnnotations, stepFromAnnotation, suggestRequirement, type CheckPage, type PlannedAnnotation, type RecipeChecks as Checks, type RecipeStep, type StepCheck, type StepResult, type StepStatus } from '../recipeChecks';
import { groundProposals, stepKey, proposalLimits, stepProposalInput, type ProposalRecord, type StepProposal, type StepProposalInput } from '../stepProposals';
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
const missingNames = { report: { ja: '確認する', en: 'Report', 'zh-CN': '提示' }, skip: { ja: '飛ばす', en: 'Skip', 'zh-CN': '跳过' } };
const opNames = { lte: '≤', gte: '≥', between: '〜', eq: '=' };

const placeholderLabels = new Set(['新しい注釈', 'New annotation', '新注释', 'メモ', 'Note', '备注']);

const emptyStep = (): RecipeStep => ({ id: crypto.randomUUID(), label: '', note: '', anchor: '', relation: 'right', valueType: 'number', unit: '', required: true });
const newChecks = (): Checks => ({ id: crypto.randomUUID(), revision: 1, requires: [], steps: [] });

/** Edits check steps while showing what each one finds in the open document. The preview changes nothing until it is applied. */
export default function RecipeChecks({ session, opened, file, instruction, labels, apiServerUrl, locked, onLoad, onOpen, onApply, onPropose, onSave, onShow, onClose }: {
  session: PaperOcrDemo; opened: InspectionRecipe | null; /** The recipe as it was last written to or read from a file. */ file: InspectionRecipe | null; instruction: string; labels: HumanLabelRule[]; apiServerUrl: string; locked: boolean;
  onLoad: (recipe: InspectionRecipe) => void;
  onOpen: (recipe: InspectionRecipe) => void;
  onApply: (documentId: string, layout: string, planned: PlannedAnnotation[]) => void;
  onPropose: (input: StepProposalInput, signal: AbortSignal) => Promise<StepProposal[]>;
  onSave: (recipe: InspectionRecipe) => void;
  onShow: (pageNumber: number) => void;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const [name, setName] = useState(opened?.name ?? session.document.fileName.replace(/\.[^.]+$/, ''));
  const [checks, setChecks] = useState<Checks>(() => opened?.checks ?? newChecks());
  const [pages, setPages] = useState<CheckPage[] | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  /** Steps a model proposed. They belong to this dialog only until the person adds them one by one. */
  const [proposals, setProposals] = useState<RecipeStep[]>([]);
  const [records, setRecords] = useState<ProposalRecord[]>([]);
  const [withExample, setWithExample] = useState(false);
  const [proposing, setProposing] = useState<AbortController | null>(null);
  const proposingRef = useRef<AbortController | null>(null);
  const latest = useRef<RecipeStep[]>([]); latest.current = [...checks.steps, ...proposals];
  const fileRef = useRef<HTMLInputElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { document: source } = session;

  useEffect(() => { closeRef.current?.focus(); return () => proposingRef.current?.abort(); }, []);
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
  const offered = useMemo(() => {
    const added = new Map(checks.steps.map((step) => [stepKey(step), step.id]));
    const ids = new Map(proposals.map((step) => [step.id, added.get(stepKey(step)) ?? step.id]));
    // When the person already made the step a suggestion compares with, it uses that one.
    return proposals.filter((step) => !added.has(stepKey(step))).map((step) => step.check?.step ? { ...step, check: { ...step.check, step: ids.get(step.check.step) ?? step.check.step } } : step);
  }, [checks.steps, proposals]);
  const offeredResults = useMemo(() => pages && dryRun({ ...checks, steps: [...checks.steps, ...offered] }, source.documentId, pages).results.slice(checks.steps.length), [checks, offered, pages, source.documentId]);
  const change = (update: (value: Checks) => Checks) => { setChecks(update); setMessage(null); };
  const changeStep = (id: string, patch: Partial<RecipeStep>) => change((value) => ({ ...value, steps: value.steps.map((step) => step.id === id ? { ...step, ...patch } : step) }));
  const condition = (step: RecipeStep) => {
    if (!step.check) return '';
    const other = [...checks.steps, ...offered].find((item) => item.id === step.check!.step);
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
    const taken = new Set(checks.steps.map(stepKey));
    const steps = annotations.flatMap(({ block, pageNumber }) => {
      const step = stepFromAnnotation(block, pageNumber, pages, crypto.randomUUID());
      if (!step || taken.has(stepKey(step))) return [];
      // An annotation nobody named takes the printed label instead of the placeholder.
      taken.add(stepKey(step)); return [{ ...step, label: !step.label || placeholderLabels.has(step.label) ? step.anchor : step.label }];
    }).slice(0, checkLimits.steps - checks.steps.length);
    change((value) => ({ ...value, requires: value.requires.length || !steps.length ? value.requires : [suggestRequirement(pages)].filter(Boolean), steps: [...value.steps, ...steps] }));
    if (!steps.length) setMessage({ tone: 'error', text: tr({ ja: '注釈の近くに、目印にできる文字が見つかりませんでした。', en: 'No usable label text was found next to the annotations.', 'zh-CN': '在注释附近未找到可用作标记的文字。' }) });
  };
  const stopProposing = () => { proposingRef.current?.abort(); proposingRef.current = null; setProposing(null); };
  const propose = async () => {
    if (!pages) return;
    const abort = new AbortController(); proposingRef.current = abort; setProposing(abort); setMessage(null);
    try {
      const { input, sources } = stepProposalInput(annotations, pages);
      const steps = input.examples.length ? await onPropose(input, abort.signal) : [];
      // A stopped request, or one for a dialog that has closed, changes nothing.
      if (abort.signal.aborted) return;
      const record = { id: crypto.randomUUID(), input, sources, steps };
      const found = groundProposals(record, pages, latest.current);
      if (input.examples.length) setRecords((value) => [...value, record].slice(-proposalLimits.records));
      setProposals((value) => [...value, ...found]);
      if (!found.length) setMessage({ tone: 'ok', text: tr({ ja: '追加できる案はありませんでした', en: 'No new steps to suggest', 'zh-CN': '没有可添加的建议' }) });
    } catch (cause) { if (!abort.signal.aborted) setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); }
    finally { if (proposingRef.current === abort) { proposingRef.current = null; setProposing(null); } }
  };
  const accept = (step: RecipeStep) => {
    change((value) => ({ ...value, requires: value.requires.length || !pages ? value.requires : [suggestRequirement(pages)].filter(Boolean), steps: [...value.steps, step] }));
    setProposals((value) => value.filter((item) => item.id !== step.id));
  };
  const dismiss = (id: string) => setProposals((value) => value.filter((item) => item.id !== id).map((item) => item.check?.step === id ? { ...item, check: undefined } : item));
  const current = () => createRecipe({ name, instruction, labels, checks: { ...checks, requires: checks.requires.map((text) => text.trim()).filter(Boolean) } });
  /** Unsaved steps stay available, so they can be tried on the next document. */
  const keep = () => { if (checks.steps.length) onLoad(current()); };
  const close = () => { keep(); onClose(); };
  const save = () => {
    try {
      const recipe = nextRevision({ ...current(), ...(withExample && run ? { example: recipeExample(run, source.sourceHash, records) } : {}) }, file);
      onSave(recipe); setChecks(recipe.checks!);
      setMessage({ tone: 'ok', text: tr({ ja: '版{revision}をファイルに書き出しました', en: 'Exported version {revision}', 'zh-CN': '已导出版本 {revision}' }, { revision: recipe.checks!.revision }) });
    } catch (cause) { setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); }
  };
  // Steps live only in this tab until they are exported, so replacing them asks first.
  const unsaved = () => { if (!checks.steps.length) return false; try { return nextRevision({ ...current(), example: file?.example }, file) !== file; } catch { return true; } };
  const open = async (chosen: File) => {
    try {
      const recipe = parseRecipe(await chosen.text());
      if (!recipe.checks) throw new Error(tr({ ja: 'このファイルにはチェック手順がありません。', en: 'This file has no check steps.', 'zh-CN': '此文件中没有检查步骤。' }));
      if (unsaved() && !window.confirm(tr({ ja: '書き出していない手順は失われます。「{name}」に置き換えますか？', en: 'Steps you have not exported will be lost. Replace them with “{name}”?', 'zh-CN': '尚未导出的步骤将丢失。要替换为“{name}”吗？' }, { name: recipe.name || chosen.name }))) return;
      setProposals([]); setRecords([]); setName(recipe.name); setChecks(recipe.checks); setMessage(null); onOpen(recipe);
    } catch (cause) { setMessage({ tone: 'error', text: cause instanceof Error ? cause.message : String(cause) }); }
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
        <button className="ocr-text-button" data-testid="recipe-import" onClick={() => fileRef.current?.click()}><Upload size={13} />{tr({ ja: '読み込む', en: 'Import', 'zh-CN': '导入' })}</button>
        <input ref={fileRef} className="visually-hidden" tabIndex={-1} aria-hidden="true" data-testid="recipe-import-file" type="file" accept=".json,application/json" onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ''; if (chosen) void open(chosen); }} />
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
        {checks.steps.length + offered.length > 0 && <div className="recipe-step recipe-head" aria-hidden="true"><span>{tr({ ja: '項目', en: 'Item', 'zh-CN': '项目' })}</span><span>{tr({ ja: '目印の文字', en: 'Label text', 'zh-CN': '标记文字' })}</span><span>{tr({ ja: '値の位置', en: 'Value is', 'zh-CN': '值的位置' })}</span><span>{tr({ ja: '種類・単位', en: 'Type, unit', 'zh-CN': '类型和单位' })}</span><span>{tr({ ja: '条件', en: 'Condition', 'zh-CN': '条件' })}</span><span>{tr({ ja: 'ないとき', en: 'If missing', 'zh-CN': '缺少时' })}</span><span>{tr({ ja: 'この文書', en: 'This document', 'zh-CN': '此文档' })}</span></div>}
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
            <select aria-label={tr({ ja: 'ないとき {index}', en: 'If missing {index}', 'zh-CN': '缺少时 {index}' }, { index: index + 1 })} value={step.required ? 'report' : 'skip'} onChange={(event) => changeStep(step.id, { required: event.target.value === 'report' })}>{Object.entries(missingNames).map(([value, label]) => <option key={value} value={value}>{tr(label)}</option>)}</select>
            {result(run?.results[index]) ?? <LoaderCircle size={14} className="spin" />}
            <button className="ocr-icon-button" aria-label={tr({ ja: '手順 {index} を削除', en: 'Remove step {index}', 'zh-CN': '删除步骤 {index}' }, { index: index + 1 })} onClick={() => { dismiss(step.id); change((value) => ({ ...value, steps: value.steps.filter((item) => item.id !== step.id).map((item) => item.check?.step === step.id ? { ...item, check: undefined } : item) })); }}><Trash2 size={14} /></button>
          </div>;
        })}
        {offered.map((step, index) => {
          // A comparison needs the step it refers to, so that one is added first.
          const waiting = step.check?.step && offered.find((item) => item.id === step.check!.step);
          return <div className="recipe-step is-proposal" key={step.id} data-testid="recipe-proposal">
            <span>{step.label}</span><span>{step.anchor}</span><span>{tr(relationNames[step.relation])}</span><span>{[tr(typeNames[step.valueType]), step.unit].filter(Boolean).join(' · ')}</span>
            <span>{condition(step)}</span><span>{tr(missingNames[step.required ? 'report' : 'skip'])}</span>
            {result(offeredResults?.[index]) ?? <span />}
            <span className="recipe-decide"><button className="ocr-icon-button" disabled={Boolean(waiting) || checks.steps.length >= checkLimits.steps} title={waiting && tr({ ja: '先に「{name}」を追加してください', en: 'Add “{name}” first', 'zh-CN': '请先添加“{name}”' }, { name: waiting.label })} aria-label={tr({ ja: '「{name}」の案を追加', en: 'Add suggestion “{name}”', 'zh-CN': '添加建议“{name}”' }, { name: step.label })} onClick={() => accept(step)}><Plus size={15} /></button>
              <button className="ocr-icon-button" aria-label={tr({ ja: '「{name}」の案を消す', en: 'Dismiss suggestion “{name}”', 'zh-CN': '忽略建议“{name}”' }, { name: step.label })} onClick={() => dismiss(step.id)}><X size={14} /></button></span>
          </div>;
        })}
        <div className="recipe-add">
          <button className="ocr-button ocr-compact" data-testid="recipe-from-annotations" disabled={!pages || !annotations.length || checks.steps.length >= checkLimits.steps} onClick={addFromAnnotations}><Plus size={13} />{tr({ ja: '確定した注釈から追加 ({count})', en: 'Add from confirmed annotations ({count})', 'zh-CN': '从已确认的注释添加 ({count})' }, { count: annotations.length })}</button>
          <button className="ocr-button ocr-compact" data-testid="recipe-propose" disabled={!proposing && (!pages || !annotations.length || checks.steps.length >= checkLimits.steps)} onClick={() => { if (proposing) stopProposing(); else void propose(); }}>{proposing ? <><LoaderCircle size={13} className="spin" />{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</> : <><Sparkles size={13} />{tr({ ja: 'AIに提案させる', en: 'Suggest with AI', 'zh-CN': 'AI 建议' })}</>}</button>
          <button className="ocr-text-button" disabled={checks.steps.length >= checkLimits.steps} onClick={() => change((value) => ({ ...value, steps: [...value.steps, emptyStep()] }))}>{tr({ ja: '空の手順を追加', en: 'Add an empty step', 'zh-CN': '添加空步骤' })}</button>
        </div>
      </div>
      <footer>
        {message && <p role={message.tone === 'error' ? 'alert' : 'status'} className={`is-${message.tone}`}>{message.text}</p>}
        <label className="recipe-example"><input type="checkbox" data-testid="recipe-example" checked={withExample} onChange={(event) => setWithExample(event.target.checked)} />{tr({ ja: 'この文書の例も含める', en: 'Include an example from this document', 'zh-CN': '包含此文档的示例' })}</label>
        <button className="ocr-button" data-testid="recipe-save" disabled={!checks.steps.length} onClick={save}><Download size={13} />{tr({ ja: '書き出す', en: 'Export', 'zh-CN': '导出' })}</button>
        <button className="ocr-button ocr-dark" data-testid="recipe-apply" disabled={locked || !run || !canApply(run)} onClick={() => { if (!run) return; keep(); onApply(source.documentId, run.layout, planned); }}>{tr({ ja: '{count}件の注釈を付ける', en: 'Add {count} annotations', 'zh-CN': '添加 {count} 条注释' }, { count: planned.length })}{unresolved > 0 && planned.length > 0 && <small>{tr({ ja: '未解決 {count}', en: '{count} unresolved', 'zh-CN': '{count} 项未解决' }, { count: unresolved })}</small>}</button>
      </footer>
    </section>
  </div>;
}
