import type { Revision } from './editHistory';
import type { AnnotationShape } from './shapes';
import type { ConvertedDocument, TokenUsage } from './types';

export type PaperBlockType = 'region' | 'title' | 'heading' | 'text' | 'figure' | 'table' | 'equation' | 'caption';
/** What an answer was worked out from: a fixed check, the text of the page, or a picture of it. */
export const annotationRoutes = ['rule', 'text', 'picture'] as const;
export type AnnotationRoute = (typeof annotationRoutes)[number];
export interface PaperBlock {
  id: string;
  type: PaperBlockType;
  bbox: { x: number; y: number; width: number; height: number };
  /** Drawn instead of the box. Absent for a plain rectangle, as in everything saved before shapes existed. */
  shape?: AnnotationShape;
  extractedText: string;
  latex: string | null;
  uncertain: boolean;
  uncertaintyReason: string;
  label?: string;
  note?: string;
  source?: 'manual' | 'ai' | 'recipe';
  /** The recipe version whose deterministic check wrote this annotation. */
  recipe?: { id: string; revision: number };
  /** Streamed findings remain provisional until a successful final result or explicit human confirmation. */
  provisional?: boolean;
  editedByHuman?: boolean;
  /** The run that suggested it, kept when a later run replaces the details of its page. */
  run?: { provider: string; model: string; generatedAt: string; route?: AnnotationRoute };
  /** Added by an agent through MCP while the document was shared, not by a run in the app. */
  agent?: boolean;
  /** Came from another tool that names no person, model or rule. */
  imported?: boolean;
  /** A relation between two annotations of the same page. `shape` holds its arrow, so a reader that doesn't know relations still shows a line. */
  link?: { from: string; to: string };
  /** When a person drew it. */
  createdAt?: string;
  /** Earlier values, the oldest first. Absent when nothing was changed since it was made. */
  revisions?: Revision[];
}
export interface PaperPageResult {
  pageNumber: number;
  sourcePageNumber: number;
  blocks: PaperBlock[];
  warnings: string[];
  model: string;
  provider: string;
  generatedAt: string;
  /** Set by the code that called the model. Absent in results from before it was recorded. */
  route?: AnnotationRoute;
  usage?: TokenUsage;
  status?: 'unprocessed' | 'manual' | 'running' | 'complete' | 'incomplete';
  error?: string;
}
export interface PaperOcrDemo {
  document: ConvertedDocument;
  paper: { title: string; authors?: string | string[]; sourceUrl: string; pdfUrl: string; sourcePages: number[]; license?: string; description?: string };
  pages: PaperPageResult[];
  provenance: Record<string, unknown>;
}

export const paperBlockColors: Record<PaperBlockType, string> = {
  region: '#248d81', title: '#d85d48', heading: '#825b39', text: '#557fbd', figure: '#8868b5', table: '#248d81', equation: '#bf811f', caption: '#74826d',
};

export const kindNames: Record<PaperBlockType, Record<'ja' | 'en' | 'zh-CN', string>> = {
  region: { ja: '領域', en: 'Region', 'zh-CN': '区域' }, title: { ja: 'タイトル', en: 'Title', 'zh-CN': '标题' },
  heading: { ja: '見出し', en: 'Heading', 'zh-CN': '小标题' }, text: { ja: '本文', en: 'Text', 'zh-CN': '正文' },
  figure: { ja: '図', en: 'Figure', 'zh-CN': '插图' }, table: { ja: '表', en: 'Table', 'zh-CN': '表格' },
  equation: { ja: '数式', en: 'Equation', 'zh-CN': '公式' }, caption: { ja: 'キャプション', en: 'Caption', 'zh-CN': '图注' },
};

export const needsReview = (block: Pick<PaperBlock, 'uncertain' | 'provisional'>) => Boolean(block.uncertain || block.provisional);

/** Only a person's own work or decision counts. A model that reports no doubt has not been reviewed. */
export const humanReviewed = (block: PaperBlock) => !block.uncertain && !block.provisional && Boolean(block.source === 'manual' || block.editedByHuman);

/** Names the app gives a new annotation until a person writes one. */
export const placeholderLabels = new Set(['新しい注釈', 'New annotation', '新注释', 'メモ', 'Note', '备注']);

/** Keep source transcription exact; classification labels are stable language-independent keys. */
export function paperOcrMarkdown(demo: PaperOcrDemo) {
  const fence = (text: string, language = '') => {
    const maxRun = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const ticks = '`'.repeat(maxRun + 1);
    return `${ticks}${language}\n${text}\n${ticks}`;
  };
  const sourceHash = demo.document.sourceHash;
  const revision = sourceHash && /^[a-f\d]{64}$/i.test(sourceHash) ? sourceHash : 'unknown';
  return ['# Document annotations', '', fence(demo.paper.title), '', `Source hash: ${revision}`, '', 'Review status `auto` means no human review was recorded. Check transcriptions against the source.', '', ...(demo.paper.sourceUrl ? [`Source: ${demo.paper.sourceUrl}`] : []), ...(demo.paper.pdfUrl ? [`PDF: ${demo.paper.pdfUrl}`] : []), '',
    ...demo.pages.flatMap((page) => [
      `## Source page ${page.sourcePageNumber}`, '', ...(page.model ? [`Model: ${page.model} · ${page.generatedAt}`, ''] : []), ...(page.status === 'incomplete' || page.status === 'running' ? ['Status: INCOMPLETE — provisional results require review.', ''] : []),
      ...page.blocks.flatMap((block, index) => [
        `### ${index + 1}. ${block.link ? 'relation' : block.type}${block.uncertain || block.provisional ? ' — NEEDS REVIEW' : ''}${block.editedByHuman ? ' — EDITED' : ''}`, '',
        `Annotation source: ${block.source ?? (demo.document.demo ? 'demo' : 'unknown')} · Review status: ${block.uncertain || block.provisional ? 'needs_review' : block.editedByHuman ? 'corrected' : block.source === 'manual' ? 'approved' : 'auto'}`, '',
        ...(block.link ? [`Relation: ${[block.link.from, block.link.to].map((id) => page.blocks.findIndex((item) => item.id === id) + 1 || 'missing').join(' → ')}`, ''] : block.shape ? [`Shape: ${block.shape.kind}`, ''] : []),
        ...(block.label ? ['Label:', fence(block.label), ''] : []), ...(block.note ? ['Note:', fence(block.note), ''] : []),
        fence(block.extractedText), '', ...(block.latex ? [fence(block.latex, 'latex'), ''] : []),
      ]),
    ]), ''].join('\n');
}
