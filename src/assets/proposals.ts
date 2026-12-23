import type { HumanLabelRule } from '../documentLabelRules';
import type { PaperBlock } from '../paperOcrTypes';
import { describeAsset, isHex, recolour, replaceText, type Box, type Dom } from './svgAsset';
import { addLayer, patchLayer, reorder, textAsset, type AssetLayer, type AssetProject } from './project';

/** One change a model suggests. `before` is what it was based on, so a later human edit is never overwritten. */
export type Proposal = { id: string } & (
  | { action: 'text'; layerId: string; index: number; before: string; value: string }
  | { action: 'recolour'; layerId: string; before: string; value: string }
  | { action: 'move'; layerId: string; before: Box; value: Box }
  | { action: 'hide'; layerId: string }
  | { action: 'front'; layerId: string }
  | { action: 'add-text'; value: string; box: Box }
);
export type ProposalInput = { imageDataUrl: string; instruction: string; labelRules: HumanLabelRule[]; signal: AbortSignal };
export type ProposalAnswer = { blocks: PaperBlock[]; provider: string; model: string };
/** The one thing a model connection has to do. Tests pass a fixed answer; the app passes the configured provider. */
export type ProposalAdapter = (input: ProposalInput) => Promise<ProposalAnswer>;

export const proposalLimits = { layers: 60, instruction: 1000 } as const;
const labels = { text: 'Replace text', recolour: 'Recolour', move: 'Move', hide: 'Hide', front: 'Bring to front', 'add-text': 'Add text' } as const;
const labelRules: HumanLabelRule[] = [
  { name: labels.text, description: 'Change wording. extractedText: the exact current text of one line. note: "<layer>: <new text>".' },
  { name: labels.recolour, description: 'Change one colour of a layer. note: "<layer>: #rrggbb > #rrggbb" (current colour, new colour).' },
  { name: labels.move, description: 'Move a layer. bbox: its new place, keeping its size. note: "<layer>:".' },
  { name: labels.hide, description: 'Hide a layer. note: "<layer>:".' },
  { name: labels.front, description: 'Draw a layer above the others. note: "<layer>:".' },
  { name: labels['add-text'], description: 'Add a new line of text. bbox: its place. note: the text itself.' },
];

const sentLayers = (project: AssetProject) => project.layers.filter((layer) => layer.visible).slice(0, proposalLimits.layers);
/** Only places and colours are listed. Text inside layers is untrusted, so the model sees it in the picture and never as an instruction. */
export function proposalRequest(project: AssetProject, instruction: string, dom: Dom): Pick<ProposalInput, 'instruction' | 'labelRules'> {
  const rows = sentLayers(project).map((layer, index) => {
    const { colours } = describeAsset(layer.svg, dom);
    return `L${index + 1} ${[layer.x / project.width, layer.y / project.height, layer.width / project.width, layer.height / project.height].map((value) => value.toFixed(2)).join(',')} ${colours.slice(0, 3).join(' ')}`;
  });
  return { labelRules, instruction: `The page is a design made of layers. Propose separate changes to it as blocks; do not transcribe it. Layers (x,y,width,height, colours):\n${rows.join('\n')}`.slice(0, 2950) + `\nGoal: ${instruction.trim().slice(0, proposalLimits.instruction)}` };
}

/** Turns an answer into changes that can really be made. The rest is counted, not guessed at. */
export function readProposals(blocks: readonly PaperBlock[], project: AssetProject, dom: Dom): { proposals: Proposal[]; unusable: number } {
  const sent = sentLayers(project); const proposals: Proposal[] = [];
  blocks.forEach((block, index) => {
    const id = `p${index + 1}`; const whole = (block.note ?? '').trim();
    const box = { x: block.bbox.x * project.width, y: block.bbox.y * project.height, width: block.bbox.width * project.width, height: block.bbox.height * project.height };
    if (block.label === labels['add-text']) { const value = whole.slice(0, 300); if (value) proposals.push({ id, action: 'add-text', value, box }); return; }
    const match = /^L(\d+)\s*:?\s*([\s\S]*)$/u.exec(whole); const layer = sent[Number(match?.[1]) - 1]; const value = match?.[2]?.trim() ?? '';
    if (!layer) return;
    const base = { id, layerId: layer.id };
    if (block.label === labels.text) {
      const { texts } = describeAsset(layer.svg, dom); const wanted = block.extractedText.trim();
      const at = texts.length === 1 ? 0 : texts.indexOf(wanted);
      if (at >= 0 && value && value !== texts[at]) proposals.push({ ...base, action: 'text', index: at, before: texts[at]!, value: value.slice(0, 2000) });
    } else if (block.label === labels.recolour) {
      const [before = '', after = ''] = value.split('>').map((part) => part.trim().toLowerCase());
      if (isHex(before) && isHex(after) && before !== after && describeAsset(layer.svg, dom).colours.includes(before)) proposals.push({ ...base, action: 'recolour', before, value: after });
    } else if (block.label === labels.move) {
      const { x, y, width, height } = layer; proposals.push({ ...base, action: 'move', before: { x, y, width, height }, value: { x: Math.round(box.x), y: Math.round(box.y), width, height } });
    } else if (block.label === labels.hide) proposals.push({ ...base, action: 'hide' });
    else if (block.label === labels.front) proposals.push({ ...base, action: 'front' });
  });
  return { proposals, unusable: blocks.length - proposals.length };
}

/** Applies one change to the project as it is now, or returns null when a person has since changed that very thing. */
function applyOne(project: AssetProject, proposal: Proposal, dom: Dom): AssetProject | null {
  if (proposal.action === 'add-text') {
    const svg = textAsset(proposal.value, 40); const width = Math.min(proposal.box.width, project.width - proposal.box.x);
    const [, , fullWidth = 1, fullHeight = 1] = /viewBox="([^"]+)"/u.exec(svg)![1]!.split(' ').map(Number); const scale = Math.min(width / fullWidth, proposal.box.height / fullHeight);
    const id = `ai-${crypto.randomUUID().slice(0, 8)}`;
    return addLayer(project, { id, name: proposal.value.slice(0, 40), svg, visible: true, origin: 'ai' }, dom, { x: Math.round(proposal.box.x), y: Math.round(proposal.box.y), width: fullWidth * scale, height: fullHeight * scale });
  }
  const layer = project.layers.find((item) => item.id === proposal.layerId);
  if (!layer) return null;
  const edit = (patch: Partial<AssetLayer>) => patchLayer(project, layer.id, { ...patch, ...(layer.origin === 'ai' ? {} : { aiEdited: true }) });
  switch (proposal.action) {
    case 'text': return describeAsset(layer.svg, dom).texts[proposal.index] === proposal.before ? edit({ svg: replaceText(layer.svg, proposal.index, proposal.value, dom) }) : null;
    case 'recolour': return describeAsset(layer.svg, dom).colours.includes(proposal.before) ? edit({ svg: recolour(layer.svg, proposal.before, proposal.value, dom) }) : null;
    case 'move': return (['x', 'y', 'width', 'height'] as const).every((key) => layer[key] === proposal.before[key]) ? edit({ x: proposal.value.x, y: proposal.value.y }) : null;
    case 'hide': return layer.visible ? edit({ visible: false }) : null;
    case 'front': return reorder(edit({}), layer.id, project.layers.length - 1);
  }
}

export function applyProposals(project: AssetProject, proposals: readonly Proposal[], dom: Dom): { project: AssetProject; skipped: string[] } {
  const skipped: string[] = [];
  for (const proposal of proposals) { const next = applyOne(project, proposal, dom); if (next) project = next; else skipped.push(proposal.id); }
  return { project, skipped };
}

/** Asks for changes. It only reads the project, so failing or cancelling leaves every human edit as it was. */
export async function requestProposals(args: { project: AssetProject; instruction: string; image: () => Promise<string>; adapter: ProposalAdapter; signal: AbortSignal; dom: Dom }) {
  const request = proposalRequest(args.project, args.instruction, args.dom);
  const imageDataUrl = await args.image();
  args.signal.throwIfAborted();
  const answer = await args.adapter({ ...request, imageDataUrl, signal: args.signal });
  args.signal.throwIfAborted();
  return { ...readProposals(answer.blocks, args.project, args.dom), provider: answer.provider, model: answer.model };
}
