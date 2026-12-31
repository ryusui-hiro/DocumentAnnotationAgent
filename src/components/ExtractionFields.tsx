import { useId, useRef, useState } from 'react';
import { humanLabelRuleLimits as limits, prepareHumanLabelRules } from '../documentLabelRules';
import type { HumanLabelRule, LabelRuleIssue } from '../documentLabelRules';
import { fieldPresets, presetRules, type FieldPreset } from '../fieldPresets';
import { FieldYamlError, parseFields, fieldsYaml, readFieldsFile, yamlForFields } from '../extractionFields';
import { tr } from '../i18n';
import './ExtractionFields.css';

type Row = HumanLabelRule & { id: number };
type Props = {
  rules: HumanLabelRule[]; disabled: boolean; canExport: boolean; resultInfo?: string;
  onApply: (rules: HumanLabelRule[]) => void; onExport: (format: 'json' | 'csv') => void;
};

const issueText = (issue: LabelRuleIssue) => ({
  too_many: tr({ ja: `項目は${limits.count}件までです。`, en: `Use at most ${limits.count} fields.`, 'zh-CN': `最多 ${limits.count} 个字段。` }),
  missing_name: tr({ ja: '項目名を入力してください。', en: 'Every field needs a name.', 'zh-CN': '请填写字段名称。' }),
  name_too_long: tr({ ja: `項目名は${limits.name}文字までです。`, en: `Names can have up to ${limits.name} characters.`, 'zh-CN': `名称最多 ${limits.name} 个字符。` }),
  description_too_long: tr({ ja: `説明は${limits.description}文字までです。`, en: `Descriptions can have up to ${limits.description} characters.`, 'zh-CN': `说明最多 ${limits.description} 个字符。` }),
  duplicate_name: tr({ ja: '項目名が重複しています。', en: 'Field names must be unique.', 'zh-CN': '字段名称不能重复。' }),
})[issue];

const errorText = (cause: unknown) => cause instanceof FieldYamlError ? ({
  too_large: tr({ ja: '項目の定義は64 KBまでです。', en: 'Field definitions can be up to 64 KB.', 'zh-CN': '字段定义不能超过 64 KB。' }),
  not_utf8: tr({ ja: 'UTF-8で保存したYAMLを選択してください。', en: 'Choose a YAML file saved as UTF-8.', 'zh-CN': '请选择以 UTF-8 保存的 YAML 文件。' }),
  multiline_name: tr({ ja: '項目名は改行を含めず1行で入力してください。', en: 'Use a single line for each field name.', 'zh-CN': '每个字段名称必须在一行内。' }),
})[cause.issue] : cause instanceof Error ? cause.message : String(cause);

export function ExtractionFields({ rules, disabled, onApply, onExport, canExport, resultInfo }: Props) {
  const uid = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const nextId = useRef(1);
  const revision = useRef(0);
  const [pending, setPending] = useState<{ question: string; accept: () => void }>();
  const [preset, setPreset] = useState<FieldPreset>(fieldPresets[0]);
  const [mode, setMode] = useState<'form' | 'yaml'>('form');
  const [rows, setRows] = useState<Row[]>([]);
  const [yaml, setYaml] = useState('');
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [focusId, setFocusId] = useState(0);

  const title = tr({ ja: '抽出項目', en: 'Extraction fields', 'zh-CN': '提取字段' });
  const nameText = tr({ ja: '項目名', en: 'Field name', 'zh-CN': '字段名称' });
  const descriptionText = tr({ ja: '説明', en: 'Description', 'zh-CN': '说明' });
  const toRows = (list: HumanLabelRule[]): Row[] => list.map(({ name, description }) => ({ name, description, id: nextId.current++ }));
  const check = (list: HumanLabelRule[]) => {
    const result = prepareHumanLabelRules(list.map(({ name, description }) => ({ name, description })));
    if (result.issue) throw new Error(issueText(result.issue));
    return result.rules;
  };
  const attempt = (action: () => void) => {
    try { setError(''); action(); } catch (cause) { setError(errorText(cause)); }
  };
  const readDraft = () => check(mode === 'form' ? rows : yaml.trim() ? parseFields(yaml) : []);
  const edited = () => { revision.current++; setDirty(true); setError(''); };
  const open = () => {
    revision.current++; setPending(undefined);
    setRows(toRows(rules)); setYaml(''); setMode('form'); setDirty(false); setError(''); setFocusId(0);
    dialog.current?.showModal();
  };
  const close = () => {
    revision.current++;
    if (pending) setPending(undefined);
    else if (dirty) setPending({
      question: tr({ ja: '未適用の変更を破棄しますか？', en: 'Discard unapplied changes?', 'zh-CN': '放弃未应用的更改？' }),
      accept: () => dialog.current?.close(),
    });
    else dialog.current?.close();
  };
  const switchMode = (next: 'form' | 'yaml') => {
    if (next === mode) return;
    revision.current++;
    attempt(() => {
      const draft = readDraft();
      if (next === 'yaml') setYaml(draft.length || yaml.trim() ? yamlForFields(draft, yaml) : '');
      else setRows(toRows(draft));
      setFocusId(0); setMode(next);
    });
  };
  const replaceDraft = (list: HumanLabelRule[], text = fieldsYaml(list)) => {
    revision.current++;
    const accept = () => { setRows(toRows(list)); setYaml(text); setFocusId(0); edited(); };
    const hasDraft = mode === 'yaml' ? yaml.trim() : rows.some((row) => row.name.trim() || row.description.trim());
    if (hasDraft) setPending({
      question: tr({ ja: '編集中の項目をすべて置き換えますか？', en: 'Replace all fields in this draft?', 'zh-CN': '替换草稿中的所有字段？' }),
      accept,
    });
    else accept();
  };
  const load = async (picked?: File) => {
    if (!picked) return;
    const request = ++revision.current;
    try {
      const text = await readFieldsFile(picked);
      if (request === revision.current && dialog.current?.open) attempt(() => replaceDraft(check(parseFields(text)), text));
    } catch (cause) {
      if (request === revision.current && dialog.current?.open) setError(cause instanceof FieldYamlError ? errorText(cause)
        : tr({ ja: 'ファイルを読み込めませんでした。', en: 'Could not read the file.', 'zh-CN': '无法读取文件。' }));
    }
  };
  const download = () => attempt(() => {
    const draft = readDraft();
    const url = URL.createObjectURL(new Blob([yamlForFields(draft, yaml)], { type: 'application/yaml' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'extraction-fields.yaml'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const update = (id: number, patch: Partial<HumanLabelRule>) => { setRows((all) => all.map((row) => row.id === id ? { ...row, ...patch } : row)); edited(); };
  const add = () => { const id = nextId.current++; setRows((all) => [...all, { id, name: '', description: '' }]); setFocusId(id); edited(); };
  const remove = (id: number) => { setRows((all) => all.filter((row) => row.id !== id)); edited(); requestAnimationFrame(() => addButton.current?.focus()); };
  const apply = () => attempt(() => {
    revision.current++;
    const draft = readDraft();
    const accept = () => { onApply(draft); setDirty(false); dialog.current?.close(); };
    if (!draft.length && rules.length) setPending({
      question: tr({ ja: '適用中の抽出項目をすべて外しますか？', en: 'Remove all applied fields?', 'zh-CN': '移除所有已应用的字段？' }),
      accept,
    });
    else accept();
  });

  return <>
    <button type="button" className="ef-trigger" aria-haspopup="dialog" disabled={disabled} onClick={open}>{title}<span className="ef-count">{rules.length}</span></button>
    <dialog ref={dialog} className="ef-dialog" aria-labelledby={`${uid}-title`} aria-describedby={`${uid}-note`}
      onCancel={(event) => { if (event.target === event.currentTarget) { event.preventDefault(); close(); } }} onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); close(); }
      }}>
      <header className="ef-bar"><h2 id={`${uid}-title`}>{title}</h2>
        <button type="button" onClick={close}>{tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}</button></header>
      {pending && <div className="ef-bar ef-confirm" role="alert">
        <span>{pending.question}</span>
        <button type="button" autoFocus onClick={() => setPending(undefined)}>{tr({ ja: 'キャンセル', en: 'Cancel', 'zh-CN': '取消' })}</button>
        <button type="button" disabled={disabled} onClick={() => { setPending(undefined); pending.accept(); }}>{tr({ ja: '続ける', en: 'Continue', 'zh-CN': '继续' })}</button>
      </div>}
      <div className="ef-body" inert={!!pending}>
        <p id={`${uid}-note`} className="ef-note">{tr({ ja: '適用するとラベルを更新します。入力済みの指示はそのまま使います。', en: "Applying updates the labels and keeps any custom instruction.", 'zh-CN': '应用后会更新标签，保留已输入的指令。' })}</p>
        <div className="ef-preset">
          <label htmlFor={`${uid}-preset`}>{tr({ ja: 'テンプレート', en: 'Template', 'zh-CN': '模板' })}</label>
          <select id={`${uid}-preset`} disabled={disabled} value={preset.id}
            onChange={(event) => setPreset(fieldPresets.find(item => item.id === event.target.value) ?? fieldPresets[0])}>
            {fieldPresets.map(item => <option key={item.id} value={item.id}>
              {tr(item.label)} · {tr({ ja: '{n}項目', en: '{n} fields', 'zh-CN': '{n} 个字段' }, { n: item.fields.length })}
            </option>)}
          </select>
          <button type="button" disabled={disabled} onClick={() => attempt(() => replaceDraft(presetRules(preset, tr)))}>
            {tr({ ja: '下書きに読み込む', en: 'Load into draft', 'zh-CN': '载入草稿' })}
          </button>
        </div>
        <div className="ef-tools">
          <div className="ef-modes" role="group" aria-label={tr({ ja: '編集方法', en: 'Editor', 'zh-CN': '编辑方式' })}>
            <button type="button" aria-pressed={mode === 'form'} onClick={() => switchMode('form')}>{tr({ ja: 'フォーム', en: 'Form', 'zh-CN': '表单' })}</button>
            <button type="button" aria-pressed={mode === 'yaml'} onClick={() => switchMode('yaml')}>YAML</button>
          </div>
          <button type="button" disabled={disabled} onClick={() => file.current?.click()}>{tr({ ja: 'YAMLを読み込む', en: 'Load YAML', 'zh-CN': '加载 YAML' })}</button>
          <button type="button" onClick={download}>{tr({ ja: 'YAMLを保存', en: 'Download YAML', 'zh-CN': '下载 YAML' })}</button>
          <input ref={file} type="file" hidden accept=".yaml,.yml" onChange={(event) => { const picked = event.target.files?.[0]; event.target.value = ''; void load(picked); }} />
        </div>
        {error && <p className="ef-error" role="alert">{error}</p>}
        <fieldset disabled={disabled} aria-label={title}>
          {mode === 'form' ? <>
            <ol className="ef-rows">{rows.map((row, index) => <li key={row.id}>
              <label>{nameText}<input autoFocus={row.id === focusId} value={row.name} maxLength={limits.name} onChange={(event) => update(row.id, { name: event.target.value })} /></label>
              <label>{descriptionText}<textarea rows={2} value={row.description} maxLength={limits.description} onChange={(event) => update(row.id, { description: event.target.value })} /></label>
              <button type="button" aria-label={`${tr({ ja: '削除', en: 'Remove', 'zh-CN': '删除' })}: ${row.name || index + 1}`} onClick={() => remove(row.id)}>{tr({ ja: '削除', en: 'Remove', 'zh-CN': '删除' })}</button>
            </li>)}</ol>
            <button ref={addButton} type="button" aria-disabled={rows.length >= limits.count} onClick={() => rows.length < limits.count ? add() : setError(issueText('too_many'))}>{tr({ ja: '項目を追加', en: 'Add field', 'zh-CN': '添加字段' })}</button>
          </> : <label>{tr({ ja: 'YAMLを編集または貼り付け', en: 'Edit or paste YAML', 'zh-CN': '编辑或粘贴 YAML' })}
            <textarea className="ef-yaml" value={yaml} rows={14} spellCheck={false} autoCapitalize="off" placeholder={fieldsYaml(presetRules(preset, tr))} onChange={(event) => { setYaml(event.target.value); edited(); }} /></label>}
        </fieldset>
      </div>
      <footer className="ef-bar" inert={!!pending}>
        {resultInfo && <small className="ef-result-info">{resultInfo}</small>}
        <div className="ef-export" role="group" aria-label={tr({ ja: '前回の抽出結果を書き出す', en: 'Export last extraction results', 'zh-CN': '导出上次提取结果' })}>
          <span>{tr({ ja: '前回の抽出結果', en: 'Last results', 'zh-CN': '上次提取结果' })}</span>
          <button type="button" disabled={!canExport} onClick={() => onExport('json')}>JSON</button>
          <button type="button" disabled={!canExport} onClick={() => onExport('csv')}>CSV</button>
        </div>
        <button type="button" className="ef-primary" disabled={disabled} onClick={apply}>{tr({ ja: '文書に適用', en: 'Apply to document', 'zh-CN': '应用到文档' })}</button>
      </footer>
    </dialog>
  </>;
}
