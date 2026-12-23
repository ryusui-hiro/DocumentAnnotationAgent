import { packSvg, PickError } from './extract';
import { tr, uiLanguage } from './language';

const marker = 'astra-svg-picker';
const say = (kind: 'picked' | 'problem', value: unknown) => chrome.runtime.sendMessage({ kind, value });

/** Follows open shadow roots, as the pointer does. */
function under(x: number, y: number): Element | null {
  let found = document.elementFromPoint(x, y);
  while (found?.shadowRoot) { const inner = found.shadowRoot.elementFromPoint(x, y); if (!inner || inner === found) break; found = inner; }
  return found;
}
const outermost = (element: Element | null): SVGSVGElement | null => { let svg = element?.closest('svg') ?? null; for (let next = svg; next; next = next.parentElement?.closest('svg') ?? null) svg = next; return svg; };
/** Says plainly what was clicked when it is not an SVG in this page. */
function refusal(element: Element | null) {
  const file = tr({ ja: '画像を保存して素材工房で開いてください。', en: 'Save it as a file and open that in the asset studio.', 'zh-CN': '请保存为文件，然后在素材工坊中打开。' });
  const name = element?.localName;
  if (name === 'iframe' || name === 'frame') return tr({ ja: '別のページが埋め込まれた枠です。中は読み取れません。', en: 'This is another page in a frame. Its content cannot be read.', 'zh-CN': '这是嵌入的其他页面，无法读取其中内容。' });
  if (name === 'canvas') return `${tr({ ja: 'Canvasの絵で、SVGではありません。', en: 'This is a canvas picture, not an SVG.', 'zh-CN': '这是 Canvas 图像，不是 SVG。' })} ${file}`;
  if (name === 'img' || name === 'picture' || name === 'object' || name === 'embed') return `${tr({ ja: '画像ファイルで、ページ内のSVGではありません。', en: 'This is an image file, not an SVG in the page.', 'zh-CN': '这是图像文件，不是页面内的 SVG。' })} ${file}`;
  return tr({ ja: 'ここにSVGはありません。', en: 'There is no SVG here.', 'zh-CN': '这里没有 SVG。' });
}

function start() {
  const host = document.createElement('div'); host.id = marker; host.lang = uiLanguage;
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; cursor: crosshair;';
  const shadow = host.attachShadow({ mode: 'closed' });
  // A constructed sheet also works on pages whose policy blocks style elements.
  const style = new CSSStyleSheet();
  style.replaceSync(`.frame[hidden] { display: none; }
.frame { position: fixed; border: 2px solid #1f6f66; background: rgb(31 111 102 / 12%); pointer-events: none; }
.bar { position: fixed; bottom: 16px; left: 50%; display: flex; max-width: calc(100vw - 24px); box-sizing: border-box; align-items: center; gap: 12px; padding: 8px 8px 8px 16px; transform: translateX(-50%); border: 1px solid #d6d5cf; border-radius: 9px; background: #fff; color: #3a3a36; cursor: default; font: 13px/1.5 system-ui, sans-serif; box-shadow: 0 4px 16px rgb(0 0 0 / 18%); }
button { flex: none; min-height: 34px; padding: 6px 12px; border: 1px solid #d6d5cf; border-radius: 7px; background: #fff; color: inherit; cursor: pointer; font: inherit; } button:focus-visible { outline: 2px solid #1f6f66; outline-offset: 2px; }`);
  shadow.adoptedStyleSheets = [style];
  const frame = document.createElement('div'); frame.className = 'frame'; frame.hidden = true;
  const bar = document.createElement('div'); bar.className = 'bar'; const text = document.createElement('span'); text.setAttribute('role', 'status');
  const cancel = document.createElement('button'); cancel.textContent = tr({ ja: 'やめる', en: 'Cancel', 'zh-CN': '取消' });
  bar.append(text, cancel); shadow.append(frame, bar); document.documentElement.append(host);

  let current: SVGSVGElement | null = null; let busy = false;
  const visible = () => [...document.querySelectorAll('svg')].filter((svg) => !svg.parentElement?.closest('svg') && svg.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && svg.getBoundingClientRect().width > 0);
  const show = (svg: SVGSVGElement | null) => {
    current = svg; frame.hidden = !svg; if (!svg) return;
    const rect = svg.getBoundingClientRect(); Object.assign(frame.style, { left: `${rect.x - 2}px`, top: `${rect.y - 2}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  };
  const at = (event: PointerEvent | MouseEvent) => { host.style.pointerEvents = 'none'; const found = under(event.clientX, event.clientY); host.style.pointerEvents = 'auto'; return found; };
  const stop = () => { host.remove(); window.removeEventListener('keydown', keys, true); };
  const pick = async (svg: SVGSVGElement) => {
    if (busy) return; busy = true; text.textContent = tr({ ja: '取り込んでいます…', en: 'Collecting…', 'zh-CN': '正在收集…' });
    try { const value = await packSvg(svg); if (!host.isConnected) return; await say('picked', value); stop(); }
    catch (cause) {
      text.textContent = cause instanceof PickError && cause.reason === 'not-shown' ? tr({ ja: 'このSVGは表示されていません。', en: 'This SVG is not shown.', 'zh-CN': '此 SVG 未显示。' })
        : cause instanceof PickError || (cause instanceof Error && /too large|more than/u.test(cause.message)) ? tr({ ja: 'このSVGは大きすぎます。', en: 'This SVG is too large.', 'zh-CN': '此 SVG 过大。' }) : tr({ ja: 'このSVGは読み取れませんでした。', en: 'This SVG could not be read.', 'zh-CN': '无法读取此 SVG。' });
      busy = false;
    }
  };
  function keys(event: KeyboardEvent) {
    if (!['Escape', 'ArrowRight', 'ArrowLeft', 'Enter'].includes(event.key) || (event.key === 'Enter' && !current)) return;
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === 'Escape') stop();
    else if (event.key === 'Enter') void pick(current!);
    else { const all = visible(); const next = all[(all.indexOf(current!) + (event.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length]; if (next) { next.scrollIntoView({ block: 'nearest' }); show(next); } }
  }
  host.addEventListener('pointermove', (event) => { if (!busy && !event.composedPath().includes(bar)) show(outermost(at(event))); });
  host.addEventListener('click', (event) => {
    event.stopPropagation(); event.preventDefault(); if (busy) return;
    const element = at(event); const svg = outermost(element); show(svg);
    if (svg) void pick(svg); else text.textContent = refusal(element);
  });
  bar.addEventListener('click', (event) => event.stopPropagation()); cancel.addEventListener('click', stop);
  window.addEventListener('keydown', keys, true);
  text.textContent = tr({ ja: '取り込むSVGを選択', en: 'Choose an SVG', 'zh-CN': '选择要导入的 SVG' });
}

if (document.contentType === 'application/pdf' || document.querySelector('body > embed[type="application/pdf"]')) void say('problem', 'pdf');
else if (!document.getElementById(marker)) start();
