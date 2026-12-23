import { AssetError, assetLimits, describeAsset, readSvg, svgBox, type Box, type Dom } from './svgAsset';

/** Where a file came from. The file itself is never changed and is not stored in the project. */
export type AssetSource = { id: string; name: string; sha256: string; bytes: number; converter: string; url?: string; capturedAt?: string; missing?: string[] };
export type AssetLayer = Box & {
  id: string; name: string; svg: string; visible: boolean;
  /** `source` was copied from a file, `person` was typed here, `ai` was made by a model. */
  origin: 'source' | 'person' | 'ai'; sourceId?: string; page?: number; aiEdited?: true;
};
export type AiRun = { provider: string; model: string; at: string; accepted: number };
export type OutputSettings = { format: 'svg' | 'png' | 'pdf'; widths: number[] };
export interface AssetProject {
  kind: 'astra-asset-project'; version: 1; name: string; width: number; height: number; background: string;
  sources: AssetSource[]; layers: AssetLayer[]; aiRuns: AiRun[]; output: OutputSettings;
}

export const emptyProject = (): AssetProject => ({ kind: 'astra-asset-project', version: 1, name: 'design', width: 1200, height: 675, background: '#ffffff', sources: [], layers: [], aiRuns: [], output: { format: 'svg', widths: [1200] } });
export const maxOutputWidth = 8000;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const invalid = (message: string): never => { throw new AssetError(message); };
const text = (value: unknown, limit: number, what: string) => typeof value === 'string' && value.length <= limit ? value : invalid(`The project has an invalid ${what}.`);
const number = (value: unknown, min: number, max: number, what: string) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : invalid(`The project has an invalid ${what}.`);
const list = (value: unknown, limit: number, what: string) => Array.isArray(value) && value.length <= limit ? value as unknown[] : invalid(`The project has too many or invalid ${what}.`);
const one = <T extends string>(value: unknown, options: readonly T[], what: string) => options.find((option) => option === value) ?? invalid(`The project has an invalid ${what}.`);
const record = (value: unknown, what: string) => isObject(value) ? value : invalid(`The project has an invalid ${what}.`);

export function parseSource(input: unknown): AssetSource {
  const value = record(input, 'source');
  return {
    id: text(value.id, 100, 'source id'), name: text(value.name, 500, 'source name'), sha256: text(value.sha256, 64, 'source hash'), bytes: number(value.bytes, 0, 1e10, 'source size'), converter: text(value.converter, 200, 'converter'),
    ...(value.url === undefined ? {} : { url: text(value.url, 4000, 'page address') }), ...(value.capturedAt === undefined ? {} : { capturedAt: text(value.capturedAt, 40, 'time') }),
    ...(value.missing === undefined ? {} : { missing: list(value.missing, 200, 'missing assets').map((item) => text(item, 500, 'missing asset')) }),
  };
}

/** Reads a saved project. Every layer goes through the SVG sanitizer again, and unknown shapes are refused. */
export function parseProject(json: string, dom: Dom): AssetProject {
  if (json.length > assetLimits.projectCharacters) return invalid('The project file is too large.');
  let input: unknown; try { input = JSON.parse(json); } catch { return invalid('This is not an asset project.'); }
  if (!isObject(input) || input.kind !== 'astra-asset-project') return invalid('This is not an asset project.');
  if (input.version !== 1) return invalid(`Project version ${String(input.version)} is not supported.`);
  const sources = list(input.sources, 500, 'sources').map(parseSource);
  const layers = list(input.layers, assetLimits.layers, 'layers').map((item): AssetLayer => {
    const value = record(item, 'layer');
    const { root } = readSvg(text(value.svg, assetLimits.svgCharacters, 'layer drawing'), dom);
    if (root.getElementsByTagName('style').length) return invalid('A layer may not carry a style sheet.');
    return {
      id: text(value.id, 100, 'layer id'), name: text(value.name, 200, 'layer name'), svg: dom.serializer.serializeToString(root), visible: value.visible !== false,
      x: number(value.x, -1e6, 1e6, 'position'), y: number(value.y, -1e6, 1e6, 'position'), width: number(value.width, 0.01, 1e6, 'size'), height: number(value.height, 0.01, 1e6, 'size'),
      origin: one(value.origin, ['source', 'person', 'ai'], 'origin'), ...(value.sourceId === undefined ? {} : { sourceId: text(value.sourceId, 100, 'source id') }), ...(value.page === undefined ? {} : { page: number(value.page, 1, 1e5, 'page') }), ...(value.aiEdited === true ? { aiEdited: true as const } : {}),
    };
  });
  if (new Set(layers.map((layer) => layer.id)).size !== layers.length) return invalid('Layer ids must be unique.');
  const background = text(input.background, 7, 'background'); if (background && !/^#[\da-f]{6}$/iu.test(background)) return invalid('The project has an invalid background.');
  const output = record(input.output, 'output');
  return {
    kind: 'astra-asset-project', version: 1, name: text(input.name, 200, 'name'), background, sources, layers,
    width: number(input.width, 1, maxOutputWidth, 'canvas size'), height: number(input.height, 1, maxOutputWidth, 'canvas size'),
    aiRuns: list(input.aiRuns, 1000, 'AI runs').map((item) => { const run = record(item, 'AI run'); return { provider: text(run.provider, 100, 'provider'), model: text(run.model, 200, 'model'), at: text(run.at, 40, 'time'), accepted: number(run.accepted, 0, 1000, 'count') }; }),
    output: { format: one(output.format, ['svg', 'png', 'pdf'], 'format'), widths: list(output.widths, 10, 'sizes').map((width) => number(width, 1, maxOutputWidth, 'output size')) },
  };
}

/** Undo steps hold whole projects; layers share their strings, so a step costs little. */
export type History = { past: AssetProject[]; present: AssetProject; future: AssetProject[] };
export const startHistory = (present: AssetProject): History => ({ past: [], present, future: [] });
/** `merge` folds the change into the last step. */
export const commit = (history: History, present: AssetProject, merge = false): History => present === history.present ? history : merge && history.past.length ? { past: history.past, present, future: [] } : { past: [...history.past, history.present].slice(-100), present, future: [] };
export const undo = (history: History): History => history.past.length ? { past: history.past.slice(0, -1), present: history.past.at(-1)!, future: [history.present, ...history.future] } : history;
export const redo = (history: History): History => history.future.length ? { past: [...history.past, history.present], present: history.future[0]!, future: history.future.slice(1) } : history;

export const patchLayer = (project: AssetProject, id: string, patch: Partial<AssetLayer>): AssetProject => ({ ...project, layers: project.layers.map((layer) => layer.id === id ? { ...layer, ...patch } : layer) });
/** Later layers are drawn on top. */
export function reorder(project: AssetProject, id: string, to: number): AssetProject {
  const from = project.layers.findIndex((layer) => layer.id === id); const target = Math.max(0, Math.min(project.layers.length - 1, to));
  if (from < 0 || from === target) return project;
  const layers = [...project.layers]; layers.splice(target, 0, ...layers.splice(from, 1));
  return { ...project, layers };
}
/** Where a part goes when it keeps the place and proportions it had on its page. */
export function placeLike(project: AssetProject, box: Box, page: Box): Box {
  const scale = Math.min(project.width / page.width, project.height / page.height);
  const left = (project.width - page.width * scale) / 2; const top = (project.height - page.height * scale) / 2;
  return { x: Math.round(left + (box.x - page.x) * scale), y: Math.round(top + (box.y - page.y) * scale), width: box.width * scale, height: box.height * scale };
}
/** Puts an asset in the middle of the canvas, shrunk only when it would not fit. */
export function addLayer(project: AssetProject, layer: Omit<AssetLayer, 'x' | 'y' | 'width' | 'height'>, dom: Dom, at?: Box): AssetProject {
  if (project.layers.length >= assetLimits.layers) throw new AssetError(`A project holds up to ${assetLimits.layers} layers.`);
  const { width, height } = svgBox(readSvg(layer.svg, dom).root);
  const scale = Math.min(1, project.width * 0.9 / width, project.height * 0.9 / height);
  const box = at ?? { x: Math.round((project.width - width * scale) / 2), y: Math.round((project.height - height * scale) / 2), width: width * scale, height: height * scale };
  return { ...project, layers: [...project.layers, { ...layer, ...box }] };
}

const escape = (value: string) => value.replace(/[&<>"]/gu, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character]!);
export function textAsset(value: string, size: number): string {
  const units = [...value].reduce((sum, character) => sum + (character.codePointAt(0)! > 0x2e7f ? 1 : 0.58), 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.max(size, Math.ceil(units * size))} ${Math.ceil(size * 1.4)}" overflow="visible"><text x="0" y="${size}" style="font-size: ${size}px; font-family: sans-serif; fill: #1f1f1d">${escape(value)}</text></svg>`;
}

/** One SVG of the whole canvas. Ids are made unique per layer, so gradients of two assets never mix. */
export function composeSvg(project: AssetProject, dom: Dom, options: { width?: number; mark?: boolean } = {}): string {
  const width = options.width ?? project.width;
  const layers = project.layers.filter((layer) => layer.visible).map((layer, index) => {
    const { root } = readSvg(layer.svg, dom, `l${index + 1}-`); const box = svgBox(root);
    for (const [name, value] of Object.entries({ x: layer.x, y: layer.y, width: layer.width, height: layer.height, viewBox: `${box.x} ${box.y} ${box.width} ${box.height}`, preserveAspectRatio: 'none', ...(options.mark ? { 'data-layer': layer.id } : {}) })) root.setAttribute(name, String(value));
    return dom.serializer.serializeToString(root);
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${Math.round(width * project.height / project.width * 100) / 100}" viewBox="0 0 ${project.width} ${project.height}">${project.background ? `<rect width="100%" height="100%" fill="${escape(project.background)}"/>` : ''}${layers.join('')}</svg>`;
}

export type OutputReport = { texts: number; cut: string[]; outside: string[]; hidden: string[] };
/** What a person should know before exporting: text that exists as text, and layers the frame cuts or leaves out. `drawn` gives the area a layer really covers when it was measured. */
export function outputReport(project: AssetProject, dom: Dom, drawn: ReadonlyMap<string, Box> = new Map()): OutputReport {
  const report: OutputReport = { texts: 0, cut: [], outside: [], hidden: [] };
  for (const layer of project.layers) {
    if (!layer.visible) { report.hidden.push(layer.name); continue; }
    const { x, y, width, height } = drawn.get(layer.id) ?? layer;
    const beyond = x < -0.5 || y < -0.5 || x + width > project.width + 0.5 || y + height > project.height + 0.5;
    const outside = x >= project.width || y >= project.height || x + width <= 0 || y + height <= 0;
    if (outside) report.outside.push(layer.name); else if (beyond) report.cut.push(layer.name);
    if (!outside) report.texts += describeAsset(layer.svg, dom).texts.length;
  }
  return report;
}
