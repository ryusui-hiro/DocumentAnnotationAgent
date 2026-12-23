import { browserDom, describeAsset } from '../src/assets/svgAsset';
import { parsePackage, receivedMessage, receiverMessage, studioAddress, type MissingAsset, type SvgPackage } from '../src/assets/svgPackage';
import { saveBlob } from '../src/svgRaster';
import { tr, uiLanguage } from './language';

const root = document.getElementById('root')!; const addressKey = 'studio-address';
document.documentElement.lang = uiLanguage;
const make = <K extends keyof HTMLElementTagNameMap>(name: K, text = '', className = '') => { const element = document.createElement(name); element.textContent = text; element.className = className; return element; };
const kinds: Record<MissingAsset['kind'], string> = {
  image: tr({ ja: '画像', en: 'Image', 'zh-CN': '图像' }), font: tr({ ja: 'フォント', en: 'Font', 'zh-CN': '字体' }), reference: tr({ ja: '参照先', en: 'Reference', 'zh-CN': '引用' }), html: tr({ ja: 'HTMLの文字', en: 'HTML text', 'zh-CN': 'HTML 文字' }), style: tr({ ja: 'スタイル', en: 'Style', 'zh-CN': '样式' }),
};
const reasons: Record<MissingAsset['reason'], string> = {
  blocked: tr({ ja: 'サイトの制限で取得不可', en: 'blocked by the site', 'zh-CN': '被网站限制' }), 'too-large': tr({ ja: '大きすぎる', en: 'too large', 'zh-CN': '过大' }), unsupported: tr({ ja: '未対応', en: 'not supported', 'zh-CN': '不支持' }),
  'not-copied': tr({ ja: 'コピーしていません', en: 'not copied', 'zh-CN': '未复制' }), 'not-found': tr({ ja: '見つかりません', en: 'not found', 'zh-CN': '未找到' }),
};

function problem(kind: string) {
  const reason = kind === 'pdf' ? tr({ ja: 'PDFビューアの中は読み取れません', en: 'The PDF viewer cannot be read', 'zh-CN': '无法读取 PDF 查看器中的内容' }) : kind === 'page' ? tr({ ja: 'このページでは使えません', en: 'This page cannot be used', 'zh-CN': '无法在此页面使用' }) : tr({ ja: '取り込んだ図がありません', en: 'There is no drawing here', 'zh-CN': '没有已收集的图形' });
  root.append(make('h1', reason), make('p', kind === 'pdf' || kind === 'page' ? tr({ ja: 'ファイルを保存して、素材工房で直接開いてください。', en: 'Save the file and open it in the asset studio.', 'zh-CN': '请保存文件，然后直接在素材工坊中打开。' }) : tr({ ja: 'ページに戻って、もう一度選んでください。', en: 'Go back to the page and choose it again.', 'zh-CN': '请返回页面重新选择。' })));
}

function show(value: SvgPackage) {
  const picture = make('img'); picture.alt = value.name; picture.src = URL.createObjectURL(new Blob([value.svg], { type: 'image/svg+xml' }));
  const facts = make('dl'); const { texts } = describeAsset(value.svg, browserDom());
  for (const [name, fact] of [
    [tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页面' }), value.source.url], [tr({ ja: '取得', en: 'Taken', 'zh-CN': '获取时间' }), new Date(value.source.capturedAt).toLocaleString(uiLanguage)],
    [tr({ ja: 'サイズ', en: 'Size', 'zh-CN': '尺寸' }), `${Math.round(value.source.width)} × ${Math.round(value.source.height)}`],
    [tr({ ja: '元の構造', en: 'Original structure', 'zh-CN': '原始结构' }), value.structure === 'complete' ? tr({ ja: 'すべて取得', en: 'Complete', 'zh-CN': '完整' }) : tr({ ja: '一部のみ', en: 'Partial', 'zh-CN': '部分' })],
    [tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' }), texts.length ? tr({ ja: '編集できる（{count}か所）', en: 'Editable ({count})', 'zh-CN': '可编辑（{count} 处）' }, { count: texts.length }) : tr({ ja: '編集できる文字なし', en: 'No editable text', 'zh-CN': '没有可编辑文字' })],
  ]) facts.append(make('dt', name), make('dd', fact));
  root.append(make('h1', value.name), picture, facts);
  if (value.missing.length || value.removed.length) {
    const note = make('div', '', 'note'); const list = make('ul'); note.append(make('h2', tr({ ja: '足りないもの', en: 'Missing', 'zh-CN': '缺少的内容' })), list);
    for (const item of value.missing) list.append(make('li', `${kinds[item.kind]}: ${item.name} — ${item.kind === 'font' ? tr({ ja: '別のフォントで表示', en: 'another font is shown', 'zh-CN': '以其他字体显示' }) : reasons[item.reason]}`));
    if (value.removed.length) list.append(make('li', `${tr({ ja: '外した要素', en: 'Removed', 'zh-CN': '已移除' })}: ${value.removed.join(', ')}`));
    root.append(note);
  }
  const label = make('label', tr({ ja: '素材工房のアドレス', en: 'Asset studio address', 'zh-CN': '素材工坊地址' })); const address = make('input'); address.type = 'url'; address.placeholder = 'http://127.0.0.1:5173/'; address.value = localStorage.getItem(addressKey) ?? ''; label.append(address);
  const send = make('button', tr({ ja: '素材工房に送る', en: 'Send to asset studio', 'zh-CN': '发送到素材工坊' }), 'primary'); const file = make('button', tr({ ja: 'SVGを保存', en: 'Save SVG', 'zh-CN': '保存 SVG' }));
  const actions = make('div', '', 'actions'); actions.append(send, file); const status = make('p'); status.setAttribute('role', 'status'); root.append(label, actions, status);
  const tell = (text: string, ok = false) => { status.textContent = text; status.className = `note${ok ? ' ok' : ''}`; };
  const check = () => { send.disabled = !studioAddress(address.value); }; address.addEventListener('input', check); check();
  file.addEventListener('click', () => saveBlob(new Blob([value.svg], { type: 'image/svg+xml' }), `${value.name.replace(/[\\/:*?"<>|]/gu, '-')}.svg`));
  send.addEventListener('click', () => {
    const target = studioAddress(address.value); if (!target) return;
    localStorage.setItem(addressKey, address.value.trim());
    const studio = window.open(target.href); send.disabled = true; tell(tr({ ja: '{origin} を待っています…', en: 'Waiting for {origin}…', 'zh-CN': '正在等待 {origin}…' }, { origin: target.origin }));
    const finish = (text: string, ok = false) => { window.removeEventListener('message', listen); clearTimeout(timer); check(); tell(text, ok); };
    // The drawing goes only to the window opened here, and only while it shows the address that was typed.
    function listen(event: MessageEvent) {
      if (event.source !== studio || event.origin !== target!.origin) return;
      if (event.data?.kind === receiverMessage && event.data.version === 1) studio!.postMessage(value, target!.origin);
      if (event.data?.kind === receivedMessage) finish(event.data.ok === true ? tr({ ja: '送りました', en: 'Sent', 'zh-CN': '已发送' }) : tr({ ja: '素材工房が受け取りませんでした', en: 'The asset studio refused it', 'zh-CN': '素材工坊未接收' }), event.data.ok === true);
    }
    window.addEventListener('message', listen);
    const timer = setTimeout(() => finish(tr({ ja: '応答がありません。アドレスを確認してください。', en: 'No answer. Check the address.', 'zh-CN': '没有响应，请检查地址。' })), 20_000);
  });
}

const query = new URLSearchParams(location.search);
if (query.has('problem')) problem(query.get('problem')!);
else void chrome.runtime.sendMessage({ kind: 'take', id: query.get('id') }).then((value) => { try { show(parsePackage(value, browserDom())); } catch { root.replaceChildren(); problem('none'); } });
