import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDot, Copy, FolderInput, Download, ExternalLink, Eye, EyeOff, FileText, Film, GitFork, Globe2, LoaderCircle, Maximize2, Merge, MessageSquareText, MoreHorizontal, MousePointer2, MoveHorizontal, MoveUpRight, Pencil, Pentagon, Redo2, Highlighter, Link2, PenLine, ScanLine, Search, Settings2, Shapes, Sparkles, Spline, Square, StopCircle, TextSelect, Trash2, Undo2, Upload, X, ZoomIn, ZoomOut } from 'lucide-react';
import { createSvgPreviewUrl, revokeSvgPreviewUrl } from 'document-svg/preview-ui';
import { apiFetch } from '../api';
import { readResponseJson } from '../responseJson';
import { runDocumentPagePool, type PagePoolProgress } from '../documentPagePool';
import { humanLabelRuleLimits, prepareHumanLabelRules, type HumanLabelRule } from '../documentLabelRules';
import { createRecipe, nextRevision, parseRecipe, recipeFileName, recipeFileText, type InspectionRecipe } from '../inspectionRecipe';
import { applyPreview, type PlannedAnnotation } from '../recipeChecks';
import { parseStepProposals, type StepProposalInput } from '../stepProposals';
import { missingApiKey, modelCatalog, requestModel } from '../settings';
import { assetUrl, usesBrowserRuntime } from '../runtime';
import { REPOSITORY_URL } from '../product';
import { languages, useI18n } from '../i18n';
import type { AppSettings, ConvertedDocument, DocumentAnnotationRecord, NormalizedTextBox, ProviderId, TokenUsage } from '../types';
import { cropAnnotationImage, loadExtractionImage, safeExtractionName } from '../extraction';
import { escapeCsvCell } from '../csv';
import { documentCapabilities } from '../documentCapabilities';
import type { PageElements } from '../pageElements';
import { canRelate, linePoints, relationName, settleRelations } from '../relations';
import { annotationLayers, hiddenBlocks, layerNames, layerOf, type Layer } from '../layers';
import { shapeBox, shapeKinds, unionBox, withBox, type AnnotationShape } from '../shapes';
import { kindNames, needsReview, paperBlockColors, paperOcrMarkdown, type PaperBlock, type PaperBlockType, type PaperOcrDemo, type PaperPageResult } from '../paperOcrTypes';
import { consumeIntentStream, type IntentActivity } from '../intentStream';
import { confirmedWorkspaceBlock, markIntentPageIncomplete, reconcileIntentPage, scopeIntentResult } from '../documentWorkspaceState';
import { confirmBlocks, moveBox, searchAnnotations } from '../annotationEditing';
import { changesBetween, emptyStack, moveStep, pushStep, recordEdit, stepKey, type EditKind, type EditStack } from '../editHistory';
import { findDuplicates, mergeBlocks } from '../duplicates';
import { applyAgentChanges, type AgentChange } from '../agentShare';
import AgentShare, { AgentSync, type AgentShareState } from './AgentShare';
import BulkEdit from './BulkEdit';
import FormulaPreview from './FormulaPreview';
import VideoWorkspace, { type VideoSession } from './VideoWorkspace';
import { createSampleClip, sampleVideo } from '../videoSample';
import ActionMenu from './ActionMenu';
import PageSurface, { type SurfaceTool } from './PageSurface';
import './paper-ocr.css';

const RecipeChecks = lazy(() => import('./RecipeChecks'));
const DatasetDialog = lazy(() => import('./DatasetDialog'));
const RegionResults = lazy(() => import('./RegionResults'));
const SourceElements = lazy(() => import('./SourceElements'));
const RevisionList = lazy(() => import('./RevisionList'));

const kinds: PaperBlockType[] = ['region', 'title', 'heading', 'text', 'figure', 'table', 'equation', 'caption'];
const supportedFiles = /\.(pdf|docx|pptx|xlsx|png|jpe?g|webp|tiff?|mp4|m4v|webm|mov)$/iu;
const videoFiles = /\.(mp4|m4v|webm|mov)$/iu;
const annotationFiles = /\.jsonl?$/iu;
const noElements: PageElements = [];
const acceptFiles = '.pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.webp,.tif,.tiff,.mp4,.m4v,.webm,.mov';
type ManualTool = SurfaceTool;
type WorkspaceProps = {
  settings: AppSettings; apiKey: string; onBack?: () => void; onOpenSettings?: () => void;
  onUsage?: (provider: ProviderId, model: string, usage: TokenUsage) => void;
};
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const sourceNumber = (session: PaperOcrDemo, page: number) => session.paper.sourcePages[page - 1] ?? page;
const freshPage = (session: PaperOcrDemo, pageNumber: number): PaperPageResult => ({ pageNumber, sourcePageNumber: sourceNumber(session, pageNumber), blocks: [], warnings: [], model: '', provider: '', generatedAt: '', status: 'unprocessed' });
const replacePage = (session: PaperOcrDemo, page: PaperPageResult): PaperOcrDemo => ({ ...session, pages: [...session.pages.filter((item) => item.pageNumber !== page.pageNumber), page].sort((a, b) => a.pageNumber - b.pageNumber) });
const shortcut = (key: string, shift = false) => /Mac|iP/u.test(navigator.platform) ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`;
const blockLabel = (block: PaperBlock) => block.label?.trim() || (block.link ? 'relation' : block.type);

/** The same document surface is used for uploads, manual annotation, intent runs, and the optional paper demo. */
const layerIcons: Record<Layer, ReactNode> = { source: <TextSelect size={14} />, manual: <Pencil size={14} />, candidate: <Sparkles size={14} />, approved: <CircleCheck size={14} />, warning: <CircleAlert size={14} /> };

export default function PaperOcrWorkspace({ onBack, onOpenSettings, settings, apiKey, onUsage }: WorkspaceProps) {
  const { language, setLanguage, tr } = useI18n();
  const model = requestModel(settings);
  const modelLabel = modelCatalog.find((item) => item.id === model)?.label ?? model;
  const [sessions, setSessions] = useState<PaperOcrDemo[]>([]);
  const latestSessions = useRef(sessions);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [chosenIds, setChosenIds] = useState<readonly string[]>([]);
  const setSelectedId = (id: string | null) => setChosenIds(id ? [id] : []);
  const [filter, setFilter] = useState<PaperBlockType | 'all'>('all');
  const [previewUrls, setPreviewUrls] = useState<Record<number, string>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<number, string>>({});
  const [zoom, setZoom] = useState(1);
  const [fitMode, setFitModeState] = useState<'width' | 'page'>(() => { try { return localStorage.getItem('astra.pageFit') === 'page' ? 'page' : 'width'; } catch { return 'width'; } });
  const setFitMode = (mode: 'width' | 'page') => { setFitModeState(mode); setZoom(1); try { localStorage.setItem('astra.pageFit', mode); } catch { /* storage can be unavailable */ } };
  const [hiddenLayers, setHiddenLayers] = useState<ReadonlySet<Layer>>(new Set<Layer>(['source']));
  const reveal = (...layers: Layer[]) => setHiddenLayers((hidden) => new Set([...hidden].filter((layer) => !layers.includes(layer))));
  const [activeTool, setActiveTool] = useState<ManualTool>('select');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState<'ai' | 'export'>('ai');
  const [loading, setLoading] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [runProgress, setRunProgress] = useState<PagePoolProgress | null>(null);
  const [labelRuleDrafts, setLabelRuleDrafts] = useState<Array<HumanLabelRule & { id: string }>>([]);
  const [recipeMessage, setRecipeMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [checkRecipe, setCheckRecipe] = useState<InspectionRecipe | null>(null);
  const [recipeFile, setRecipeFile] = useState<InspectionRecipe | null>(null);
  const [checksOpen, setChecksOpen] = useState(false);
  const recipeFileRef = useRef<HTMLInputElement>(null);
  const [activities, setActivities] = useState<IntentActivity[]>([]);
  // The starter instruction follows the UI language until the user edits it.
  const [instructionDraft, setInstruction] = useState<string | null>(null);
  const instruction = instructionDraft ?? tr({ ja: '重要な情報を探して該当箇所を囲み、短いラベルとメモを付けてください。引用は原文の言語のままにしてください。', en: 'Find the important information, annotate the relevant passages, and add concise labels and notes. Keep quoted text in its original language.', 'zh-CN': '找出重要信息，标注相关段落，并添加简短的标签和备注。引用保持原文语言。' });
  const [composerPinned, setComposerPinned] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  /** Text elements of the open document, by page. Filled while the previews load. */
  const [elements, setElements] = useState<ReadonlyMap<number, PageElements>>(new Map());
  const [spot, setSpot] = useState<{ pageNumber: number; bbox: NormalizedTextBox } | null>(null);
  const [datasetOpen, setDatasetOpen] = useState(false);
  const annotationFileRef = useRef<HTMLInputElement>(null);
  const [stacks, setStacks] = useState<Record<string, EditStack>>({});
  /** What the last step did, shown with an Undo button. */
  const [undoNote, setUndoNote] = useState('');
  /** Documents shared with an MCP client, by document id. Nothing is shared until the person turns it on. */
  const [agentShares, setAgentShares] = useState<Record<string, AgentShareState>>({});
  const [agentShareError, setAgentShareError] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const resultListRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const dragDepth = useRef(0);
  /** Browser runtime only: original files, so an Excel workbook can be reopened with a different sheet scope. */
  const sourceFiles = useRef(new Map<string, File>());
  const activeVideo = videos.find((item) => item.id === activeVideoId) ?? null;
  const session = activeVideo ? null : sessions.find((item) => item.document.documentId === activeId) ?? null;
  const activePage = session?.document.pages.find((page) => page.pageNumber === pageNumber);
  const pageResult = session?.pages.find((page) => page.pageNumber === pageNumber);
  const visibleBlocks = pageResult?.blocks.filter((block) => filter === 'all' || block.type === filter) ?? [];
  // Several are only acted on while the list shows them, so nothing out of sight is changed or deleted.
  const selectedBlocks = chosenIds.length ? (chosenIds.length > 1 ? visibleBlocks : pageResult?.blocks ?? []).filter((block) => chosenIds.includes(block.id)) : [];
  const selectedIds = selectedBlocks.map((block) => block.id); const selected = selectedBlocks.length === 1 ? selectedBlocks[0] : undefined; const selectedId = selected?.id ?? null; /** In the order they were chosen. */ const pair = chosenIds.filter((id) => selectedIds.includes(id));
  const duplicates = useMemo(() => findDuplicates(pageResult?.blocks ?? []), [pageResult?.blocks]); const duplicateIds = new Set(duplicates.flat());
  const hiddenIds = hiddenBlocks(pageResult?.blocks ?? [], hiddenLayers, selectedIds);
  const allBlocks = useMemo(() => session?.pages.flatMap((page) => page.blocks) ?? [], [session?.pages]);
  const confirmedCount = allBlocks.filter(confirmedWorkspaceBlock).length;
  const sourcePage = session ? sourceNumber(session, pageNumber) : pageNumber;
  const sourceFormat = session?.document.fileType.toLowerCase() ?? '';
  const locked = busy || loading || videoBusy;
  const navigationLocked = loading || (busy && operation === 'export');
  const preparedLabelRules = prepareHumanLabelRules(labelRuleDrafts);
  const discoveredLabels = [...new Set(allBlocks.filter((block) => block.source === 'ai' && !block.editedByHuman).map((block) => block.label).filter((label): label is string => Boolean(label)))];
  const labelRuleIssueMessages = {
    missing_name: { ja: '定義を入力したラベルには名前を付けてください。', en: 'Give each label definition a name.', 'zh-CN': '请为每个标签定义填写名称。' },
    duplicate_name: { ja: 'ラベル名は重複しないようにしてください。', en: 'Each label needs a unique name.', 'zh-CN': '每个标签名称必须唯一。' },
    too_many: { ja: 'ラベルは24個まで追加できます。', en: 'Add up to 24 labels.', 'zh-CN': '最多可添加 24 个标签。' },
    name_too_long: { ja: 'ラベル名は120文字以内にしてください。', en: 'Keep label names within 120 characters.', 'zh-CN': '标签名称不能超过 120 个字符。' },
    description_too_long: { ja: '定義は1000文字以内にしてください。', en: 'Keep definitions within 1,000 characters.', 'zh-CN': '定义不能超过 1000 个字符。' },
  };
  const latestActivity = activities.at(-1);
  const conversionWarnings = [...new Set([...(session?.document.warnings ?? []), ...(activePage?.warnings ?? [])])];
  if (session?.document.needsReview && !conversionWarnings.length) conversionWarnings.push(tr({ ja: '変換したプレビューを原文と照合してください。', en: 'The document converter marked this preview for review against the source.', 'zh-CN': '文档转换器提示需要将此预览与原文核对。' }));

  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now(); setElapsedSeconds(0);
    const timer = setInterval(() => setElapsedSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 5000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => { if (!undoNote) return; const timer = setTimeout(() => setUndoNote(''), 8000); return () => clearTimeout(timer); }, [undoNote]);
  useEffect(() => setUndoNote(''), [activeId]);

  const changeSessions = (update: (value: PaperOcrDemo[]) => PaperOcrDemo[]) => { latestSessions.current = update(latestSessions.current); setSessions(latestSessions.current); };
  const updateSession = (id: string, update: (value: PaperOcrDemo) => PaperOcrDemo) => changeSessions((previous) => previous.map((item) => item.document.documentId === id ? update(item) : item));
  /** An agent or a check step can take away an annotation that a relation points at. */
  const flagRelations = (value: PaperOcrDemo) => ({ ...value, pages: value.pages.map((page) => { const blocks = settleRelations(page.blocks, undefined, tr({ ja: 'つなぐ先の注釈がありません。', en: 'An annotation it joins is gone.', 'zh-CN': '所连接的注释已不存在。' })); return blocks === page.blocks ? page : { ...page, blocks }; }) });
  const applyFromAgent = (id: string, changes: AgentChange[]) => updateSession(id, (previous) => flagRelations(applyAgentChanges(previous, changes, tr({ ja: 'エージェントが確認を求めています。', en: 'The agent asked for a review.', 'zh-CN': '代理请求审核。' }))));
  const toggleAgentShare = (id: string, shared: boolean, reason = '') => {
    setAgentShareError(reason);
    setAgentShares((previous) => {
      const { [id]: _removed, ...rest } = previous;
      return shared ? { ...rest, [id]: { mcpUrl: '', error: '' } } : rest;
    });
  };
  const updateAgentShare = (id: string, state: AgentShareState) => setAgentShares((previous) => {
    const current = previous[id];
    return !current || (current.mcpUrl === state.mcpUrl && current.error === state.error) ? previous : { ...previous, [id]: state };
  });
  const openSession = (value: PaperOcrDemo) => {
    changeSessions((previous) => [...previous.filter((item) => item.document.documentId !== value.document.documentId), value]);
    setActiveVideoId(null); setActiveId(value.document.documentId); setPageNumber(1); setSelectedId(null); setFilter('all'); setZoom(1); setActiveTool('select'); setActivities([]); setRunProgress(null); setNotice(''); setComposerPinned(false); setSearchQuery('');
  };
  const applyRecipe = (documentId: string, layout: string, planned: PlannedAnnotation[]) => {
    const target = sessions.find((item) => item.document.documentId === documentId);
    if (!target || locked) return;
    const outcome = applyPreview(target, layout, planned, (number) => freshPage(target, number));
    if (!outcome) { setError(tr({ ja: 'ページの表示が変わったため、適用しませんでした。もう一度手順を開いて確かめてください。', en: 'The page layout changed, so nothing was applied. Open the steps again to check them.', 'zh-CN': '页面布局已更改，因此未应用。请重新打开步骤进行检查。' })); return; }
    updateSession(documentId, (previous) => flagRelations({ ...previous, pages: (applyPreview(previous, layout, planned, (number) => freshPage(previous, number))?.pages ?? previous.pages).map((page) => page.status === 'unprocessed' ? { ...page, status: 'manual' as const } : page) }));
    setChecksOpen(false); setFilter('all'); reveal(...annotationLayers);
    setNotice(outcome.kept ? tr({ ja: '{added}件の注釈を付けました。人が直した{kept}件はそのままです。', en: 'Added {added} annotations. {kept} edited by a person were left as they are.', 'zh-CN': '已添加 {added} 条注释，保留了人工修改的 {kept} 条。' }, { added: outcome.added, kept: outcome.kept }) : tr({ ja: '{added}件の注釈を付けました。', en: 'Added {added} annotations.', 'zh-CN': '已添加 {added} 条注释。' }, { added: outcome.added }));
  };
  const proposeSteps = async (input: StepProposalInput, signal: AbortSignal) => {
    if (missingApiKey(settings, apiKey)) throw new Error(tr({ ja: '設定にAPIエンドポイントとキーを入力してください。', en: 'Enter your API endpoint and key in Settings to run AI.', 'zh-CN': '请在设置中输入 API 端点和密钥以运行 AI。' }));
    const response = await apiFetch('/api/ai/step-proposals', { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input, model, settings: { ...settings, apiKey } }) }, settings.apiServerUrl);
    const result = await readResponseJson<{ steps?: unknown; provider: ProviderId; model: string; usage?: TokenUsage; error?: string }>(response);
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (result.usage) onUsage?.(result.provider, result.model, result.usage);
    return parseStepProposals({ steps: result.steps }, input);
  };
  const saveRecipeFile = (recipe: InspectionRecipe) => {
    const text = recipeFileText(recipe);
    if (recipe.checks) { setCheckRecipe(recipe); setRecipeFile(recipe); }
    download(new Blob([text], { type: 'application/json' }), recipeFileName(recipe));
  };
  const loadRecipe = (recipe: InspectionRecipe) => {
    if (recipe.checks) { setCheckRecipe(recipe); setRecipeFile(recipe); }
    if (recipe.instruction || !recipe.checks) setInstruction(recipe.instruction);
    setLabelRuleDrafts(recipe.labels.map((label) => ({ ...label, id: crypto.randomUUID() })));
  };
  const loadDemo = async () => {
    if (locked) return;
    const abort = new AbortController(); abortRef.current = abort; setLoading(true); setError('');
    try {
      const response = await apiFetch('/api/demo/paper-ocr', { signal: abort.signal }, settings.apiServerUrl);
      const payload = await readResponseJson<PaperOcrDemo & { error?: string }>(response);
      if (!response.ok) throw new Error(payload.error || 'Could not load the paper demo.');
      openSession({ ...payload, pages: payload.pages.map((page) => ({ ...page, status: 'complete', blocks: page.blocks.map((block) => ({ ...block, source: 'ai', provisional: false })) })) });
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { if (abortRef.current === abort) setLoading(false); }
  };
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.get('view') === 'paper-ocr' && query.get('blank') !== '1') void loadDemo();
  }, []);
  const fetchPage = async (documentId: string, page: number, signal?: AbortSignal) => {
    const response = await apiFetch(`/api/documents/${documentId}/pages/${page}.svg`, { signal }, settings.apiServerUrl);
    if (!response.ok) throw new Error(`Page ${page}: HTTP ${response.status}`);
    return response.text();
  };
  // Pages that are pictures have no text to read, and their data is large.
  const readElements = async (svg: string): Promise<PageElements> => /<text[\s>]/u.test(svg) ? (await import('../pageElements')).readPageElements(svg) : [];
  const loadElements = async (target: PaperOcrDemo): Promise<ReadonlyMap<number, PageElements>> => {
    const { documentId, pages } = target.document;
    if (documentId === activeId && pages.every((page) => elements.has(page.pageNumber))) return elements;
    const found = new Map<number, PageElements>();
    for (const page of pages) found.set(page.pageNumber, await readElements(await fetchPage(documentId, page.pageNumber)));
    return found;
  };
  useEffect(() => {
    setPreviewUrls({}); setPreviewErrors({}); setElements(new Map()); setSpot(null);
    if (!session) return;
    const abort = new AbortController();
    const urls: string[] = [];
    const pages = [...session.document.pages];
    const documentId = session.document.documentId;
    const load = async () => {
      while (pages.length && !abort.signal.aborted) {
        const page = pages.shift()!;
        try {
          const svg = await fetchPage(documentId, page.pageNumber, abort.signal);
          if (abort.signal.aborted) return;
          const url = createSvgPreviewUrl(svg); urls.push(url);
          setPreviewUrls((previous) => ({ ...previous, [page.pageNumber]: url }));
          const found = await readElements(svg).catch(() => noElements);
          if (!abort.signal.aborted) setElements((previous) => new Map(previous).set(page.pageNumber, found));
        } catch (cause) { if (!abort.signal.aborted) setPreviewErrors((previous) => ({ ...previous, [page.pageNumber]: String(cause) })); }
      }
    };
    for (let worker = 0; worker < 4; worker++) void load();
    return () => { abort.abort(); urls.forEach(revokeSvgPreviewUrl); };
  }, [session?.document.documentId, settings.apiServerUrl]);

  const movePage = (value: number) => { if (!session) return; setPageNumber(Math.max(1, Math.min(session.document.pageCount, value))); setSelectedId(null); setSpot(null); setZoom(1); };
  const selectBlock = (block: PaperBlock, add = false) => {
    setChosenIds(!add ? [block.id] : chosenIds.includes(block.id) ? chosenIds.filter((id) => id !== block.id) : [...selectedIds, block.id]); setSpot(null);
    requestAnimationFrame(() => resultListRef.current?.querySelector(`[data-block-id="${CSS.escape(block.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const onPage = (change: (page: PaperPageResult) => PaperPageResult, number = pageNumber) => (pages: PaperPageResult[]) => pages.map((page) => page.pageNumber === number ? change(page) : page);
  /** Every change a person makes goes through here, so each one can be undone and leaves a revision. */
  const edit = (kind: EditKind, change: (pages: PaperPageResult[]) => PaperPageResult[], note = '') => {
    const source = latestSessions.current.find((item) => item.document.documentId === session?.document.documentId);
    if (!source || locked) return;
    const documentId = source.document.documentId; const at = new Date(); const changed = change(source.pages);
    const kept = new Set(changed.flatMap((page) => page.blocks.map((block) => block.id))); const gone = new Set(source.pages.flatMap((page) => page.blocks.map((block) => block.id)).filter((id) => !kept.has(id)));
    const next = changed.map((page) => { const blocks = settleRelations(page.blocks, gone); return blocks === page.blocks ? page : { ...page, blocks }; });
    const changes = changesBetween(source.pages, next).map((item) => item.before && item.after ? { ...item, after: recordEdit(item.before, item.after, at.toISOString(), 'person', kind === 'edit') } : item);
    if (!changes.length) return;
    const recorded = new Map(changes.flatMap((item) => item.after ? [[item.after.id, item.after] as const] : []));
    updateSession(documentId, (previous) => ({ ...previous, pages: next.map((page) => ({ ...page, blocks: page.blocks.map((block) => recorded.get(block.id) ?? block) })) }));
    setStacks((previous) => ({ ...previous, [documentId]: pushStep(previous[documentId] ?? emptyStack, { kind, key: kind === 'edit' ? stepKey(changes) : '', at: at.getTime(), changes }) }));
    setUndoNote(note); if (note) setNotice('');
  };
  const stack = stacks[session?.document.documentId ?? ''] ?? emptyStack;
  /** Undo and redo (Ctrl/Cmd+Z, Shift for redo). Runs, check steps and loaded files are not steps. */
  const travel = (direction: 'undo' | 'redo') => {
    const step = (direction === 'undo' ? stack.done : stack.undone).at(-1);
    if (!session || !step || locked) return;
    updateSession(session.document.documentId, (previous) => ({ ...previous, pages: moveStep(previous.pages, step, direction) }));
    setStacks((previous) => ({ ...previous, [session.document.documentId]: direction === 'undo' ? { done: stack.done.slice(0, -1), undone: [...stack.undone, step] } : { done: [...stack.done, step], undone: stack.undone.slice(0, -1) } }));
    setUndoNote('');
    const place = step.changes[0]!; const shown = direction === 'undo' ? place.before : place.after;
    if (place.pageNumber !== pageNumber) movePage(place.pageNumber);
    setFilter('all'); reveal(...annotationLayers);
    if (shown && step.changes.length === 1) focusBlock(shown.id); else setSelectedId(null);
  };
  const updateBlock = (id: string, patch: Partial<PaperBlock>, kind: EditKind = 'edit') => edit(kind, onPage((page) => ({ ...page, blocks: page.blocks.map((block) => block.id === id ? { ...(patch.bbox && !patch.shape ? withBox(block, patch.bbox) : block), ...patch, editedByHuman: true } : block) })));
  const deleteBlock = (id: string) => {
    const removed = pageResult?.blocks.find((block) => block.id === id); if (!removed) return;
    edit('delete', onPage((page) => ({ ...page, blocks: page.blocks.filter((block) => block.id !== id) })), tr({ ja: '「{label}」を削除しました。', en: 'Deleted “{label}”.', 'zh-CN': '已删除“{label}”。' }, { label: blockLabel(removed) }));
    if (selectedId === id) setSelectedId(null);
  };
  const labelSelected = (label: string) => edit('label', onPage((page) => ({ ...page, blocks: page.blocks.map((block) => selectedIds.includes(block.id) && (block.label ?? '') !== label ? { ...block, label, editedByHuman: true } : block) })), label ? tr({ ja: '{count}件のラベルを「{label}」にしました。', en: 'Labelled {count} “{label}”.', 'zh-CN': '已将 {count} 条的标签设为“{label}”。' }, { count: selectedIds.length, label }) : tr({ ja: '{count}件のラベルを外しました。', en: 'Removed {count} labels.', 'zh-CN': '已移除 {count} 条的标签。' }, { count: selectedIds.length }));
  const deleteSelected = () => { edit('delete', onPage((page) => ({ ...page, blocks: page.blocks.filter((block) => !selectedIds.includes(block.id)) })), tr({ ja: '{count}件を削除しました。', en: 'Deleted {count}.', 'zh-CN': '已删除 {count} 条。' }, { count: selectedIds.length })); setSelectedId(null); };
  const merge = (groups: readonly (readonly string[])[]) => {
    if (!pageResult || !groups.length) return;
    const change = (page: PaperPageResult) => ({ ...page, blocks: groups.reduce<PaperBlock[]>((blocks, group) => mergeBlocks(blocks, new Set(group)), page.blocks) }); const left = new Set(change(pageResult).blocks.map((block) => block.id));
    const count = groups.flat().length; edit('merge', onPage(change), tr({ ja: '{count}件を{left}件に統合しました。', en: 'Merged {count} into {left}.', 'zh-CN': '已将 {count} 条合并为 {left} 条。' }, { count, left: groups.length }));
    setSelectedId(groups.length === 1 ? groups[0]!.find((id) => left.has(id)) ?? null : null);
  };
  /** Confirms the chosen annotations, or every one on the page that still needs review, in one step. */
  const confirmPage = (chosen = pageResult?.blocks ?? []) => {
    const waiting = chosen.filter((block) => !confirmedWorkspaceBlock(block)); if (!waiting.length) return;
    edit('confirm', onPage((page) => confirmBlocks(page, new Set(waiting.map((block) => block.id)))), tr({ ja: 'P.{page}の{count}件を確定しました。', en: 'Confirmed {count} on page {page}.', 'zh-CN': '已确认第 {page} 页的 {count} 条。' }, { page: pageNumber, count: waiting.length }));
  };
  /** The page surface reports where a person drew; the workspace decides what the new annotation is. */
  const createBlock = (bbox: NormalizedTextBox, shape?: AnnotationShape, extractedText = '') => {
    if (!session || locked) return;
    const block: PaperBlock = {
      id: `manual-${crypto.randomUUID()}`, type: 'region', bbox, label: activeTool === 'note' ? tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' }) : tr({ ja: '新しい注釈', en: 'New annotation', 'zh-CN': '新注释' }),
      ...(shape ? { shape } : {}), note: '', extractedText, latex: null, uncertain: false, uncertaintyReason: '', source: 'manual', editedByHuman: true, provisional: false, createdAt: new Date().toISOString(),
    };
    edit('add', (pages) => { const page = pages.find((item) => item.pageNumber === pageNumber) ?? freshPage(session, pageNumber); return replacePage({ ...session, pages }, { ...page, status: page.status === 'unprocessed' ? 'manual' : page.status, blocks: [...page.blocks, block] }).pages; });
    setFilter('all'); setActiveTool('select'); selectBlock(block);
  };
  const relate = (from: string, to: string) => {
    if (!pageResult || !canRelate(pageResult.blocks, from, to)) return;
    const [a, b] = [from, to].map((id) => pageResult.blocks.find((block) => block.id === id)!.bbox); const points = linePoints(a!, b!);
    const block: PaperBlock = { id: `manual-${crypto.randomUUID()}`, type: 'region', bbox: shapeBox(points), shape: { kind: 'arrow', points }, link: { from, to }, label: '', note: '', extractedText: '', latex: null, uncertain: false, uncertaintyReason: '', source: 'manual', editedByHuman: true, provisional: false, createdAt: new Date().toISOString() };
    edit('add', onPage((page) => ({ ...page, blocks: [...page.blocks, block] }))); setFilter('all'); setActiveTool('select'); selectBlock(block);
  };
  /** Puts a saved annotation file on the open document. What can't be confirmed in its old place waits for review. */
  const openAnnotations = async (file: File) => {
    if (!session || locked) { setError(tr({ ja: '先に注釈の付いた文書を開いてください。', en: 'Open the annotated document first.', 'zh-CN': '请先打开带注释的文档。' })); return; }
    const target = session; setLoading(true); setError(''); setNotice('');
    try {
      const { parseAnnotationFile, placeAnnotations } = await import('../annotationContract');
      const saved = parseAnnotationFile(await file.text());
      const placed = placeAnnotations(target, saved, await loadElements(target), {
        moved: tr({ ja: '文書の表示が変わったため、引用文の位置に合わせました。', en: 'The document looks different now, so this was placed at its quoted text.', 'zh-CN': '文档显示已更改，已按引用文字定位。' }),
        unsure: tr({ ja: '文書の表示が変わり、元の位置を確かめられません。', en: 'The document looks different now, and the old place can’t be confirmed.', 'zh-CN': '文档显示已更改，无法确认原位置。' }),
      }, (number) => freshPage(target, number));
      if (!placed) throw new Error(tr({ ja: 'この文書の注釈ではありません。', en: 'These annotations belong to another document.', 'zh-CN': '这些注释属于其他文档。' }));
      updateSession(target.document.documentId, () => placed.session); setFilter('all'); reveal(...annotationLayers);
      setNotice([tr({ ja: '{count}件を読み込みました', en: 'Loaded {count}', 'zh-CN': '已载入 {count} 条' }, { count: placed.added }), placed.review ? tr({ ja: '位置の確認 {count}件', en: '{count} to check', 'zh-CN': '待检查位置 {count} 条' }, { count: placed.review }) : '', placed.kept ? tr({ ja: '今の注釈を優先 {count}件', en: '{count} kept as they are now', 'zh-CN': '保留现有 {count} 条' }, { count: placed.kept }) : '', placed.missing ? tr({ ja: '置けない注釈 {count}件', en: '{count} could not be placed', 'zh-CN': '无法放置 {count} 条' }, { count: placed.missing }) : ''].filter(Boolean).join(' · '));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setLoading(false); }
  };
  const openVideo = (value: VideoSession) => { setVideos((previous) => [...previous.filter((item) => item.id !== value.id), value]); setActiveVideoId(value.id); setError(''); setNotice(''); };
  const updateVideo = (id: string, change: (value: VideoSession) => VideoSession) => setVideos((previous) => previous.map((item) => item.id === id ? change(item) : item));
  const loadVideoDemo = () => {
    if (locked) return;
    const existing = videos.find((item) => item.demo);
    if (existing) { setActiveVideoId(existing.id); return; }
    const clip = createSampleClip();
    openVideo({ id: `video-sample-${crypto.randomUUID().slice(0, 8)}`, fileName: sampleVideo.fileName, url: assetUrl(`demos/${sampleVideo.fileName}`), demo: true, durationS: clip.durationS, width: sampleVideo.width, height: sampleVideo.height, track: clip.track, segments: [] });
  };
  const openFiles = async (incoming: File[], worksheets?: 'all' | 'visible'): Promise<boolean> => {
    if (locked || !incoming.length) return false;
    if (incoming.length === 1 && annotationFiles.test(incoming[0]!.name)) { await openAnnotations(incoming[0]!); return true; }
    if (incoming.some((file) => !supportedFiles.test(file.name))) { setError(tr({ ja: 'PDF、Office文書、画像、または動画を選択してください。', en: 'Choose PDF, Office documents, images, or videos.', 'zh-CN': '请选择 PDF、Office 文档、图像或视频。' })); return false; }
    for (const file of incoming.filter((item) => videoFiles.test(item.name))) openVideo({ id: `video-${crypto.randomUUID()}`, fileName: file.name, url: URL.createObjectURL(file), file, durationS: 0, width: 0, height: 0, track: null, segments: [] });
    const files = incoming.filter((item) => !videoFiles.test(item.name));
    if (!files.length) { if (fileRef.current) fileRef.current.value = ''; return true; }
    const abort = new AbortController(); abortRef.current = abort; setLoading(true); setError('');
    try {
      for (const file of files) {
        const form = new FormData(); form.append('file', file); if (worksheets) form.append('worksheets', worksheets);
        const response = await apiFetch('/api/convert', { method: 'POST', body: form, signal: abort.signal }, settings.apiServerUrl);
        const doc = await readResponseJson<ConvertedDocument & { error?: string; paperSource?: PaperOcrDemo['paper'] }>(response);
        if (!response.ok) throw new Error(doc.error || 'Could not open document.');
        if (!doc.documentId || !doc.pages?.length) throw new Error('The document contains no readable pages.');
        if (doc.worksheets) sourceFiles.current.set(doc.documentId, file);
        openSession({ document: doc, paper: doc.paperSource ?? { title: file.name, sourceUrl: '', pdfUrl: '', sourcePages: doc.pages.map((page) => page.pageNumber) }, pages: [], provenance: { kind: 'user-upload', uploadedAt: new Date().toISOString(), sourceFileName: file.name } });
      }
      return true;
    } catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause)); return false; }
    finally { if (abortRef.current === abort) setLoading(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  /** Reopens the current workbook with or without its hidden sheets; only offered before anything is annotated. */
  const reopenWorkbook = async (worksheets: 'all' | 'visible') => {
    if (!session || locked || allBlocks.length) return;
    const previousId = session.document.documentId;
    const file = sourceFiles.current.get(previousId);
    if (!file || !await openFiles([file], worksheets)) return;
    sourceFiles.current.delete(previousId);
    changeSessions((previous) => previous.filter((item) => item.document.documentId !== previousId));
  };
  const dropFiles = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); dragDepth.current = 0; setDragging(false); void openFiles(Array.from(event.dataTransfer.files)); };

  const runIntent = async () => {
    if (!session || locked || !instruction.trim() || preparedLabelRules.issue) return;
    if (missingApiKey(settings, apiKey)) { onOpenSettings?.(); setError(tr({ ja: '設定にAPIエンドポイントとキーを入力してください。', en: 'Enter your API endpoint and key in Settings to run AI.', 'zh-CN': '请在设置中输入 API 端点和密钥以运行 AI。' })); return; }
    const source = session; const abort = new AbortController(); abortRef.current = abort; stopRef.current = false;
    const runId = crypto.randomUUID();
    const labelRules = structuredClone(preparedLabelRules.rules);
    setBusy(true); setOperation('ai'); setError(''); setNotice(''); setActivities([]); setFilter('all'); reveal(...annotationLayers); setActiveTool('select'); setComposerPinned(false);
    updateSession(source.document.documentId, (previous) => ({ ...previous, provenance: { ...previous.provenance, lastInstruction: instruction, labelRules, lastRunStartedAt: new Date().toISOString() } }));
    const failPage = (target: number, detail: string) => updateSession(source.document.documentId, (previous) => {
      const page = previous.pages.find((item) => item.pageNumber === target) ?? freshPage(previous, target);
      return replacePage(previous, markIntentPageIncomplete(page, detail));
    });
    try {
      const outcome = await runDocumentPagePool({
        pages: source.document.pages.map((page) => page.pageNumber), concurrency: 3, signal: abort.signal,
        onProgress: setRunProgress,
        onStart: (target) => updateSession(source.document.documentId, (previous) => {
          const page = previous.pages.find((item) => item.pageNumber === target) ?? freshPage(previous, target);
          return replacePage(previous, { ...page, status: 'running', error: undefined, blocks: page.blocks.filter((block) => !block.provisional) });
        }),
        run: async (target, signal) => {
          const pageRunId = `${runId}:p${target}`;
          const response = await apiFetch('/api/ai/intent-stream', {
            method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
            body: JSON.stringify({ documentId: source.document.documentId, pageNumber: target, sourcePageNumber: sourceNumber(source, target), instruction, labelRules, model, settings: { ...settings, apiKey } }),
          }, settings.apiServerUrl);
          const result = await consumeIntentStream(response, {
            pageNumber: target, labelRules,
            onStart: (value) => setActivities((items) => [...items, { phase: 'Connected', message: `${String(value.model ?? modelLabel)} · ${String(value.provider ?? settings.provider)}`, pageNumber: target }].slice(-60)),
            onActivity: (value) => setActivities((items) => [...items, value].slice(-60)),
            onBlock: (block) => updateSession(source.document.documentId, (previous) => {
              const page = previous.pages.find((item) => item.pageNumber === target) ?? freshPage(previous, target);
              const provisional = { ...block, id: `${pageRunId}:${block.id}`, provisional: true, source: 'ai' as const };
              return replacePage(previous, { ...page, status: 'running', blocks: [...page.blocks.filter((item) => item.id !== provisional.id), provisional] });
            }),
          });
          if (result.sourcePageNumber !== sourceNumber(source, target)) throw new Error('The result does not match the original page number.');
          const { flagUngrounded } = await import('../pageElements');
          // A finished answer is kept even when the page can't be read again.
          const found = await fetchPage(source.document.documentId, target, signal).then(readElements).catch(() => noElements);
          return scopeIntentResult({ ...result, blocks: flagUngrounded(result.blocks, found, {
            elsewhere: tr({ ja: '引用文はページの別の場所にあります。', en: 'The quoted text stands elsewhere on this page.', 'zh-CN': '引用文字位于本页其他位置。' }),
            ambiguous: tr({ ja: '引用文がページ内に複数あり、この位置とは一致しません。', en: 'The quoted text appears several times, but not here.', 'zh-CN': '引用文字在本页出现多次，但不在此处。' }),
            not_printed: tr({ ja: '引用文がページの文字と一致しません。', en: 'The quoted text does not match the text of the page.', 'zh-CN': '引用文字与页面文字不一致。' }),
          }) }, pageRunId);
        },
        onComplete: (target, result) => {
          updateSession(source.document.documentId, (previous) => replacePage(previous, reconcileIntentPage(previous.pages.find((page) => page.pageNumber === target), result)));
          if (result.usage) onUsage?.(result.provider as ProviderId, result.model, result.usage);
        },
        onFailure: (target, cause) => failPage(target, cause instanceof Error ? cause.message : String(cause)),
        onCancel: (target) => failPage(target, tr({ ja: '停止しました。このページの途中結果は未確認です。', en: 'Stopped. Partial results on this page still need review.', 'zh-CN': '已停止。此页的部分结果仍待审核。' })),
      });
      if (abort.signal.aborted) setNotice(tr({ ja: 'すべての処理を停止しました。完了したページと手動の注釈は保持しています。', en: 'All workers stopped. Completed pages and manual annotations are retained.', 'zh-CN': '所有任务已停止，已保留完成页面和手动注释。' }));
      else if (outcome.failedPages.length) setError(tr({ ja: '{done}ページ完了、{failed}ページ未完了。失敗したページを開いて詳細を確認できます。', en: '{done} pages completed; {failed} pages are incomplete. Open a failed page to inspect the details.', 'zh-CN': '已完成 {done} 页，{failed} 页未完成。打开失败页面即可查看详情。' }, { done: outcome.completedPages.length, failed: outcome.failedPages.length }));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  const rasterCanvas = async (url: string) => {
    const image = await loadExtractionImage(url);
    const scale = Math.min(3, 2200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas is unavailable.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height); return canvas;
  };
  const rasterPage = async (number: number) => {
    const url = previewUrls[number]; if (!url) throw new Error('Page image is not ready.');
    return (await rasterCanvas(url)).toDataURL('image/png');
  };
  /** Any page of any open document, for a training set. */
  const drawPage = async (documentId: string, number: number) => {
    const url = createSvgPreviewUrl(await fetchPage(documentId, number));
    try {
      const canvas = await rasterCanvas(url); const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('Canvas is unavailable.');
      return { png, width: canvas.width, height: canvas.height };
    } finally { revokeSvgPreviewUrl(url); }
  };
  const cropBlock = async (block: PaperBlock) => {
    if (locked || block.link || !confirmedWorkspaceBlock(block)) return;
    setError('');
    try { const image = await loadExtractionImage(await rasterPage(pageNumber)); download(await cropAnnotationImage(image, block.bbox), `p${sourcePage}-${safeExtractionName(blockLabel(block))}.png`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  const exportResult = async (format: 'json' | 'csv' | 'md' | 'zip' | 'pdf' | 'native') => {
    if (!session || locked) return;
    setExportOpen(false); setError(''); setNotice('');
    const source = session; const name = safeExtractionName(source.document.fileName.replace(/\.[^.]+$/, ''));
    if (format === 'json') { download(new Blob([JSON.stringify(source, null, 2)], { type: 'application/json' }), `${name}-annotations.json`); return; }
    if (format === 'md') { download(new Blob([paperOcrMarkdown(source)], { type: 'text/markdown;charset=utf-8' }), `${name}-notes.md`); return; }
    if (format === 'csv') {
      const rows = [['page', 'source_page', 'category', 'label', 'note', 'text', 'latex', 'needs_review', 'provisional', 'source', 'x', 'y', 'width', 'height', 'shape', 'from', 'to'], ...source.pages.flatMap((page) => page.blocks.map((block) => [page.pageNumber, page.sourcePageNumber, block.type, blockLabel(block), block.note ?? '', block.extractedText, block.latex ?? '', block.uncertain, Boolean(block.provisional), block.source ?? 'ai', block.bbox.x, block.bbox.y, block.bbox.width, block.bbox.height, block.link ? 'relation' : block.shape?.kind ?? 'rectangle', block.link?.from ?? '', block.link?.to ?? '']))];
      download(new Blob(['\uFEFF' + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${name}-annotations.csv`); return;
    }
    const confirmed = source.pages.flatMap((page) => page.blocks.filter((block) => !block.link && confirmedWorkspaceBlock(block)).map((block) => ({ block, pageNumber: page.pageNumber, sourcePageNumber: page.sourcePageNumber })));
    if (!confirmed.length) { setError(tr({ ja: '先に注釈を追加するか、候補を確認してください。', en: 'Add an annotation or confirm a suggestion first.', 'zh-CN': '请先添加注释或确认候选项。' })); return; }
    setOperation('export'); setBusy(true);
    try {
      if (format === 'zip') {
        const { default: JSZip } = await import('jszip'); const archive = new JSZip(); const manifest = [];
        let currentPage = 0; let image: HTMLImageElement | undefined;
        for (const [index, item] of confirmed.entries()) {
          if (currentPage !== item.pageNumber) { image = await loadExtractionImage(await rasterPage(item.pageNumber)); currentPage = item.pageNumber; }
          const path = `regions/${String(index + 1).padStart(3, '0')}-p${item.sourcePageNumber}-${safeExtractionName(blockLabel(item.block))}.png`;
          const crop = await cropAnnotationImage(image!, item.block.bbox); archive.file(path, await crop.arrayBuffer());
          manifest.push({ ...item.block, pageNumber: item.pageNumber, sourcePageNumber: item.sourcePageNumber, image: path });
        }
        archive.file('manifest.json', JSON.stringify({ document: source.document, annotations: manifest }, null, 2));
        archive.file('notes.md', paperOcrMarkdown({ ...source, pages: source.pages.map((page) => ({ ...page, blocks: page.blocks.filter(confirmedWorkspaceBlock) })) }));
        download(await archive.generateAsync({ type: 'blob', compression: 'DEFLATE' }), `${name}-regions.zip`);
      } else if (format === 'native' || sourceFormat === 'pdf') {
        const records: DocumentAnnotationRecord[] = confirmed.map(({ block, pageNumber: page }) => ({
          id: block.id, documentId: source.document.documentId, sourceHash: source.document.sourceHash,
          target: sourceFormat === 'pptx' ? { kind: 'slide', slide: page, boundingBox: block.bbox } : { kind: 'page', page, boundingBox: block.bbox },
          label: blockLabel(block).slice(0, 120), evidence: block.extractedText.slice(0, 2000), explanation: [block.note, block.latex].filter(Boolean).join('\n').slice(0, 2000),
          note: (block.note ?? '').slice(0, 500), reviewPriority: 'low', status: block.editedByHuman ? 'corrected' : 'auto', color: paperBlockColors[block.type], source: block.source === 'recipe' ? undefined : block.source ?? 'ai',
        }));
        const response = await apiFetch(`/api/documents/${source.document.documentId}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format: 'native-annotated', documentAnnotations: records }) }, settings.apiServerUrl);
        if (!response.ok) throw new Error((await readResponseJson(response)).error || 'Export failed.');
        download(await response.blob(), `${name}-annotated.${format === 'native' ? sourceFormat : 'pdf'}`);
        const skipped = Number(response.headers.get('X-Document-Export-Skipped') ?? 0);
        if (skipped) setNotice(tr({ ja: '{count}件は原文内の位置を特定できず、元形式のコピーには含まれていません。', en: '{count} annotations could not be located in the original and were omitted from the native copy.', 'zh-CN': '{count} 条注释无法定位到原文，未包含在原格式副本中。' }, { count: skipped }));
      } else {
        const [{ PDFDocument, rgb }, { appendPdfTextComment }] = await Promise.all([import('pdf-lib'), import('../pdfAnnotation')]);
        const pdf = await PDFDocument.create(); pdf.setTitle(`${source.document.fileName} — Annotated`); pdf.setAuthor('Astra Annotator');
        for (const docPage of source.document.pages) {
          const page = pdf.addPage([Math.max(1, docPage.width), Math.max(1, docPage.height)]);
          const image = await pdf.embedPng(await rasterPage(docPage.pageNumber)); page.drawImage(image, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
          for (const { block } of confirmed.filter((item) => item.pageNumber === docPage.pageNumber)) {
            const color = paperBlockColors[block.type]; const channels = [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16) / 255);
            const rect = { x: block.bbox.x * page.getWidth(), y: (1 - block.bbox.y - block.bbox.height) * page.getHeight(), width: block.bbox.width * page.getWidth(), height: block.bbox.height * page.getHeight() };
            page.drawRectangle({ ...rect, borderColor: rgb(channels[0], channels[1], channels[2]), borderWidth: 1.4 });
            appendPdfTextComment(page, { id: block.id, label: blockLabel(block), note: block.note, evidence: block.extractedText, explanation: block.latex ?? undefined, status: block.editedByHuman ? 'corrected' : 'auto', rect, color: { red: channels[0], green: channels[1], blue: channels[2] } });
          }
        }
        const bytes = Uint8Array.from(await pdf.save()); download(new Blob([bytes.buffer], { type: 'application/pdf' }), `${name}-annotated.pdf`);
      }
      const drawn = confirmed.filter(({ block }) => block.shape).length; const relations = allBlocks.filter((block) => block.link && confirmedWorkspaceBlock(block)).length;
      setNotice((shown) => [shown, drawn && format !== 'zip' ? tr({ ja: '図形 {count}件は外枠で書き出しました。', en: '{count} shapes were written as boxes.', 'zh-CN': '{count} 个形状已导出为外框。' }, { count: drawn }) : '', relations ? tr({ ja: '関連 {count}件は含まれていません。', en: 'Relations left out: {count}.', 'zh-CN': '未包含 {count} 条关联。' }, { count: relations }) : ''].filter(Boolean).join(' '));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const copyText = async (block: PaperBlock) => { try { await navigator.clipboard.writeText(block.latex || block.extractedText || block.note || ''); setNotice(tr({ ja: 'コピーしました。', en: 'Copied.', 'zh-CN': '已复制。' })); } catch { setNotice(tr({ ja: 'テキストを選択してコピーしてください。', en: 'Select the text to copy it.', 'zh-CN': '请选中文字后复制。' })); } };
  const statusName = (page?: PaperPageResult, number?: number) => busy && operation === 'ai' && number !== undefined && runProgress?.queuedPages.includes(number) ? tr({ ja: '待機中', en: 'Queued', 'zh-CN': '排队中' }) : page?.status === 'running' ? tr({ ja: '解析中', en: 'Running', 'zh-CN': '分析中' }) : page?.status === 'incomplete' ? tr({ ja: '未完了', en: 'Incomplete', 'zh-CN': '未完成' }) : page?.status === 'manual' ? tr({ ja: '手動注釈', en: 'Manual', 'zh-CN': '手动注释' }) : page?.generatedAt ? tr({ ja: '解析済み', en: 'Analyzed', 'zh-CN': '已分析' }) : tr({ ja: '未解析', en: 'Not analyzed', 'zh-CN': '未分析' });
  const pageCountLabel = (count: number) => tr({ ja: '{count}ページ', en: count === 1 ? '{count} page' : '{count} pages', 'zh-CN': '{count} 页' }, { count });
  const providerName = settings.provider === 'codex-app-server' ? 'Codex App Server' : settings.provider === 'azure-openai' ? 'Azure OpenAI' : settings.provider === 'openai-compatible' ? 'Compatible API' : 'OpenAI API';
  // Word-style "next change": one queue across every page, in reading order.
  const reviewQueue = session ? session.pages.flatMap((page) => page.blocks.map((block, index) => ({ pageNumber: page.pageNumber, index, id: block.id, pending: needsReview(block) })).filter((item) => item.pending)) : [];
  const reviewCount = reviewQueue.length;
  const pagePendingCount = reviewQueue.filter((item) => item.pageNumber === pageNumber).length;
  const searching = searchQuery.trim().length > 0;
  const searchMatches = useMemo(() => session ? searchAnnotations(session.pages, searchQuery) : [], [session, searchQuery]);
  const openMatch = (match: { pageNumber: number; block: PaperBlock }) => {
    if (navigationLocked) return;
    if (match.pageNumber !== pageNumber) movePage(match.pageNumber);
    setSearchQuery(''); setFilter('all'); setActiveTool('select'); focusBlock(match.block.id);
  };
  const openRegion = (match: { pageNumber: number; bbox: NormalizedTextBox }) => { if (navigationLocked) return; movePage(match.pageNumber); setActiveTool('select'); setSpot({ pageNumber: match.pageNumber, bbox: match.bbox }); };
  const hasAiResults = allBlocks.some((block) => block.source === 'ai');
  const aiRunning = busy && operation === 'ai';
  const composerOpen = composerPinned || (!hasAiResults && !aiRunning);
  const exportReady = allBlocks.length > 0 && reviewCount === 0 && !composerOpen && !locked;
  const focusBlock = (id: string) => {
    setSelectedId(id);
    setTimeout(() => resultListRef.current?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60);
  };
  const goToNextReview = () => {
    if (!reviewQueue.length || navigationLocked) return;
    const position = pageResult?.blocks.findIndex((block) => block.id === selectedId) ?? -1;
    const next = reviewQueue.find((item) => item.pageNumber > pageNumber || (item.pageNumber === pageNumber && item.index > position)) ?? reviewQueue[0];
    if (next.pageNumber !== pageNumber) movePage(next.pageNumber);
    setFilter('all'); focusBlock(next.id);
  };
  const confirmBlock = (block: PaperBlock) => updateBlock(block.id, { uncertain: false, provisional: false, uncertaintyReason: '' });
  const chooseTool = (tool: ManualTool) => { setActiveTool(tool); setSpot(null); };
  const stepAnnotation = (direction: 1 | -1, add = false) => {
    if (!visibleBlocks.length) return;
    const current = visibleBlocks.findIndex((block) => block.id === chosenIds.at(-1));
    const next = visibleBlocks[current < 0 ? (direction > 0 ? 0 : visibleBlocks.length - 1) : (current + direction + visibleBlocks.length) % visibleBlocks.length];
    if (add) setChosenIds([...chosenIds.filter((id) => id !== next.id), next.id]); else selectBlock(next);
  };
  // Figma-style single-key shortcuts; ignored while typing or while a dialog is open.
  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => undefined);
  shortcutHandler.current = (event) => {
    if (!session || event.defaultPrevented || event.altKey) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]') || document.querySelector('[role="dialog"]')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.metaKey || event.ctrlKey) {
      if (key === 'a' && visibleBlocks.length && activePage) { setChosenIds(visibleBlocks.filter((block) => !hiddenIds.has(block.id)).map((block) => block.id)); event.preventDefault(); return; }
      if (key !== 'z' && key !== 'y') return;
      travel(key === 'y' || event.shiftKey ? 'redo' : 'undo'); event.preventDefault(); return;
    }
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    if (event.shiftKey && nudge && selected && !selected.link && !locked) {
      updateBlock(selected.id, { bbox: moveBox(selected.bbox, nudge[0] * .005, nudge[1] * .005) }); event.preventDefault(); return;
    }
    if (key === 'Escape') {
      if (activeTool !== 'select') chooseTool('select'); else if (spot) setSpot(null); else if (chosenIds.length) setSelectedId(null); else return;
    } else if ((key === 'v' || key === 'r' || key === 'n' || key === 'e' && pageElements.length) && activePage && !locked) chooseTool(key === 'v' ? 'select' : key === 'r' ? 'rectangle' : key === 'n' ? 'note' : 'element');
    else if ((key === 'ArrowLeft' || key === 'PageUp') && !navigationLocked) movePage(pageNumber - 1);
    else if ((key === 'ArrowRight' || key === 'PageDown') && !navigationLocked) movePage(pageNumber + 1);
    else if (key === 'j' || key === 'k') stepAnnotation(key === 'j' ? 1 : -1, event.shiftKey);
    else if ((key === 'Delete' || key === 'Backspace') && selectedIds.length && !locked) { if (selected) deleteBlock(selected.id); else deleteSelected(); }
    else if (key === '/') searchRef.current?.focus();
    else return;
    event.preventDefault();
  };
  useEffect(() => { const listener = (event: KeyboardEvent) => shortcutHandler.current(event); window.addEventListener('keydown', listener); return () => window.removeEventListener('keydown', listener); }, []);

  const tools = [
    { tool: 'select', key: 'V', icon: <MousePointer2 size={15} />, text: tr({ ja: '選択', en: 'Select', 'zh-CN': '选择' }) },
    { tool: 'rectangle', key: 'R', icon: <Square size={15} />, text: tr({ ja: '範囲', en: 'Rectangle', 'zh-CN': '矩形' }) },
    { tool: 'note', key: 'N', icon: <MessageSquareText size={15} />, text: tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' }) },
    { tool: 'element', key: 'E', icon: <TextSelect size={15} />, text: tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' }) },
  ] as const;
  const shapeTools = {
    point: { icon: <CircleDot size={15} />, text: tr({ ja: '点', en: 'Point', 'zh-CN': '点' }), hint: tr({ ja: 'クリックして点を置く', en: 'Click to place a point', 'zh-CN': '点击放置点' }) },
    arrow: { icon: <MoveUpRight size={15} />, text: tr({ ja: '矢印', en: 'Arrow', 'zh-CN': '箭头' }), hint: tr({ ja: 'ドラッグして矢印を引く', en: 'Drag to draw an arrow', 'zh-CN': '拖动绘制箭头' }) },
    polyline: { icon: <Spline size={15} />, text: tr({ ja: '折れ線', en: 'Line', 'zh-CN': '折线' }), hint: tr({ ja: 'クリックで点を足し、Enterで完了', en: 'Click to add points, Enter to finish', 'zh-CN': '点击添加点，按 Enter 完成' }) },
    polygon: { icon: <Pentagon size={15} />, text: tr({ ja: '多角形', en: 'Polygon', 'zh-CN': '多边形' }), hint: tr({ ja: 'クリックで点を足し、Enterで完了', en: 'Click to add points, Enter to finish', 'zh-CN': '点击添加点，按 Enter 完成' }) },
    freehand: { icon: <PenLine size={15} />, text: tr({ ja: '手描き', en: 'Freehand', 'zh-CN': '手绘' }), hint: tr({ ja: 'ドラッグして線を描く', en: 'Drag to draw a line', 'zh-CN': '拖动绘制线条' }) },
    highlight: { icon: <Highlighter size={15} />, text: tr({ ja: 'ハイライト', en: 'Highlight', 'zh-CN': '高亮' }), hint: tr({ ja: 'ドラッグして文字に印を付ける', en: 'Drag over the text to mark', 'zh-CN': '拖动以标记文字' }) },
    relation: { icon: <Link2 size={15} />, text: tr({ ja: '関連', en: 'Relation', 'zh-CN': '关联' }), hint: tr({ ja: 'つなぐ注釈を2つ選ぶ', en: 'Choose two annotations to join', 'zh-CN': '选择要连接的两条注释' }) },
  };
  const markTools = [...shapeKinds, 'relation'] as const;
  const activeShape = markTools.find((kind) => kind === activeTool);
  const pageElements = elements.get(pageNumber) ?? noElements;
  const capabilities = session ? documentCapabilities(session.document) : null;
  const readText = session?.document.pages.every((page) => elements.has(page.pageNumber)) ? [...elements.values()].some((page) => page.length > 0) : null;
  const runStatus = operation === 'ai' && runProgress ? (() => {
    const finished = runProgress.completedPages.length + runProgress.failedPages.length + runProgress.cancelledPages.length;
    const percent = runProgress.total ? Math.round((finished / runProgress.total) * 100) : 0;
    const troubled = runProgress.failedPages.length > 0 || runProgress.cancelledPages.length > 0;
    return <div className={`ocr-run-status ocr-parallel-status${busy ? ' is-running' : troubled ? ' is-troubled' : ' is-done'}`} role="status">
      <div className="ocr-run-status-head">
        {busy ? <LoaderCircle className="spin" size={15} /> : troubled ? <CircleAlert size={15} /> : <CircleCheck size={15} />}
        <strong>{busy ? tr({ ja: '{active}ページを同時処理中', en: runProgress.activePages.length === 1 ? '{active} page processing' : '{active} pages processing', 'zh-CN': '正在并行处理 {active} 页' }, { active: runProgress.activePages.length }) : troubled ? tr({ ja: '実行は一部未完了です', en: 'Run incomplete', 'zh-CN': '运行尚未全部完成' }) : tr({ ja: '実行完了', en: 'Run complete', 'zh-CN': '运行完成' })}</strong>
        {busy && <button className="ocr-stop" onClick={() => { stopRef.current = true; abortRef.current?.abort(); }}><StopCircle size={14} />{tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}</button>}
      </div>
      <div className="ocr-progress" aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>
      <span className="ocr-run-detail">{tr({ ja: '完了 {done}/{total} · 失敗 {failed} · 停止 {cancelled} · {seconds}秒', en: '{done}/{total} complete · {failed} failed · {cancelled} stopped · {seconds}s', 'zh-CN': '已完成 {done}/{total} · 失败 {failed} · 停止 {cancelled} · {seconds} 秒' }, { done: runProgress.completedPages.length, total: runProgress.total, failed: runProgress.failedPages.length, cancelled: runProgress.cancelledPages.length, seconds: elapsedSeconds })}</span>
      {busy && latestActivity && <span className="ocr-live-activity" aria-live="polite">P.{latestActivity.pageNumber} · {latestActivity.message}</span>}
      {(runProgress.activePages.length > 0 || runProgress.failedPages.length > 0) && <div className="ocr-active-pages">{runProgress.activePages.map((number) => <button key={number} aria-pressed={number === pageNumber} onClick={() => movePage(number)}>{tr({ ja: 'ページ{page}', en: 'Page {page}', 'zh-CN': '第 {page} 页' }, { page: session ? sourceNumber(session, number) : number })}</button>)}{runProgress.failedPages.map((number) => <button className="is-failed" key={number} onClick={() => movePage(number)}>{tr({ ja: '未完了 · ページ{page}', en: 'Incomplete · page {page}', 'zh-CN': '未完成 · 第 {page} 页' }, { page: session ? sourceNumber(session, number) : number })}</button>)}</div>}
    </div>;
  })() : null;

  const openItemCount = sessions.length + videos.length;
  const fileList = openItemCount > 1 ? <div className="ocr-file-list" aria-label={tr({ ja: '開いているファイル', en: 'Open files', 'zh-CN': '已打开的文件' })}>
    {sessions.map((item) => { const current = !activeVideo && item.document.documentId === activeId; return <button key={item.document.documentId} className={current ? 'is-selected' : ''} aria-current={current ? 'true' : undefined} disabled={locked} onClick={() => { setActiveVideoId(null); setActiveId(item.document.documentId); setPageNumber(1); setSelectedId(null); setFilter('all'); setZoom(1); setActivities([]); setError(''); setRunProgress(null); setComposerPinned(false); }}><FileText size={14} /><span title={item.document.fileName}>{item.document.fileName}</span></button>; })}
    {videos.map((item) => { const current = item.id === activeVideoId; return <button key={item.id} className={current ? 'is-selected' : ''} aria-current={current ? 'true' : undefined} disabled={locked} onClick={() => { setActiveVideoId(item.id); setError(''); }}><Film size={14} /><span title={item.fileName}>{item.fileName}</span></button>; })}
  </div> : null;

  return <div className={`ocr-shell ocr-doc-dropzone${dragging ? ' is-dragging' : ''}`} data-testid="paper-ocr-workspace"
    onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); dragDepth.current++; setDragging(true); } }}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={dropFiles}>
    <header className="ocr-topbar">
      <div className="ocr-brand">
        {onBack && <button className="ocr-icon-button" onClick={onBack} disabled={locked} aria-label={tr({ ja: '戻る', en: 'Back', 'zh-CN': '返回' })}><ArrowLeft size={18} /></button>}
        <span className="brand-mark"><ScanLine size={16} /></span><strong>Astra Annotator</strong>
        {(session || activeVideo) && <><span className="ocr-brand-divider" aria-hidden="true">/</span><span className="ocr-breadcrumb" title={activeVideo?.fileName ?? session?.document.fileName}>{activeVideo?.fileName ?? session?.document.fileName}</span></>}
      </div>
      <div className="ocr-header-actions">
        <a className="ocr-github-link" href={REPOSITORY_URL} target="_blank" rel="noreferrer" aria-label={tr({ ja: 'GitHubでソースコードを見る', en: 'View source on GitHub', 'zh-CN': '在GitHub查看源代码' })}><GitFork size={15} /><span>GitHub</span></a>
        <span className="ocr-model" title={providerName}><Sparkles size={13} />{modelLabel}</span>
        <label className="ocr-language"><Globe2 size={15} /><select aria-label="Language" value={language} onChange={(event) => setLanguage(event.target.value as typeof language)}>{languages.map((item) => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
        {onOpenSettings && <button className="ocr-icon-button" onClick={onOpenSettings} disabled={locked} aria-label={tr({ ja: '接続設定', en: 'Connection settings', 'zh-CN': '连接设置' })} title={tr({ ja: '接続設定', en: 'Connection settings', 'zh-CN': '连接设置' })}><Settings2 size={17} /></button>}
        {activeVideo ? <div className="vid-header-slot" ref={setHeaderSlot} /> : <div className="ocr-export-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setExportOpen(false); }} onKeyDown={(event) => { if (event.key === 'Escape') setExportOpen(false); }}>
          <button className={`ocr-button${exportReady ? ' ocr-dark' : ''}`} disabled={!allBlocks.length || locked} onClick={() => setExportOpen(!exportOpen)} aria-haspopup="menu" aria-expanded={exportOpen}><Download size={15} />{tr({ ja: '書き出す', en: 'Export', 'zh-CN': '导出' })}<ChevronDown size={13} /></button>
          {exportOpen && <div className="ocr-export-menu" role="menu">
            <div role="group" aria-label={tr({ ja: '確定した注釈', en: 'Confirmed annotations', 'zh-CN': '已确认的注释' })}>
              <div className="ocr-export-group" aria-hidden="true"><span>{tr({ ja: '確定した注釈', en: 'Confirmed annotations', 'zh-CN': '已确认的注释' })}</span><b>{confirmedCount}</b></div>
              {reviewCount > 0 && <p className="ocr-export-caveat" aria-hidden="true"><CircleAlert size={12} />{tr({ ja: '要確認の{count}件は含まれません', en: '{count} awaiting review are left out', 'zh-CN': '不含待审核的 {count} 条' }, { count: reviewCount })}</p>}
              <button role="menuitem" disabled={!confirmedCount} onClick={() => void exportResult('pdf')}>{tr({ ja: '注釈付きPDF', en: 'Annotated PDF', 'zh-CN': '带注释的 PDF' })}</button>
              {!usesBrowserRuntime(settings.apiServerUrl) && (sourceFormat === 'docx' || sourceFormat === 'pptx') && <button role="menuitem" disabled={!confirmedCount} onClick={() => void exportResult('native')}>{sourceFormat === 'docx' ? tr({ ja: 'コメント付きWord', en: 'Word with comments', 'zh-CN': '带批注的 Word' }) : tr({ ja: '注釈付きPowerPoint', en: 'Annotated PowerPoint', 'zh-CN': '带注释的 PowerPoint' })}</button>}
              <button role="menuitem" disabled={!confirmedCount} onClick={() => void exportResult('zip')}>{tr({ ja: '確定領域PNG + ノート（ZIP）', en: 'Confirmed PNG regions + notes (ZIP)', 'zh-CN': '确认区域 PNG + 笔记（ZIP）' })}</button>
            </div>
            <div role="group" aria-label={tr({ ja: 'すべての注釈', en: 'All annotations', 'zh-CN': '全部注释' })}>
              <div className="ocr-export-group" aria-hidden="true"><span>{tr({ ja: 'すべての注釈', en: 'All annotations', 'zh-CN': '全部注释' })}</span><b>{allBlocks.length}</b></div>
              <button role="menuitem" onClick={() => void exportResult('md')}>{tr({ ja: '抜粋とノート（Markdown）', en: 'Excerpts and notes (Markdown)', 'zh-CN': '摘录与笔记（Markdown）' })}</button>
              <button role="menuitem" onClick={() => void exportResult('json')}>JSON</button><button role="menuitem" onClick={() => void exportResult('csv')}>CSV</button>
              <button role="menuitem" data-testid="open-dataset" onClick={() => { setExportOpen(false); setDatasetOpen(true); }}>{tr({ ja: '学習データ（COCO・YOLO）…', en: 'Training data (COCO, YOLO)…', 'zh-CN': '训练数据（COCO、YOLO）…' })}</button>
            </div>
          </div>}
        </div>}
      </div>
    </header>
    {sessions.filter((item) => agentShares[item.document.documentId]).map((item) => <AgentSync key={item.document.documentId} session={item} apiServerUrl={settings.apiServerUrl} onChanges={applyFromAgent} onState={updateAgentShare} onEnded={(id, reason) => toggleAgentShare(id, false, reason)} />)}
    <input ref={fileRef} className="visually-hidden" data-testid="document-file-input" type="file" multiple accept={acceptFiles} onChange={(event) => void openFiles(Array.from(event.target.files ?? []))} />
    <div className={`ocr-workspace${session || activeVideo ? '' : ' is-empty'}`}>
      {activeVideo && <VideoWorkspace session={activeVideo} settings={settings} apiKey={apiKey} headerSlot={headerSlot} sidebarList={fileList} onUpdate={updateVideo} onOpenFile={() => fileRef.current?.click()} onOpenSettings={onOpenSettings} onUsage={onUsage} onBusyChange={setVideoBusy}
        onSampleReference={() => createSampleClip({ operators: ['veteran', 'veteran', 'veteran'], seed: 11 }).track} />}
      {session && <aside className="ocr-documents" aria-label={tr({ ja: '文書とページ', en: 'Document and pages', 'zh-CN': '文档与页面' })}>
        <div className="ocr-doc-head">
          <h1 title={session.document.fileName}>{session.document.fileName}</h1>
          <p className="ocr-file-meta">{session.document.fileType.toUpperCase()} · {pageCountLabel(session.document.pageCount)}{session.paper.sourceUrl && <> · <a className="ocr-source" href={session.paper.sourceUrl} target="_blank" rel="noreferrer">{tr({ ja: '原文', en: 'Source', 'zh-CN': '原文' })}<ExternalLink size={11} /></a></>}</p>
          {capabilities && <details className="ocr-capabilities"><summary>{tr({ ja: 'この表示について', en: 'About this view', 'zh-CN': '关于此显示' })}</summary><dl data-testid="document-capabilities">
            <dt>{tr({ ja: '配置', en: 'Layout', 'zh-CN': '版式' })}</dt><dd>{{ original: tr({ ja: '元のまま', en: 'Original', 'zh-CN': '原样' }), reflowed: tr({ ja: '組み直し', en: 'Reflowed', 'zh-CN': '重新排版' }), picture: tr({ ja: '画像', en: 'Picture', 'zh-CN': '图片' }) }[capabilities.layout]}</dd>
            <dt>{tr({ ja: '元の要素', en: 'Source', 'zh-CN': '源元素' })}</dt><dd>{readText === false || capabilities.elements === 'none' ? tr({ ja: '位置のみ', en: 'Position only', 'zh-CN': '仅位置' }) : capabilities.elements === 'ids' ? tr({ ja: '文字とID', en: 'Text and IDs', 'zh-CN': '文字和 ID' }) : tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' })}</dd>
            <dt>{tr({ ja: '動き', en: 'Motion', 'zh-CN': '动态' })}</dt><dd>{tr({ ja: '静止', en: 'Still', 'zh-CN': '静止' })}</dd>
          </dl></details>}
        </div>
        {fileList}
        <button className="ocr-button ocr-open-file" onClick={() => fileRef.current?.click()} disabled={locked}><Upload size={14} />{tr({ ja: '文書を開く', en: 'Open document', 'zh-CN': '打开文档' })}</button>
        {!usesBrowserRuntime(settings.apiServerUrl) && <AgentShare key={session.document.documentId} state={agentShares[session.document.documentId]} error={agentShareError} onToggle={(shared) => toggleAgentShare(session.document.documentId, shared)} />}
        <div className="ocr-page-list">{session.document.pages.map((page) => {
          const result = session.pages.find((item) => item.pageNumber === page.pageNumber);
          const pending = result?.blocks.filter(needsReview).length ?? 0;
          const state = busy && operation === 'ai' && runProgress?.queuedPages.includes(page.pageNumber) ? 'queued' : result?.status ?? 'unprocessed';
          return <button className={`ocr-thumbnail${page.pageNumber === pageNumber ? ' is-selected' : ''}`} key={page.pageNumber} disabled={navigationLocked} onClick={() => movePage(page.pageNumber)} aria-label={`${tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页面' })} ${sourceNumber(session, page.pageNumber)} · ${statusName(result, page.pageNumber)}`} aria-current={page.pageNumber === pageNumber ? 'page' : undefined}>
            <span className="ocr-thumbnail-image">{previewUrls[page.pageNumber] ? <img src={previewUrls[page.pageNumber]} alt="" /> : <FileText size={22} />}</span>
            <span className="ocr-thumbnail-meta" aria-hidden="true"><b>{sourceNumber(session, page.pageNumber)}</b>
              {(state === 'running' || state === 'queued' || state === 'incomplete') && <span className={`ocr-page-status is-${state}`}>{state === 'running' && <LoaderCircle className="spin" size={11} />}{statusName(result, page.pageNumber)}</span>}
              <span className="ocr-thumbnail-counts" title={`${tr({ ja: '要確認', en: 'To review', 'zh-CN': '待审核' })} ${pending} · ${tr({ ja: '注釈', en: 'Annotations', 'zh-CN': '注释' })} ${result?.blocks.length ?? 0}`}>{pending > 0 && <span className="ocr-pending-count">{pending}</span>}{(result?.blocks.length ?? 0) > 0 && <span className="ocr-block-count">{result!.blocks.length}</span>}{state === 'complete' && !pending && <Check size={12} />}</span>
            </span>
          </button>;
        })}</div>
        <div className="ocr-source-note"><button onClick={() => void loadDemo()} disabled={locked} data-testid="load-paper-demo">{tr({ ja: '論文デモを開く', en: 'Open the paper demo', 'zh-CN': '打开论文演示' })}</button>{session.paper.license && <small>{session.paper.license}</small>}</div>
      </aside>}
      {!activeVideo && <main className="ocr-viewer">
        {session && <div className="ocr-viewer-toolbar">
          <div className="ocr-manual-toolbar" role="toolbar" aria-label={tr({ ja: '手動注釈ツール', en: 'Manual annotation tools', 'zh-CN': '手动注释工具' })}>
            {tools.map(({ tool, key, icon, text }) => <button key={tool} disabled={!activePage || locked || tool === 'element' && !pageElements.length} className={activeTool === tool ? 'is-active' : ''} aria-pressed={activeTool === tool} title={`${text} (${key})`} onClick={() => chooseTool(tool)}>{icon}<span>{text}</span></button>)}
            <ActionMenu disabled={!activePage || locked} active={Boolean(activeShape)} label={tr({ ja: '図形', en: 'Shapes', 'zh-CN': '形状' })} icon={<>{activeShape ? shapeTools[activeShape].icon : <Shapes size={15} />}<ChevronDown size={12} /></>}>
              {markTools.map((kind) => <button key={kind} role="menuitemradio" disabled={kind === 'relation' && (pageResult?.blocks.filter((block) => !block.link).length ?? 0) < 2} aria-checked={activeTool === kind} onClick={() => chooseTool(kind)}>{shapeTools[kind].icon}{shapeTools[kind].text}</button>)}
            </ActionMenu>
            {selected && !selected.link && <><i aria-hidden="true" /><button disabled={locked || !confirmedWorkspaceBlock(selected)} onClick={() => void cropBlock(selected)} title={tr({ ja: '選択した範囲をPNGで保存', en: 'Save the selected region as PNG', 'zh-CN': '将所选区域保存为 PNG' })}><Download size={14} /><span>PNG</span></button></>}
          </div>
          <div className="ocr-pager">
            <button disabled={pageNumber <= 1 || navigationLocked} onClick={() => movePage(pageNumber - 1)} aria-label={tr({ ja: '前のページ', en: 'Previous page', 'zh-CN': '上一页' })} title="←"><ChevronLeft size={16} /></button>
            <span><b>{pageNumber}</b> / {session.document.pageCount}{sourcePage !== pageNumber && <small> · p.{sourcePage}</small>}</span>
            <button disabled={pageNumber >= session.document.pageCount || navigationLocked} onClick={() => movePage(pageNumber + 1)} aria-label={tr({ ja: '次のページ', en: 'Next page', 'zh-CN': '下一页' })} title="→"><ChevronRight size={16} /></button>
          </div>
          <div className="ocr-view-controls">
            <ActionMenu active={!annotationLayers.some((layer) => hiddenLayers.has(layer))} label={tr({ ja: '表示の切り替え', en: 'Show or hide', 'zh-CN': '显示或隐藏' })} icon={annotationLayers.every((layer) => hiddenLayers.has(layer)) ? <EyeOff size={15} /> : <Eye size={15} />}>
              {(['source', ...annotationLayers] as const).map((layer) => { const on = !hiddenLayers.has(layer); const count = layer === 'source' ? pageElements.length : pageResult?.blocks.filter((block) => layerOf(block) === layer).length ?? 0; return <button key={layer} role="menuitemcheckbox" aria-checked={on} data-stay disabled={layer === 'source' && !count} onClick={() => setHiddenLayers(new Set(on ? [...hiddenLayers, layer] : [...hiddenLayers].filter((item) => item !== layer)))}><Check size={14} style={{ visibility: on ? 'visible' : 'hidden' }} />{layerIcons[layer]}{layerNames[layer][language]}<small>{count}</small></button>; })}
            </ActionMenu>
            <i aria-hidden="true" />
            <button onClick={() => setZoom(Math.max(.6, zoom - .2))} aria-label={tr({ ja: '縮小', en: 'Zoom out', 'zh-CN': '缩小' })}><ZoomOut size={15} /></button>
            <span className="ocr-zoom-value">{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom(Math.min(3, zoom + .2))} aria-label={tr({ ja: '拡大', en: 'Zoom in', 'zh-CN': '放大' })}><ZoomIn size={15} /></button>
            <button className={fitMode === 'width' && zoom === 1 ? 'is-active' : ''} aria-pressed={fitMode === 'width' && zoom === 1} onClick={() => setFitMode('width')} aria-label={tr({ ja: '幅に合わせる', en: 'Fit width', 'zh-CN': '适合宽度' })} title={tr({ ja: '幅に合わせる', en: 'Fit width', 'zh-CN': '适合宽度' })}><MoveHorizontal size={15} /></button>
            <button className={fitMode === 'page' && zoom === 1 ? 'is-active' : ''} aria-pressed={fitMode === 'page' && zoom === 1} onClick={() => setFitMode('page')} aria-label={tr({ ja: 'ページ全体', en: 'Fit page', 'zh-CN': '适合页面' })} title={tr({ ja: 'ページ全体', en: 'Fit page', 'zh-CN': '适合页面' })}><Maximize2 size={15} /></button>
          </div>
        </div>}
        {session && activeTool !== 'select' && <div className="ocr-draw-hint" role="status">{activeShape ? shapeTools[activeShape].hint : activeTool === 'element' ? tr({ ja: 'クリックかドラッグで文字を選ぶ（Shiftで追加）', en: 'Click or drag over text (Shift adds more)', 'zh-CN': '点击或拖动选择文字（Shift 可追加）' }) : activeTool === 'note' ? tr({ ja: 'クリックしてメモを置く', en: 'Click to place a note', 'zh-CN': '点击放置备注' }) : tr({ ja: 'ドラッグして範囲を囲む', en: 'Drag to mark a region', 'zh-CN': '拖动以框选区域' })}<kbd>Esc</kbd></div>}
        <div className="ocr-page-viewport">
          {loading ? <div className="ocr-loading"><LoaderCircle className="spin" size={25} />{tr({ ja: '文書を開いています', en: 'Opening document', 'zh-CN': '正在打开文档' })}</div> : !session ? <div className="ocr-welcome">
            <img src={assetUrl('/images/document-sculpture.png')} alt="" />
            <h1>{tr({ ja: '必要な情報を、ひとことから。', en: 'Your documents. Your direction.', 'zh-CN': '你的文档，由你定义。' })}</h1>
            <p>{tr({ ja: '文書を開いて、探したいことを書くだけ。自分で範囲を囲んでメモを残すこともできます。', en: 'Open a document and say what you need. Or mark a region yourself, add a label, and leave a note.', 'zh-CN': '打开文档，说出你的需求。也可以手动框选区域、添加标签和备注。' })}</p>
            <div className="ocr-welcome-drop">
              <div className="ocr-welcome-actions"><button className="ocr-button ocr-dark" onClick={() => fileRef.current?.click()}><Upload size={15} />{tr({ ja: '文書を開く', en: 'Open document', 'zh-CN': '打开文档' })}</button><button className="ocr-button" onClick={() => void loadDemo()} data-testid="load-paper-demo">{tr({ ja: '論文デモを見る', en: 'Explore a paper', 'zh-CN': '查看论文演示' })}</button><button className="ocr-button" onClick={loadVideoDemo} data-testid="load-video-demo"><Film size={15} />{tr({ ja: '動画のサンプルを見る', en: 'Try a video sample', 'zh-CN': '查看视频示例' })}</button></div>
              <small>{tr({ ja: 'ここにドロップしても開けます', en: 'or drop files here', 'zh-CN': '也可以拖放到这里' })} · PDF, Word, PowerPoint, Excel, PNG, JPEG, WebP, TIFF, MP4, WebM, MOV</small>
            </div>
            <a className="ocr-welcome-source" href={REPOSITORY_URL} target="_blank" rel="noreferrer"><GitFork size={13} /><span>github.com/ryusui-hiro/DocumentAnnotationAgent</span><ExternalLink size={11} /></a>
          </div> : activePage && previewUrls[pageNumber] ? <PageSurface key={`${session.document.documentId}:${pageNumber}`} image={previewUrls[pageNumber]!} alt={`${session.document.fileName} — ${tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页面' })} ${sourcePage}`} width={activePage.width} height={activePage.height}
            blocks={visibleBlocks} hiddenIds={hiddenIds} showElements={!hiddenLayers.has('source')} selectedId={selectedId} selectedIds={selectedIds} hoveredId={hoveredId} tool={activeTool} editable={!locked} zoom={zoom} fit={fitMode} language={language}
            onSelect={selectBlock} onSelectMany={(ids, add) => { setChosenIds(add ? [...new Set([...selectedIds, ...ids])] : ids); setSpot(null); }} onHover={setHoveredId} onDrawStart={() => { setSelectedId(null); reveal('manual'); }} onCreate={createBlock} onRelate={relate} onMove={(id, bbox) => updateBlock(id, { bbox })} elements={pageElements} onPick={(chosen) => createBlock(unionBox(chosen.map((element) => element.boundingBox)), undefined, chosen.map((element) => element.text).join('\n'))} spot={spot?.pageNumber === pageNumber ? spot.bbox : null} /> : <div className="ocr-loading">{previewErrors[pageNumber] ? <><FileText size={25} /><span>{previewErrors[pageNumber]}</span></> : <><LoaderCircle className="spin" size={25} /><span>{tr({ ja: 'ページを準備しています', en: 'Preparing page', 'zh-CN': '正在准备页面' })}</span></>}</div>}
        </div>
      </main>}
      {session && <aside className="ocr-inspector" aria-label={tr({ ja: '指示と注釈', en: 'Instruction and annotations', 'zh-CN': '指令与注释' })}>
        {composerOpen ? <section className="ocr-instruction">
          <div className="ocr-inspector-heading"><h2>{tr({ ja: '何を見つけますか？', en: 'What do you need?', 'zh-CN': '你想找到什么？' })}</h2>{hasAiResults && !locked && <button className="ocr-text-button" onClick={() => setComposerPinned(false)}>{tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}</button>}</div>
          <label className="visually-hidden" htmlFor="ocr-instruction">{tr({ ja: '指示', en: 'Instruction', 'zh-CN': '指令' })}</label>
          <textarea id="ocr-instruction" value={instruction} maxLength={4000} disabled={locked} onChange={(event) => setInstruction(event.target.value)} placeholder={tr({ ja: '例：期限と金額を囲み、確認事項をメモして', en: 'For example: mark deadlines and amounts, and note anything to check.', 'zh-CN': '例如：标出截止日期和金额，并注明需要检查的事项。' })} />
          <details className="ocr-label-rules">
            <summary><span>{tr({ ja: 'ラベルを指定 · 任意', en: 'Labels · optional', 'zh-CN': '标签 · 可选' })}</span>{preparedLabelRules.rules.length > 0 && <small>{preparedLabelRules.rules.length}</small>}</summary>
            {labelRuleDrafts.map((rule, index) => <div className="ocr-label-rule" key={rule.id}>
              <label>{tr({ ja: '名前', en: 'Name', 'zh-CN': '名称' })}<input className="ocr-label-rule-name" data-testid="label-rule-name" aria-label={tr({ ja: 'ラベル名 {index}', en: 'Label name {index}', 'zh-CN': '标签名称 {index}' }, { index: index + 1 })} value={rule.name} maxLength={humanLabelRuleLimits.name} disabled={locked} onChange={(event) => setLabelRuleDrafts((items) => items.map((item) => item.id === rule.id ? { ...item, name: event.target.value } : item))} /></label>
              <label>{tr({ ja: '定義', en: 'Definition', 'zh-CN': '定义' })}<textarea className="ocr-label-rule-definition" data-testid="label-rule-definition" aria-label={tr({ ja: 'ラベル定義 {index}', en: 'Label definition {index}', 'zh-CN': '标签定义 {index}' }, { index: index + 1 })} value={rule.description} maxLength={humanLabelRuleLimits.description} disabled={locked} onChange={(event) => setLabelRuleDrafts((items) => items.map((item) => item.id === rule.id ? { ...item, description: event.target.value } : item))} /></label>
              <button className="ocr-remove-label" disabled={locked} aria-label={tr({ ja: 'ラベル {index} を削除', en: 'Remove label {index}', 'zh-CN': '删除标签 {index}' }, { index: index + 1 })} onClick={() => setLabelRuleDrafts((items) => items.filter((item) => item.id !== rule.id))}><Trash2 size={13} /></button>
            </div>)}
            {preparedLabelRules.issue && <p className="ocr-label-rule-error" role="alert">{tr(labelRuleIssueMessages[preparedLabelRules.issue])}</p>}
            {!labelRuleDrafts.length && discoveredLabels.length > 0 && <div className="ocr-discovered-labels" role="group" aria-label={tr({ ja: 'AIが付けたラベル', en: 'Labels the AI used', 'zh-CN': 'AI 使用的标签' })}>{discoveredLabels.slice(0, 12).map((label) => <button key={label} disabled={locked || labelRuleDrafts.length >= humanLabelRuleLimits.count} onClick={() => setLabelRuleDrafts((items) => [...items, { id: crypto.randomUUID(), name: label, description: '' }])}>+ {label}</button>)}</div>}
            <button className="ocr-add-label" disabled={locked || labelRuleDrafts.length >= humanLabelRuleLimits.count} onClick={() => setLabelRuleDrafts((items) => [...items, { id: crypto.randomUUID(), name: '', description: '' }])}>+ {tr({ ja: 'ラベルを追加', en: 'Add label', 'zh-CN': '添加标签' })}</button>
            <div className="ocr-recipe-row">
              <button className="ocr-text-button" data-testid="save-recipe" disabled={!instruction.trim() || Boolean(preparedLabelRules.issue)} onClick={() => {
                saveRecipeFile(nextRevision(createRecipe({ name: checkRecipe?.name ?? session.document.fileName.replace(/\.[^.]+$/, ''), instruction, labels: preparedLabelRules.rules, checks: checkRecipe?.checks }), recipeFile));
                setRecipeMessage({ tone: 'ok', text: tr({ ja: '指示とラベルをレシピとして保存しました', en: 'Saved the instruction and labels as a recipe.', 'zh-CN': '已将指令和标签保存为配方' }) });
              }}><Download size={12} />{tr({ ja: 'レシピとして保存', en: 'Save as recipe', 'zh-CN': '保存为配方' })}</button>
              <button className="ocr-text-button" data-testid="open-recipe" disabled={locked} onClick={() => recipeFileRef.current?.click()}><Upload size={12} />{tr({ ja: 'レシピを読み込む', en: 'Open recipe', 'zh-CN': '打开配方' })}</button>
              <input ref={recipeFileRef} className="visually-hidden" data-testid="recipe-file-input" type="file" accept=".json,application/json" onChange={(event) => {
                const file = event.target.files?.[0]; event.target.value = '';
                if (!file) return;
                void file.text().then((text) => {
                  const recipe = parseRecipe(text);
                  loadRecipe(recipe); if (recipe.checks) setChecksOpen(true);
                  setRecipeMessage({ tone: 'ok', text: tr({ ja: '「{name}」の指示とラベルを読み込みました', en: 'Loaded the instruction and labels from “{name}”.', 'zh-CN': '已载入“{name}”的指令和标签' }, { name: recipe.name || file.name }) });
                }).catch((error: unknown) => setRecipeMessage({ tone: 'error', text: error instanceof Error ? error.message : String(error) }));
              }} />
            </div>
            {recipeMessage && <p className={recipeMessage.tone === 'error' ? 'ocr-label-rule-error' : 'ocr-recipe-note'} role={recipeMessage.tone === 'error' ? 'alert' : 'status'}>{recipeMessage.text}</p>}
          </details>
          <div className="ocr-run-row">
            <span className="ocr-run-scope">{providerName} · {pageCountLabel(session.document.pageCount)}</span>
            <button className={`ocr-button${composerOpen ? ' ocr-dark' : ''}`} data-testid="run-document" disabled={locked || !instruction.trim() || Boolean(preparedLabelRules.issue)} onClick={() => void runIntent()}>{aiRunning ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}{hasAiResults ? tr({ ja: 'もう一度実行', en: 'Run again', 'zh-CN': '重新运行' }) : tr({ ja: '実行', en: 'Run', 'zh-CN': '运行' })}</button>
          </div>
        </section> : <section className="ocr-instruction-summary">
          <p title={instruction}>{instruction}</p>
          <button className="ocr-button ocr-compact" disabled={locked} onClick={() => setComposerPinned(true)}><Pencil size={13} />{tr({ ja: '指示を編集', en: 'Edit instruction', 'zh-CN': '编辑指令' })}</button>
        </section>}
        {runStatus}
        {pageResult?.status === 'incomplete' && <div className="ocr-incomplete-note" role="status"><strong>{tr({ ja: 'このページは未完了です', en: 'This page is incomplete', 'zh-CN': '此页尚未完成' })}</strong><p>{pageResult.error}</p></div>}
        <section className="ocr-review">
          {reviewCount > 0 ? <div className="ocr-review-bar"><span><CircleAlert size={15} />{tr({ ja: '要確認', en: 'To review', 'zh-CN': '待审核' })}<b>{reviewCount}</b></span><span className="ocr-review-actions">{pagePendingCount > 0 && <button className="ocr-button" disabled={locked} onClick={() => confirmPage()} title={tr({ ja: 'このページで要確認の注釈をまとめて確定します（元に戻せます）', en: 'Confirm every annotation on this page that needs review (you can undo)', 'zh-CN': '一次确认本页所有待审核的注释（可撤销）' })}><Check size={14} />{tr({ ja: 'このページを確定 ({count})', en: 'Confirm page ({count})', 'zh-CN': '确认本页 ({count})' }, { count: pagePendingCount })}</button>}<button className={`ocr-button${composerOpen ? '' : ' ocr-dark'}`} disabled={navigationLocked} onClick={goToNextReview}>{tr({ ja: '次の要確認へ', en: 'Next to review', 'zh-CN': '下一条待审核' })}<ArrowRight size={14} /></button></span></div>
            : allBlocks.length > 0 && <div className="ocr-review-bar is-done"><span><CircleCheck size={15} />{tr({ ja: 'すべて確定', en: 'All confirmed', 'zh-CN': '全部已确认' })}<b>{confirmedCount}</b></span></div>}
          <div className="ocr-results-heading"><h3>{tr({ ja: '注釈', en: 'Annotations', 'zh-CN': '注释' })}<span>{searching ? searchMatches.length : pageResult?.blocks.length ?? 0}</span></h3><small>{searching ? tr({ ja: '文書全体', en: 'Whole document', 'zh-CN': '整个文档' }) : tr({ ja: 'このページ', en: 'This page', 'zh-CN': '本页' })}</small><button className="ocr-text-button" data-testid="open-checks" disabled={locked} onClick={() => setChecksOpen(true)}>{tr({ ja: 'チェック手順', en: 'Check steps', 'zh-CN': '检查步骤' })}</button><ActionMenu className="is-end" disabled={locked} label={tr({ ja: 'その他の操作', en: 'More actions', 'zh-CN': '更多操作' })} icon={<MoreHorizontal size={16} />}>
            <button role="menuitem" disabled={!stack.done.length} onClick={() => travel('undo')}><Undo2 size={14} />{tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })}<small>{shortcut('Z')}</small></button>
            <button role="menuitem" disabled={!stack.undone.length} onClick={() => travel('redo')}><Redo2 size={14} />{tr({ ja: 'やり直す', en: 'Redo', 'zh-CN': '重做' })}<small>{shortcut('Z', true)}</small></button>
            {duplicates.length > 0 && <button role="menuitem" onClick={() => merge(duplicates)}><Merge size={14} />{tr({ ja: '重複を統合', en: 'Merge duplicates', 'zh-CN': '合并重复项' })}<small>{duplicates.length}</small></button>}
            <button role="menuitem" onClick={() => annotationFileRef.current?.click()}><FolderInput size={14} />{tr({ ja: '注釈を読み込む', en: 'Load annotations', 'zh-CN': '载入注释' })}</button>
          </ActionMenu><input ref={annotationFileRef} className="visually-hidden" data-testid="annotation-file-input" type="file" accept=".json,.jsonl" aria-label={tr({ ja: '注釈ファイル', en: 'Annotation file', 'zh-CN': '注释文件' })} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void openAnnotations(file); }} /></div>
          {(allBlocks.length > 0 || readText) && <div className="ocr-search"><Search size={14} aria-hidden="true" /><input ref={searchRef} type="search" value={searchQuery} placeholder={tr({ ja: '注釈と本文を検索', en: 'Search annotations and text', 'zh-CN': '搜索注释和正文' })} aria-label={tr({ ja: '注釈と本文を検索', en: 'Search annotations and text', 'zh-CN': '搜索注释和正文' })} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && searchMatches[0]) { event.preventDefault(); openMatch(searchMatches[0]); } else if (event.key === 'Enter') event.currentTarget.closest('.ocr-review')?.querySelector<HTMLButtonElement>('.is-region')?.click(); else if (event.key === 'Escape') { event.preventDefault(); setSearchQuery(''); event.currentTarget.blur(); } }} /><kbd aria-hidden="true">/</kbd></div>}
          {searching ? <div className="ocr-search-results" role="list">{searchMatches.length ? searchMatches.map((match) => <button key={`${match.pageNumber}:${match.block.id}`} role="listitem" className="ocr-search-result" disabled={navigationLocked} style={{ '--block-color': paperBlockColors[match.block.type] } as CSSProperties} onClick={() => openMatch(match)}><span className="ocr-search-page">P.{match.pageNumber}</span><span className="ocr-search-body"><b><span className="ocr-result-number">{match.index + 1}</span>{match.block.label || tr(match.block.link ? relationName : kindNames[match.block.type])}</b><small>{match.snippet}</small></span>{needsReview(match.block) && <span className="ocr-review-badge">{tr({ ja: '要確認', en: 'Review', 'zh-CN': '待审核' })}</span>}</button>) : null}<Suspense fallback={null}><RegionResults query={searchQuery} elements={elements} pages={session.document.pages} images={previewUrls} disabled={navigationLocked} onOpen={openRegion} /></Suspense></div> : <>
          {(pageResult?.blocks.length ?? 0) > 0 && <div className="ocr-filters" role="group" aria-label={tr({ ja: '結果を絞り込み', en: 'Filter results', 'zh-CN': '筛选结果' })}><button className={filter === 'all' ? 'is-selected' : ''} aria-pressed={filter === 'all'} onClick={() => { setFilter('all'); setSelectedId(null); }}>{tr({ ja: 'すべて', en: 'All', 'zh-CN': '全部' })}</button>{kinds.filter((kind) => pageResult?.blocks.some((block) => block.type === kind)).map((kind) => <button key={kind} className={filter === kind ? 'is-selected' : ''} onClick={() => { setFilter(kind); setSelectedId(null); }} aria-pressed={filter === kind}><i style={{ background: paperBlockColors[kind] }} />{tr(kindNames[kind])}</button>)}</div>}
          {selectedBlocks.length > 1 && <BulkEdit key={selectedIds.join()} blocks={selectedBlocks} disabled={locked} canRelate={canRelate(pageResult!.blocks, pair[0]!, pair[1]!)} onLabel={labelSelected} onConfirm={() => confirmPage(selectedBlocks)} onMerge={() => merge([selectedBlocks.filter((block) => !block.link).map((block) => block.id)])} onRelate={() => relate(pair[0]!, pair[1]!)} onDelete={deleteSelected} onClear={() => setSelectedId(null)} />}
          <div className="ocr-results" ref={resultListRef}>{visibleBlocks.length ? visibleBlocks.map((block, index) => {
            const open = selectedId === block.id; const pending = needsReview(block);
            return <article className={`ocr-result${open ? ' is-selected' : ''}${!open && selectedIds.includes(block.id) ? ' is-picked' : ''}${block.provisional ? ' is-provisional' : ''}${pending ? ' needs-review' : ''}${hoveredId === block.id ? ' is-hovered' : ''}`} key={block.id} data-block-id={block.id} style={{ '--block-color': paperBlockColors[block.type] } as CSSProperties} onMouseEnter={() => setHoveredId(block.id)} onMouseLeave={() => setHoveredId(null)}>
              <button className="ocr-result-title" aria-expanded={open} onClick={(event) => { if (event.shiftKey) selectBlock(block, true); else setSelectedId(open ? null : block.id); }}><span className="ocr-result-number">{index + 1}</span>{!open && selectedIds.includes(block.id) && <><Check size={14} aria-hidden="true" /><span className="visually-hidden">{tr({ ja: '選択中', en: 'Selected', 'zh-CN': '已选择' })}</span></>}<b>{block.label || tr(block.link ? relationName : kindNames[block.type])}</b>{block.provisional ? <span className="ocr-review-badge">{tr({ ja: '途中結果', en: 'Provisional', 'zh-CN': '临时结果' })}</span> : block.uncertain ? <span className="ocr-review-badge">{tr({ ja: '要確認', en: 'Review', 'zh-CN': '待审核' })}</span> : null}{duplicateIds.has(block.id) && <span className="ocr-result-origin">{tr({ ja: '重複', en: 'Duplicate', 'zh-CN': '重复' })}</span>}{block.source === 'manual' && <span className="ocr-result-origin">{tr({ ja: '手動', en: 'Manual', 'zh-CN': '手动' })}</span>}<ChevronDown size={14} /></button>
              {open ? <div className="ocr-result-detail">
                {block.uncertaintyReason && <p className="ocr-review-reason"><CircleAlert size={13} />{block.uncertaintyReason}</p>}
                {block.link && <p className="ocr-source-elements"><span>{tr({ ja: 'つなぐ注釈', en: 'Joins', 'zh-CN': '连接' })}</span>{[block.link.from, block.link.to].map((id) => { const at = visibleBlocks.findIndex((item) => item.id === id); return at < 0 ? '–' : `${at + 1} ${visibleBlocks[at]!.label || tr(kindNames[visibleBlocks[at]!.type])}`; }).join(' → ')}</p>}
                {pageElements.length > 0 && !block.link && <Suspense fallback={null}><SourceElements block={block} elements={pageElements} /></Suspense>}
                <label>{tr({ ja: 'ラベル', en: 'Label', 'zh-CN': '标签' })}<input className="ocr-label-input" aria-label={tr({ ja: '注釈ラベル', en: 'Annotation label', 'zh-CN': '注释标签' })} value={block.label ?? tr(block.link ? relationName : kindNames[block.type])} maxLength={120} disabled={locked} onChange={(event) => updateBlock(block.id, { label: event.target.value })} /></label>
                <label>{tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' })}<textarea className="ocr-note-input" aria-label={tr({ ja: '注釈メモ', en: 'Annotation note', 'zh-CN': '注释备注' })} value={block.note ?? ''} maxLength={5000} disabled={locked} onChange={(event) => updateBlock(block.id, { note: event.target.value })} /></label>
                {!block.link && <><label>{tr({ ja: '原文の抜粋', en: 'Source excerpt', 'zh-CN': '原文摘录' })}<textarea value={block.extractedText} maxLength={18000} disabled={locked} spellCheck={false} onChange={(event) => updateBlock(block.id, { extractedText: event.target.value })} /></label>
                <label>{tr({ ja: '分類', en: 'Category', 'zh-CN': '分类' })}<select value={block.type} disabled={locked} onChange={(event) => updateBlock(block.id, { type: event.target.value as PaperBlockType, ...(event.target.value !== 'equation' ? { latex: null } : {}) })}>{kinds.map((kind) => <option value={kind} key={kind}>{tr(kindNames[kind])}</option>)}</select></label>
                {(block.type === 'equation' || block.latex) && <label>LaTeX{block.latex && <FormulaPreview latex={block.latex} />}<textarea className="ocr-latex" value={block.latex ?? ''} maxLength={5000} disabled={locked} spellCheck={false} onChange={(event) => updateBlock(block.id, { latex: event.target.value })} /></label>}</>}
                {block.revisions && <details className="ocr-history"><summary>{tr({ ja: '履歴', en: 'History', 'zh-CN': '历史' })}<b>{block.revisions.length + 1}</b></summary><Suspense fallback={null}><RevisionList block={block} page={pageResult} disabled={locked} onRestore={({ type, label, note, extractedText, latex, bbox, shape }) => updateBlock(block.id, { type, label, note, extractedText, latex, bbox, shape }, 'restore')} /></Suspense></details>}
                <div className="ocr-result-actions">{pending && <button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確定', en: 'Confirm', 'zh-CN': '确认' })}</button>}{!pending && block.source !== 'manual' && !block.editedByHuman && <button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確認済みにする', en: 'Mark reviewed', 'zh-CN': '标记为已审核' })}</button>}{!block.link && <><button onClick={() => void copyText(block)}><Copy size={13} />{tr({ ja: 'コピー', en: 'Copy', 'zh-CN': '复制' })}</button><button disabled={locked || pending} onClick={() => void cropBlock(block)}><Download size={13} />PNG</button></>}<button className="ocr-result-delete" disabled={locked} aria-label={tr({ ja: '注釈を削除', en: 'Delete annotation', 'zh-CN': '删除注释' })} title={tr({ ja: '注釈を削除', en: 'Delete annotation', 'zh-CN': '删除注释' })} onClick={() => deleteBlock(block.id)}><Trash2 size={13} /></button></div>
              </div> : <>
                <button className="ocr-result-preview" onClick={(event) => selectBlock(block, event.shiftKey)}>{block.note || block.latex || block.extractedText || tr({ ja: '選択してラベルやメモを追加', en: 'Select to add a label or note', 'zh-CN': '选择后添加标签或备注' })}</button>
                {pending && !block.provisional && <div className="ocr-result-quick">{block.uncertaintyReason && <p className="ocr-review-reason"><CircleAlert size={13} />{block.uncertaintyReason}</p>}<button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確定', en: 'Confirm', 'zh-CN': '确认' })}</button><button className="ocr-result-delete" disabled={locked} onClick={() => deleteBlock(block.id)}><X size={13} />{tr({ ja: '削除', en: 'Remove', 'zh-CN': '删除' })}</button></div>}
              </>}
            </article>;
          }) : <div className="ocr-no-results"><ScanLine size={22} /><p>{tr({ ja: 'このページに注釈はまだありません。指示を実行するか、範囲ツールでページを囲みます。', en: 'No annotations on this page yet. Run your instruction, or mark a region with the Rectangle tool.', 'zh-CN': '此页还没有注释。运行指令，或用矩形工具框选区域。' })}</p></div>}</div>
          </>}
        </section>
        {session?.document.worksheets && session.document.worksheets.hidden + session.document.worksheets.veryHidden > 0 && (() => {
          const scope = session.document.worksheets; const hiddenSheets = scope.hidden + scope.veryHidden;
          const canReopen = sourceFiles.current.has(session.document.documentId) && !allBlocks.length && !locked;
          return <div className="ocr-sheet-scope" role="status"><EyeOff size={14} aria-hidden="true" /><span>{scope.included === 'visible'
            ? tr({ ja: '非表示シート{count}枚を除き、表示シートだけを開いています。', en: '{count} hidden sheets are left out; only visible sheets are open.', 'zh-CN': '已排除 {count} 个隐藏工作表，只打开了可见工作表。' }, { count: hiddenSheets })
            : tr({ ja: 'このブックには非表示シートが{count}枚あります（{total}枚中）。該当ページの見出しに[Hidden]が付いています。', en: 'This workbook has {count} hidden sheets out of {total}. Their pages are marked [Hidden] in the heading.', 'zh-CN': '此工作簿 {total} 个工作表中有 {count} 个隐藏工作表，相应页面标题带有 [Hidden]。' }, { count: hiddenSheets, total: scope.total })}</span>
            {sourceFiles.current.has(session.document.documentId) && <button className="ocr-button" disabled={!canReopen} title={allBlocks.length ? tr({ ja: '注釈があるため開き直せません。注釈を書き出してから開き直してください。', en: 'Reopening would discard the annotations. Export them first, then reopen.', 'zh-CN': '重新打开会丢失注释。请先导出注释再重新打开。' }) : undefined} onClick={() => void reopenWorkbook(scope.included === 'visible' ? 'all' : 'visible')}>{scope.included === 'visible' ? tr({ ja: 'すべてのシートで開き直す', en: 'Reopen with all sheets', 'zh-CN': '包含所有工作表重新打开' }) : tr({ ja: '表示シートだけで開き直す', en: 'Reopen visible sheets only', 'zh-CN': '只用可见工作表重新打开' })}</button>}</div>;
        })()}
        {(activities.length > 0 || conversionWarnings.length > 0 || (pageResult?.warnings.length ?? 0) > 0 || pageResult?.generatedAt) && <div className="ocr-quality-note">{conversionWarnings.length > 0 && <details className="ocr-preview-warnings"><summary>{tr({ ja: 'プレビューの警告（{count}件）', en: 'Preview warnings ({count})', 'zh-CN': '预览警告（{count} 条）' }, { count: conversionWarnings.length })}</summary>{conversionWarnings.map((warning, index) => <p key={index}>{warning}</p>)}</details>}{pageResult?.warnings.map((warning, index) => <p key={index}>{warning}</p>)}{activities.length > 0 && <details><summary>{tr({ ja: '実行ログ', en: 'Run activity', 'zh-CN': '运行记录' })}</summary>{activities.map((item, index) => <p key={index}>P.{item.pageNumber} · {item.phase}: {item.message}</p>)}</details>}{pageResult?.generatedAt && <small>{new Date(pageResult.generatedAt).toLocaleString(language)}{pageResult.usage ? ` · ${pageResult.usage.totalTokens.toLocaleString(language)} tokens` : ''}</small>}</div>}
      </aside>}
    </div>
    {checksOpen && session && <Suspense fallback={null}><RecipeChecks key={session.document.documentId} session={session} opened={checkRecipe} file={recipeFile} instruction={instructionDraft ?? ''} labels={preparedLabelRules.issue ? [] : preparedLabelRules.rules} apiServerUrl={settings.apiServerUrl} locked={locked}
      onLoad={setCheckRecipe} onOpen={loadRecipe} onApply={applyRecipe} onPropose={proposeSteps} onSave={saveRecipeFile}
      onShow={(number) => { movePage(number); }} onClose={() => setChecksOpen(false)} /></Suspense>}
    {datasetOpen && <Suspense fallback={null}><DatasetDialog sessions={sessions} drawPage={drawPage} loadElements={loadElements} onSave={download} onClose={() => setDatasetOpen(false)} /></Suspense>}
    {!error && !notice && undoNote && <div className="ocr-notice" role="status"><span>{undoNote}</span><button className="ocr-notice-action" disabled={locked} onClick={() => travel('undo')}><Undo2 size={14} />{tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })}</button><button aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={() => setUndoNote('')}><X size={15} /></button></div>}
    {(error || notice) && <div className={`ocr-notice${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}><span>{error || notice}</span><button aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={() => { setError(''); setNotice(''); }}><X size={15} /></button></div>}
  </div>;
}
