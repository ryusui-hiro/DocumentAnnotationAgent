import { tr } from '../i18n';
import { prepareSvg } from '../widgets/svgDocument';
import { describePc, queryTrace, selectedMotion, strokes, summarize, symbolState, thin, type Link, type Listing, type SymbolState, type Trace, type TraceView } from './trace';

type Words = { ja: string; en: string; 'zh-CN': string };
export const linkNames: Record<Link, Words> = { observed: { ja: '観測', en: 'Observed', 'zh-CN': '观测' }, inferred: { ja: '推定', en: 'Inferred', 'zh-CN': '推断' }, unresolved: { ja: '時刻なし', en: 'No time', 'zh-CN': '无时间' } };
export const symbolNames: Record<SymbolState, Words> = { none: { ja: '逆アセンブルなし', en: 'No disassembly', 'zh-CN': '无反汇编' }, mismatch: { ja: 'build ID不一致', en: 'Build ID mismatch', 'zh-CN': 'build ID 不匹配' }, stripped: { ja: 'シンボルなし', en: 'No symbols', 'zh-CN': '无符号' }, ok: { ja: 'build ID一致', en: 'Build ID match', 'zh-CN': 'build ID 匹配' } };
export const partialNames: Record<Exclude<Trace['partial'], ''>, Words> = { cancelled: { ja: '読込を中止', en: 'Loading stopped', 'zh-CN': '已停止加载' }, limit: { ja: '読込の上限', en: 'Load limit', 'zh-CN': '加载上限' }, cut: { ja: 'ログが途中まで', en: 'Log is cut off', 'zh-CN': '日志不完整' } };
export const outcomeNames: Record<Trace['outcome'], Words> = { completed: { ja: '完了', en: 'Completed', 'zh-CN': '完成' }, stopped: { ja: '途中で停止', en: 'Stopped early', 'zh-CN': '中途停止' }, unknown: { ja: '結果不明', en: 'Result unknown', 'zh-CN': '结果未知' } };
export const madeUpName: Words = { ja: '架空の命令列', en: 'Made-up disassembly', 'zh-CN': '虚构的反汇编' };
export const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
export const streamName = (stream: string) => stream === 'motion' ? tr({ ja: '位置', en: 'Position', 'zh-CN': '位置' }) : stream === 'instructions' ? tr({ ja: '命令', en: 'Instructions', 'zh-CN': '指令' }) : stream === 'pictures' ? tr({ ja: '画像', en: 'Pictures', 'zh-CN': '图像' }) : stream;

const escape = (value: string | number) => String(value).replace(/[&<>"']/gu, (sign) => `&#${sign.charCodeAt(0)};`);
const table = (rows: Array<Array<string | number>>, head?: string[]) => `<table>${head ? `<tr>${head.map((cell) => `<th>${escape(cell)}</th>`).join('')}</tr>` : ''}${rows.map((row) => `<tr>${row.map((cell, at) => at || head ? `<td>${escape(cell)}</td>` : `<th>${escape(cell)}</th>`).join('')}</tr>`).join('')}</table>`;

/** The cleaned drawing with the measured line on it, the selected stretch in front. */
function drawing(trace: Trace, view: TraceView, parser: Pick<DOMParser, 'parseFromString'>, serializer: Pick<XMLSerializer, 'serializeToString'>, prefix: string) {
  const { root } = prepareSvg(trace.header.svg, parser, prefix); const document = root.ownerDocument;
  const add = (name: string, attributes: Record<string, string>) => { const part = document.createElementNS('http://www.w3.org/2000/svg', name); for (const [key, value] of Object.entries(attributes)) part.setAttribute(key, value); root.appendChild(part); };
  const line = (samples: Trace['motion'], color: string, width: string) => { for (const stroke of strokes(samples)) add('polyline', { points: stroke.map(({ x, y }) => `${(x / trace.header.mmPerUnit).toFixed(2)},${(y / trace.header.mmPerUnit).toFixed(2)}`).join(' '), fill: 'none', stroke: color, 'stroke-width': width }); };
  line(trace.motion, '#8fb5af', '1'); line(selectedMotion(trace, view), '#b4532a', '2.5');
  const last = trace.motion.at(-1); if (last && trace.outcome !== 'completed') add('circle', { cx: String(last.x / trace.header.mmPerUnit), cy: String(last.y / trace.header.mmPerUnit), r: '4', fill: '#fff', stroke: '#a33a2c', 'stroke-width': '2' });
  return serializer.serializeToString(root);
}

/** A page without scripts or links: the drawing, the numbers, what they were made from and which sources can't be shown. */
export function buildReport(entries: Array<{ trace: Trace; view: TraceView; listing: Listing | undefined }>, parser: Pick<DOMParser, 'parseFromString'>, serializer: Pick<XMLSerializer, 'serializeToString'>): string {
  const sections = entries.map(({ trace, view, listing }, at) => {
    const { header } = trace; const numbers = summarize(trace, view); const state = symbolState(trace, listing); const samples = selectedMotion(trace, view); const shown = thin(samples, 100);
    const answer = queryTrace(trace, { run: trace.key, from: view.from, to: view.to, operationId: view.operationId, elementId: view.elementId, pcFrom: '', pcTo: '', offset: 0, limit: 60 });
    const chosen = view.instruction === null ? [] : queryTrace(trace, { run: trace.key, from: null, to: null, operationId: '', elementId: '', pcFrom: '', pcTo: '', offset: view.instruction, limit: 1 }).rows;
    const lines = [...chosen, ...answer.rows.filter((row) => row.index !== view.instruction)].map((row) => ({ row, about: describePc(trace, listing, row.pc) }));
    const missing = [...new Set(lines.flatMap(({ about }) => about?.source && about.code === null ? [about.source] : []))];
    const pictures = trace.pictures.filter((item) => { const clock = header.clocks.find((entry) => entry.id === item.clock); return clock?.offsetMs != null && (view.from === null || item.t - clock.offsetMs >= view.from) && (view.to === null || item.t - clock.offsetMs <= view.to); }).slice(0, 6);
    return `<section><h2>${escape(header.name)}</h2><p>${[tr(outcomeNames[trace.outcome]), ...(trace.partial ? [`${tr(partialNames[trace.partial])} ${trace.read} / ${header.records}`] : []), ...(listing?.madeUp && header.madeUp ? [tr(madeUpName)] : [])].map(escape).join(' · ')}</p>
${drawing(trace, view, parser, serializer, `r${at}-`)}
<h3>${escape(tr({ ja: '選択区間', en: 'Selected stretch', 'zh-CN': '所选区间' }))}</h3>${table([
      [tr({ ja: '図形', en: 'Shape', 'zh-CN': '图形' }), view.elementId || '—'], [tr({ ja: '作業', en: 'Operation', 'zh-CN': '作业' }), view.operationId || '—'],
      [tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' }), view.from === null || view.to === null ? tr({ ja: '全体', en: 'Whole run', 'zh-CN': '全部' }) : `${seconds(view.from)} – ${seconds(view.to)}`],
      [tr({ ja: '移動距離', en: 'Distance', 'zh-CN': '移动距离' }), `${numbers.distance.toFixed(1)} mm`], [tr({ ja: '計画との最大差', en: 'Largest offset from plan', 'zh-CN': '与计划的最大偏差' }), numbers.deviation === null ? '—' : `${numbers.deviation.toFixed(2)} mm`],
      [tr({ ja: '欠落した位置', en: 'Lost positions', 'zh-CN': '缺失的位置' }), numbers.lost], [tr({ ja: '値のない読み', en: 'Empty readings', 'zh-CN': '无值读数' }), numbers.noReading]])}
<h3>${escape(tr({ ja: '元の情報', en: 'Origin', 'zh-CN': '来源' }))}</h3>${table([
      ['Run', header.runId], [tr({ ja: 'ログのSHA-256', en: 'Log SHA-256', 'zh-CN': '日志 SHA-256' }), trace.digest || '—'], [tr({ ja: '図', en: 'Drawing', 'zh-CN': '图纸' }), header.versions.scene], [tr({ ja: '校正', en: 'Calibration', 'zh-CN': '校准' }), `${header.versions.calibration} (${header.mmPerUnit} mm)`],
      ['Firmware', header.versions.firmware], ['Build ID', header.buildId], [tr({ ja: '逆アセンブル', en: 'Disassembly', 'zh-CN': '反汇编' }), listing ? `${listing.name} · ${tr(symbolNames[state])} · ${listing.buildId}` : tr(symbolNames.none)],
      ...header.clocks.map((clock) => [`${tr({ ja: '時計', en: 'Clock', 'zh-CN': '时钟' })} ${clock.id}`, clock.offsetMs === null ? tr({ ja: '対応なし', en: 'Not matched', 'zh-CN': '未对应' }) : `${clock.offsetMs} ± ${clock.errorMs} ms`]),
      ...trace.gaps.map((gap) => [`${tr({ ja: '欠落', en: 'Gap', 'zh-CN': '缺失' })} ${streamName(gap.stream)}`, `${gap.count} (${gap.from === null ? '—' : seconds(gap.from)} – ${gap.to === null ? '—' : seconds(gap.to)})`]),
      ...trace.slips.map((slip) => [tr({ ja: '時刻のずれ', en: 'Clock slip', 'zh-CN': '时钟偏移' }), `${slip.byMs} ms (${seconds(slip.from)} – ${seconds(slip.to)})`])])}
${pictures.length ? `<h3>${escape(tr({ ja: '観測画像', en: 'Pictures', 'zh-CN': '观测图像' }))}</h3><div class="p">${pictures.map((item) => { const clock = header.clocks.find((entry) => entry.id === item.clock)!; return `<figure><img alt="" src="${escape(item.image)}"><figcaption>${escape(`${seconds(item.t - clock.offsetMs!)} ± ${clock.errorMs} ms`)}</figcaption></figure>`; }).join('')}</div>` : ''}
<h3>${escape(tr({ ja: '命令', en: 'Instructions', 'zh-CN': '指令' }))} ${lines.length} / ${Math.max(answer.total, lines.length)}</h3>${table(lines.map(({ row, about }) => [`#${row.n}`, row.from === null ? '—' : seconds(row.from), tr(linkNames[row.link]), row.pc, about?.fn || '—', about?.text || '—', about?.source || '—', about?.source ? about.code ?? tr({ ja: '参照できません', en: 'Not available', 'zh-CN': '无法引用' }) : '—']), ['#', tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' }), tr({ ja: '対応', en: 'Match', 'zh-CN': '对应' }), 'PC', tr({ ja: '関数', en: 'Function', 'zh-CN': '函数' }), tr({ ja: '命令', en: 'Instruction', 'zh-CN': '指令' }), tr({ ja: 'ソース', en: 'Source', 'zh-CN': '源码' }), ''])}
${missing.length ? `<h3>${escape(tr({ ja: '参照できないソース', en: 'Sources not available', 'zh-CN': '无法引用的源码' }))}</h3><ul>${missing.map((name) => `<li>${escape(name)}</li>`).join('')}</ul>` : ''}
<h3>${escape(tr({ ja: '測定値', en: 'Measurements', 'zh-CN': '测量值' }))} ${shown.length} / ${samples.length}</h3>${table(shown.map((sample) => [seconds(sample.t), sample.x.toFixed(3), sample.y.toFixed(3), sample.op]), [tr({ ja: '時刻', en: 'Time', 'zh-CN': '时间' }), 'x mm', 'y mm', tr({ ja: '作業', en: 'Operation', 'zh-CN': '作业' })])}</section>`;
  });
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(entries.map(({ trace }) => trace.header.name).join(' / '))}</title><style>body{max-width:960px;margin:24px auto;padding:0 16px;color:#3a3a36;font:13px/1.5 system-ui,sans-serif}h2{font-size:18px}h3{margin:20px 0 6px;font-size:13px}table{width:100%;border-collapse:collapse}th,td{padding:4px 8px;border-top:1px solid #e6e5e0;text-align:left;overflow-wrap:anywhere}th{color:#63635d;font-weight:400}section>svg{width:100%;height:auto;max-height:480px;border:1px solid #e6e5e0}.p{display:flex;flex-wrap:wrap;gap:8px}figure{margin:0}img{width:120px;image-rendering:pixelated}section+section{margin-top:40px}</style></head><body>${sections.join('')}</body></html>`;
}
