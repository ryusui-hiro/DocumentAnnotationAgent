import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FolderOpen, ScanLine, Trash2 } from 'lucide-react';
import { assetUrl } from '../runtime';
import { useI18n } from '../i18n';
import { createWidget, type AstraWidget, type WidgetState } from './runtime';
import { evaluateBinding, parseWidgetScene, type BindingKind, type BindingStatus, type MotionProperty, type WidgetBinding, type WidgetScene } from './scene';
import { prepareSvg } from './svgDocument';
import './widget-studio.css';

const kinds: BindingKind[] = ['text', 'number', 'color', 'visibility', 'image', 'motion'];
const kindNames = {
  text: { ja: '文字', en: 'Text', 'zh-CN': '文字' }, number: { ja: '数値', en: 'Number', 'zh-CN': '数值' }, color: { ja: '色', en: 'Colour', 'zh-CN': '颜色' },
  visibility: { ja: '表示／非表示', en: 'Show / hide', 'zh-CN': '显示／隐藏' }, image: { ja: '画像', en: 'Image', 'zh-CN': '图像' }, motion: { ja: '動き', en: 'Motion', 'zh-CN': '动作' },
};
const statusNames: Record<BindingStatus, { ja: string; en: string; 'zh-CN': string }> = {
  ok: { ja: '反映中', en: 'Shown', 'zh-CN': '已显示' }, missing: { ja: '値がない', en: 'No value', 'zh-CN': '没有值' }, 'type-mismatch': { ja: '型が違う', en: 'Wrong type', 'zh-CN': '类型不符' },
  'unit-mismatch': { ja: '単位が違う', en: 'Wrong unit', 'zh-CN': '单位不符' }, 'out-of-range': { ja: '範囲外', en: 'Out of range', 'zh-CN': '超出范围' }, stale: { ja: '古い値', en: 'Out of date', 'zh-CN': '已过期' },
  'unresolved-element': { ja: '部品が見つからない', en: 'Part not found', 'zh-CN': '找不到部件' },
};
const save = (blob: Blob, name: string) => { const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
/** Every path to a plain value in the sample, offered as completions for the key field. */
function dataKeys(value: unknown, path = '', found: string[] = []): string[] {
  if (found.length >= 200) return found;
  if (value !== null && typeof value === 'object') { for (const [name, child] of Object.entries(value)) dataKeys(child, path ? `${path}.${name}` : name, found); }
  else if (path) found.push(path);
  return found;
}

/** Ties parts of an SVG to JSON values, shows the result with sample data, and saves it for embedding. */
export default function WidgetStudio() {
  const { tr } = useI18n();
  const [scene, setScene] = useState<WidgetScene | null>(null);
  const [sample, setSample] = useState('{}');
  const [selected, setSelected] = useState('');
  const [state, setState] = useState<WidgetState | null>(null);
  const [error, setError] = useState('');
  const [removed, setRemoved] = useState<string[]>([]);
  const host = useRef<HTMLDivElement>(null);
  const widget = useRef<AstraWidget | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const data = useMemo(() => { try { return { value: JSON.parse(sample) as unknown, error: '' }; } catch (cause) { return { value: undefined, error: cause instanceof Error ? cause.message : String(cause) }; } }, [sample]);
  const latestData = useRef(data); latestData.current = data;
  const keys = useMemo(() => dataKeys(data.value), [data]);

  const open = (text: string, name: string) => {
    setError('');
    try {
      const saved = text.trimStart().startsWith('{') ? parseWidgetScene(JSON.parse(text)) : null;
      const prepared = prepareSvg(saved?.svg ?? text, new DOMParser());
      setRemoved(prepared.removed); setSelected('');
      setScene({ kind: 'astra-widget', version: 1, name: saved?.name ?? name.replace(/\.[^.]+$/u, ''), svg: new XMLSerializer().serializeToString(prepared.root), bindings: saved?.bindings ?? [] });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const openExample = async () => {
    try {
      const [sceneResponse, dataResponse] = await Promise.all([fetch(assetUrl('demos/widget-price-board.json')), fetch(assetUrl('demos/widget-price-board.data.json'))]);
      if (!sceneResponse.ok || !dataResponse.ok) throw new Error(`HTTP ${sceneResponse.ok ? dataResponse.status : sceneResponse.status}`);
      const [sceneText, dataText] = await Promise.all([sceneResponse.text(), dataResponse.text()]);
      setSample(dataText); open(sceneText, 'price-board');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };

  useEffect(() => {
    if (!scene || !host.current) return;
    try {
      const mounted = createWidget(host.current, scene, { onState: setState, reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches });
      widget.current = mounted; setState(mounted.getState());
      if (latestData.current.value !== undefined) mounted.update(latestData.current.value);
      return () => { mounted.destroy(); widget.current = null; };
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [scene]);
  useEffect(() => { if (data.value !== undefined) widget.current?.update(data.value); }, [data]);
  useEffect(() => {
    const parts = host.current?.shadowRoot?.querySelectorAll('[id]') ?? [];
    for (const part of parts) if (part instanceof SVGElement) part.style.outline = '';
    if (!selected || !scene) return;
    const binding = scene.bindings.find((item) => item.id === selected);
    const part = [...parts].find((item) => item.id.replace(/^aw\d+-/u, '') === binding?.elementId);
    if (part instanceof SVGElement) part.style.outline = '2px solid #1f6f66';
  }, [selected, scene, state]);

  const change = (id: string, patch: Partial<Record<string, unknown>>) => setScene((value) => value && { ...value, bindings: value.bindings.map((item) => item.id === id ? { ...item, ...patch } as WidgetBinding : item) });
  const pick = (event: React.MouseEvent) => {
    const target = event.nativeEvent.composedPath().find((item): item is SVGElement => item instanceof SVGElement && Boolean(item.id));
    if (!target || !scene || target instanceof SVGSVGElement) return;
    const elementId = target.id.replace(/^aw\d+-/u, '');
    const existing = scene.bindings.find((item) => item.elementId === elementId);
    if (existing) { setSelected(existing.id); return; }
    const isText = target instanceof SVGTextContentElement;
    const binding: WidgetBinding = { id: `binding-${crypto.randomUUID().slice(0, 8)}`, elementId, key: keys[0] ?? 'value', kind: isText ? 'text' : target instanceof SVGImageElement ? 'image' : 'color' };
    setScene({ ...scene, bindings: [...scene.bindings, binding] }); setSelected(binding.id);
  };
  const savePng = async () => {
    if (!widget.current) return;
    try {
      const url = URL.createObjectURL(new Blob([widget.current.toSvg()], { type: 'image/svg+xml' }));
      try {
        const image = new Image(); image.src = url; await image.decode();
        const scale = 1600 / Math.max(image.naturalWidth, image.naturalHeight, 1);
        const canvas = document.createElement('canvas'); canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('PNG');
        save(blob, `${scene!.name}.png`);
      } finally { URL.revokeObjectURL(url); }
    } catch { setError(tr({ ja: 'PNGを作れませんでした。SVGで保存してください。', en: 'Could not make a PNG. Save it as SVG instead.', 'zh-CN': '无法生成 PNG，请保存为 SVG。' })); }
  };

  const status = (binding: WidgetBinding): BindingStatus => {
    const shown = state?.bindings.find((item) => item.id === binding.id)?.status;
    return shown === 'unresolved-element' ? shown : evaluateBinding(binding, data.value).status;
  };

  return <div className="wst-shell" data-testid="widget-studio">
    <header>
      <span className="brand-mark"><ScanLine size={16} /></span><h1>{scene?.name ?? tr({ ja: 'データで動くSVG', en: 'Data-driven SVG', 'zh-CN': '数据驱动 SVG' })}</h1>
      {scene && <button onClick={() => file.current?.click()}><FolderOpen size={15} />{tr({ ja: '開く', en: 'Open', 'zh-CN': '打开' })}</button>}
      {scene && <button onClick={() => { if (widget.current) save(new Blob([widget.current.toSvg()], { type: 'image/svg+xml' }), `${scene.name}.svg`); }}>SVG</button>}
      {scene && <button onClick={() => void savePng()}>PNG</button>}
      {scene && <button className="wst-primary" disabled={!scene.bindings.length} onClick={() => save(new Blob([JSON.stringify(scene, null, 2)], { type: 'application/json' }), `${scene.name}.widget.json`)}><Download size={15} />{tr({ ja: '部品を保存', en: 'Save widget', 'zh-CN': '保存部件' })}</button>}
    </header>
    <input ref={file} className="visually-hidden" type="file" accept=".svg,.json,image/svg+xml,application/json" data-testid="widget-file" onChange={(event) => { const item = event.target.files?.[0]; event.target.value = ''; if (item) void item.text().then((text) => open(text, item.name)); }} />
    {error && <p className="wst-error" role="alert">{error}</p>}
    {removed.length > 0 && <p className="wst-error" role="status">{tr({ ja: '使えない要素を外しました', en: 'Removed unsupported content', 'zh-CN': '已移除不支持的内容' })}: {removed.join(', ')}</p>}
    {!scene ? <main className="wst-empty">
      <button className="wst-primary" onClick={() => file.current?.click()}><FolderOpen size={16} />{tr({ ja: 'SVGを開く', en: 'Open an SVG', 'zh-CN': '打开 SVG' })}</button>
      <button onClick={() => void openExample()}>{tr({ ja: '価格表の例を見る', en: 'See a price board', 'zh-CN': '查看价格牌示例' })}</button>
    </main> : <main>
      <section className="wst-preview"><div ref={host} onClick={pick} data-testid="widget-preview" /></section>
      <aside>
        <h2>{tr({ ja: '結び付け', en: 'Bindings', 'zh-CN': '绑定' })} <span>{scene.bindings.length}</span></h2>
        {!scene.bindings.length && <p>{tr({ ja: '図の部品を選ぶと追加できます。', en: 'Select a part of the drawing to add one.', 'zh-CN': '选择图中的部件即可添加。' })}</p>}
        <datalist id="wst-keys">{keys.map((key) => <option key={key} value={key} />)}</datalist>
        <ul>{scene.bindings.map((binding) => {
          const current = status(binding);
          const number = (name: 'min' | 'max' | 'transitionMs', label: string) => <label>{label}<input type="number" value={(binding as Record<string, unknown>)[name] as number | undefined ?? ''} onChange={(event) => change(binding.id, { [name]: event.target.value === '' ? undefined : Number(event.target.value) })} /></label>;
          return <li key={binding.id} className={selected === binding.id ? 'is-selected' : ''}>
            <button className="wst-row" aria-expanded={selected === binding.id} onClick={() => setSelected(selected === binding.id ? '' : binding.id)}><b>{binding.elementId}</b><span>{binding.key}</span><i data-status={current}>{tr(statusNames[current])}</i></button>
            {selected === binding.id && <div className="wst-fields">
              <label>{tr({ ja: 'データの項目', en: 'Data key', 'zh-CN': '数据项' })}<input list="wst-keys" value={binding.key} onChange={(event) => { if (event.target.value.trim()) change(binding.id, { key: event.target.value }); }} /></label>
              <label>{tr({ ja: '変えるもの', en: 'Changes', 'zh-CN': '更改内容' })}<select value={binding.kind} onChange={(event) => { const kind = event.target.value as BindingKind; setScene({ ...scene, bindings: scene.bindings.map((item) => item.id === binding.id ? { id: item.id, elementId: item.elementId, key: item.key, ...(item.unit ? { unit: item.unit } : {}), kind, ...(kind === 'motion' ? { property: 'x' } : {}) } as WidgetBinding : item) }); }}>{kinds.map((kind) => <option key={kind} value={kind}>{tr(kindNames[kind])}</option>)}</select></label>
              {(binding.kind === 'number' || binding.kind === 'motion') && <>
                <label>{tr({ ja: '単位', en: 'Unit', 'zh-CN': '单位' })}<input value={binding.unit ?? ''} onChange={(event) => change(binding.id, { unit: event.target.value || undefined })} /></label>
                {number('min', tr({ ja: '最小', en: 'Min', 'zh-CN': '最小' }))}{number('max', tr({ ja: '最大', en: 'Max', 'zh-CN': '最大' }))}
              </>}
              {binding.kind === 'number' && <label>{tr({ ja: '小数の桁', en: 'Decimals', 'zh-CN': '小数位' })}<input type="number" min={0} max={10} value={binding.format?.decimals ?? ''} onChange={(event) => change(binding.id, { format: { ...binding.format, decimals: event.target.value === '' ? undefined : Math.min(10, Math.max(0, Math.round(Number(event.target.value)))) } })} /></label>}
              {binding.kind === 'motion' && <>
                <label>{tr({ ja: '動き方', en: 'Property', 'zh-CN': '属性' })}<select value={binding.property} onChange={(event) => change(binding.id, { property: event.target.value as MotionProperty })}><option value="x">{tr({ ja: '横に移動', en: 'Move across', 'zh-CN': '水平移动' })}</option><option value="y">{tr({ ja: '縦に移動', en: 'Move down', 'zh-CN': '垂直移动' })}</option><option value="scale">{tr({ ja: '拡大縮小', en: 'Scale', 'zh-CN': '缩放' })}</option><option value="opacity">{tr({ ja: '透明度', en: 'Opacity', 'zh-CN': '不透明度' })}</option></select></label>
                {number('transitionMs', tr({ ja: '時間（ミリ秒）', en: 'Duration (ms)', 'zh-CN': '时长（毫秒）' }))}
              </>}
              {binding.kind === 'color' && <label>{tr({ ja: '塗る場所', en: 'Paint', 'zh-CN': '着色位置' })}<select value={binding.paint ?? 'fill'} onChange={(event) => change(binding.id, { paint: event.target.value })}><option value="fill">{tr({ ja: '塗り', en: 'Fill', 'zh-CN': '填充' })}</option><option value="stroke">{tr({ ja: '線', en: 'Stroke', 'zh-CN': '描边' })}</option></select></label>}
              <button onClick={() => { setSelected(''); setScene({ ...scene, bindings: scene.bindings.filter((item) => item.id !== binding.id) }); }}><Trash2 size={14} />{tr({ ja: '外す', en: 'Remove', 'zh-CN': '移除' })}</button>
            </div>}
          </li>;
        })}</ul>
        <label className="wst-data"><h2>{tr({ ja: '試すデータ', en: 'Sample data', 'zh-CN': '示例数据' })}</h2><textarea spellCheck={false} value={sample} onChange={(event) => setSample(event.target.value)} aria-invalid={Boolean(data.error)} data-testid="widget-data" /></label>
        {data.error && <p className="wst-error" role="alert">{data.error}</p>}
      </aside>
    </main>}
  </div>;
}
