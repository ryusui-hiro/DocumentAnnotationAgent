import {createObjectUrlOwner} from '../objectUrls';
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { Activity, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDot, Copy, FolderInput, Download, ExternalLink, Eye, FileText, FileSpreadsheet, Presentation, Film, GitFork, Globe2, LoaderCircle, Maximize2, MessageSquareText, MousePointer2, MoveHorizontal, MoveUpRight, Pencil, Pentagon, ScanLine, Search, Settings2, Shapes, Sparkles, Spline, Square, StopCircle, TextSelect, Trash2, Undo2, Upload, X, ZoomIn, ZoomOut } from 'lucide-react';
import { createSvgPreviewUrl, revokeSvgPreviewUrl } from 'document-svg/preview-ui';
import { apiFetch, isTauriRuntime, shouldResolveManagedApiUrl } from '../api';
import { layoutChanged, relocatePages } from '../libraryLayout';
import { useDesktopLibrary } from '../useDesktopLibrary';
import { readFile as readSavedFile, type LibraryEntry } from '../desktopLibrary';
import { DesktopLibrary } from './DesktopLibrary';
import { ExtractionFields } from './ExtractionFields';
import {
  extractionRows, extractionCsv, latestFields, planExtraction, reviewRedefinedFields, sameFields, scopedDocument,
  type ExtractionScope, type PagePlan,
} from '../extractionFields';
import { AnalysisDialog } from './AnalysisDialog';
import { readResponseJson } from '../responseJson';
import { runDocumentPagePool, type PagePoolProgress } from '../documentPagePool';
import { nextPreviewPage } from '../staticPageLoader';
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
import { shapeKinds, withBox, type AnnotationShape } from '../shapes';
import { kindNames, needsReview, paperBlockColors, paperOcrMarkdown, type PaperBlock, type PaperBlockType, type PaperOcrDemo, type PaperPageResult } from '../paperOcrTypes';
import { consumeIntentStream, type IntentActivity } from '../intentStream';
import { confirmedWorkspaceBlock, markIntentPageIncomplete, reconcileIntentPage, scopeIntentResult } from '../documentWorkspaceState';
import { confirmBlocks, moveBox, restoreBlock, revertBlocks, searchAnnotations } from '../annotationEditing';
import { applyAgentChanges, type AgentChange } from '../agentShare';
import AgentShare, { AgentSync, type AgentShareState } from './AgentShare';
import FormulaPreview from './FormulaPreview';
import { EyeOff } from 'lucide-react';
import VideoWorkspace, { type VideoSession } from './VideoWorkspace';
import { createSampleClip, sampleVideo } from '../videoSample';
import PageSurface, { type SurfaceTool } from './PageSurface';
import './paper-ocr.css';

const BenchWorkspace = lazy(() => import('../bench/BenchWorkspace'));
const RecipeChecks = lazy(() => import('./RecipeChecks'));
const DatasetDialog = lazy(() => import('./DatasetDialog'));
const RegionResults = lazy(() => import('./RegionResults'));
const SourceElements = lazy(() => import('./SourceElements'));

const kinds: PaperBlockType[] = ['region', 'title', 'heading', 'text', 'figure', 'table', 'equation', 'caption'];
const supportedFiles = /\.(pdf|docx|pptx|xlsx|png|jpe?g|webp|tiff?|mp4|m4v|webm|mov)$/iu;
const videoFiles = /\.(mp4|m4v|webm|mov)$/iu;
const annotationFiles = /\.jsonl?$/iu;
const noElements: PageElements = [];
const noPageElements: ReadonlyMap<number, PageElements> = new Map();
const acceptFiles = '.csv,.astra.json,.pdf,.docx,.pptx,.xlsx,.png,.jpg,.jpeg,.webp,.tif,.tiff,.mp4,.m4v,.webm,.mov';
type ManualTool = SurfaceTool;
type UndoAction =
  | { kind: 'delete'; documentId: string; pageNumber: number; index: number; block: PaperBlock }
  | { kind: 'confirm'; documentId: string; pageNumber: number; before: PaperBlock[] };
type WorkspaceProps = {
  settings: AppSettings; apiKey: string; onBack?: () => void; onOpenSettings?: () => void;
  onUsage?: (provider: ProviderId | 'anthropic', model: string, usage: TokenUsage) => void;
};
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const sourceNumber = (session: PaperOcrDemo, page: number) => session.paper.sourcePages[page - 1] ?? page;
const freshPage = (session: PaperOcrDemo, pageNumber: number): PaperPageResult => ({ pageNumber, sourcePageNumber: sourceNumber(session, pageNumber), blocks: [], warnings: [], model: '', provider: '', generatedAt: '', status: 'unprocessed' });
const replacePage = (session: PaperOcrDemo, page: PaperPageResult): PaperOcrDemo => ({ ...session, pages: [...session.pages.filter((item) => item.pageNumber !== page.pageNumber), page].sort((a, b) => a.pageNumber - b.pageNumber) });
const blockLabel = (block: PaperBlock) => block.label?.trim() || block.type;

/** The same document surface is used for uploads, manual annotation, intent runs, and the optional paper demo. */
export default function PaperOcrWorkspace({ onBack, onOpenSettings, settings, apiKey, onUsage }: WorkspaceProps) {
  const { language, setLanguage, tr } = useI18n();
  const desktop = shouldResolveManagedApiUrl(settings.apiServerUrl, isTauriRuntime());
  const [batchProgress, setBatchProgress] = useState('');
  const [scope, setScope] = useState<ExtractionScope | null>(null);
  const [referenceBlock,setReferenceBlock]=useState<string|null>(null);
  const [benchFiles,setBenchFiles]=useState<File[]>([]);
  const [bench, setBench] = useState<"new" | "open" | "closed">("new");
  const [currentOnly, setCurrentOnly] = useState(false);
  const [useOpus, setUseOpus] = useState(true);
  const opusAvailable = desktop || import.meta.env?.VITE_ASTRA_OPUS === '1' && !settings.apiServerUrl && !usesBrowserRuntime(settings.apiServerUrl);
  const model = requestModel(settings);
  const [sessions, setSessions] = useState<PaperOcrDemo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const requestedPage = useRef(pageNumber);
  requestedPage.current = pageNumber;
  // Layout hashes follow the rendered page, not its slot in the request queue.
  const renderedHashes = useRef(new Map<string, Map<number, string>>());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PaperBlockType | 'all'>('all');
  const [previewOwner, setPreviewOwner] = useState<string>();
  const [previewCycle, setPreviewCycle] = useState(0);
  const previewControl = useRef<{ documentId: string; stop: () => void } | undefined>(undefined);
  const inspectedDocument = useRef<string | undefined>(undefined);
  const [loadedPreviewUrls, setPreviewUrls] = useState<Record<number, string>>({});
  const [loadedPreviewErrors, setPreviewErrors] = useState<Record<number, { message: string; code?: string }>>({});
  const [zoom, setZoom] = useState(1);
  const [fitMode, setFitModeState] = useState<'width' | 'page'>(() => { try { return localStorage.getItem('astra.pageFit') === 'page' ? 'page' : 'width'; } catch { return 'width'; } });
  const setFitMode = (mode: 'width' | 'page') => { setFitModeState(mode); setZoom(1); try { localStorage.setItem('astra.pageFit', mode); } catch { /* storage can be unavailable */ } };
  const [showBoxes, setShowBoxes] = useState(true);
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
  const starterInstruction = tr({ ja: '重要な情報を探して該当箇所を囲み、短いラベルとメモを付けてください。引用は原文の言語のままにしてください。', en: 'Find the important information, annotate the relevant passages, and add concise labels and notes. Keep quoted text in its original language.', 'zh-CN': '找出重要信息，标注相关段落，并添加简短的标签和备注。引用保持原文语言。' });
  const instruction = instructionDraft ?? starterInstruction;
  const [composerPinned, setComposerPinned] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [videoUrls] = useState(createObjectUrlOwner);
  useEffect(() => () => videoUrls.releaseAll(), [videoUrls]);
  const [videos, setVideos] = useState<VideoSession[]>([]);
  const [activeVideoId, setActiveVideoId] = useState<string | null>(null);
  const [videoBusy, setVideoBusy] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  /** Text elements of the open document, by page. Filled while the previews load. */
  const [loadedElements, setElements] = useState<ReadonlyMap<number, PageElements>>(new Map());
  const [spot, setSpot] = useState<{ pageNumber: number; bbox: NormalizedTextBox } | null>(null);
  const [shapesOpen, setShapesOpen] = useState(false);
  const [datasetOpen, setDatasetOpen] = useState(false);
  const annotationFileRef = useRef<HTMLInputElement>(null);
  const [lastUndo, setLastUndo] = useState<UndoAction | null>(null);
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
  // The Opus switch applies only to document extraction. Video uses the provider in Settings.
  const opus = !activeVideo && opusAvailable && useOpus;
  const modelLabel = opus ? 'Claude Opus 5.6' : modelCatalog.find((item) => item.id === model)?.label ?? model;
  const session = activeVideo ? null : sessions.find((item) => item.document.documentId === activeId) ?? null;
  const ownsPreview = Boolean(session && session.document.documentId === previewOwner);
  const previewUrls = ownsPreview ? loadedPreviewUrls : {};
  const previewErrors = ownsPreview ? loadedPreviewErrors : {};
  const elements = ownsPreview ? loadedElements : noPageElements;
  const activePage = session?.document.pages.find((page) => page.pageNumber === pageNumber);
  const pageResult = session?.pages.find((page) => page.pageNumber === pageNumber);
  const selected = pageResult?.blocks.find((block) => block.id === selectedId);
  const visibleBlocks = pageResult?.blocks.filter((block) => filter === 'all' || block.type === filter) ?? [];
  const allBlocks = useMemo(() => session?.pages.flatMap((page) => page.blocks) ?? [], [session?.pages]);
  const confirmedCount = allBlocks.filter(confirmedWorkspaceBlock).length;
  const sourcePage = session ? sourceNumber(session, pageNumber) : pageNumber;
  const sourceFormat = session?.document.fileType.toLowerCase() ?? '';
  const locked = busy || loading || videoBusy;
  const navigationLocked = loading || (busy && operation === 'export');
  const preparedLabelRules = prepareHumanLabelRules(labelRuleDrafts);
  const library = useDesktopLibrary({ enabled: desktop, sessions, activeId: activeVideo?.id ?? activeId, instruction, labelRules: labelRuleDrafts });
  const resultId = (docId: string) => library.entryForDocument(docId)?.id ?? docId;
  const followDocument = (docId: string) => {
    const id = resultId(docId);
    setScope(previous => previous?.ids.includes(id) ? previous : null);
  };
  const restoreDraft = (entry?: LibraryEntry) => {
    if (!entry) return;
    setInstruction(entry.instruction);
    setLabelRuleDrafts(entry.labelRules.map(rule => ({ ...rule, id: crypto.randomUUID() })));
  };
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
  useEffect(() => { if (!lastUndo) return; const timer = setTimeout(() => setLastUndo(null), 8000); return () => clearTimeout(timer); }, [lastUndo]);

  const updateSession = (id: string, update: (value: PaperOcrDemo) => PaperOcrDemo) => setSessions((previous) => previous.map((item) => item.document.documentId === id ? update(item) : item));
  const applyFromAgent = (id: string, changes: AgentChange[]) => updateSession(id, (previous) => applyAgentChanges(previous, changes, tr({ ja: 'エージェントが確認を求めています。', en: 'The agent asked for a review.', 'zh-CN': '代理请求审核。' })));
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
    // While another batch item was running the open copy could have received edits from an agent.
    setSessions(previous => previous.some(item => item.document.documentId === value.document.documentId) ? previous : [...previous, value]);
    setActiveVideoId(null); setActiveId(value.document.documentId); setPageNumber(1); setSelectedId(null); setFilter('all'); setZoom(1); setActiveTool('select'); setActivities([]); setRunProgress(null); setNotice(''); setComposerPinned(false); setSearchQuery('');
  };
  const applyRecipe = (documentId: string, layout: string, planned: PlannedAnnotation[]) => {
    const target = sessions.find((item) => item.document.documentId === documentId);
    if (!target || locked) return;
    const outcome = applyPreview(target, layout, planned, (number) => freshPage(target, number));
    if (!outcome) { setError(tr({ ja: 'ページの表示が変わったため、適用しませんでした。もう一度手順を開いて確かめてください。', en: 'The page layout changed, so nothing was applied. Open the steps again to check them.', 'zh-CN': '页面布局已更改，因此未应用。请重新打开步骤进行检查。' })); return; }
    updateSession(documentId, (previous) => ({ ...previous, pages: (applyPreview(previous, layout, planned, (number) => freshPage(previous, number))?.pages ?? previous.pages).map((page) => page.status === 'unprocessed' ? { ...page, status: 'manual' as const } : page) }));
    setChecksOpen(false); setFilter('all'); setShowBoxes(true);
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
      setScope(null);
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
    if (!response.ok) {
      const detail = await readResponseJson<{ error?: string; code?: string }>(response).catch(() => ({} as { error?: string; code?: string }));
      signal?.throwIfAborted();
      if (detail.code === 'PREVIEW_LAYOUT_CHANGED') {
        updateSession(documentId, previous => ({ ...previous, document: { ...previous.document, pages: previous.document.pages.map(item => item.pageNumber === page ? { ...item, layoutMismatch: true } : item) } }));
      }
      throw Object.assign(new Error(detail.error || `Page ${page}: HTTP ${response.status}`), { code: detail.code });
    }
    const svg = await response.text();
    signal?.throwIfAborted();
    const hash = response.headers.get('X-Page-Layout-Hash');
    if (hash && /^[a-f0-9]{32}$/u.test(hash)) {
      const known = renderedHashes.current.get(documentId) ?? new Map<number, string>();
      known.set(page, hash); renderedHashes.current.set(documentId, known);
      updateSession(documentId, previous => {
        const knownPage = previous.document.pages.find(item => item.pageNumber === page);
        if (!previous.document.progressivePreview || (knownPage?.layoutHash === hash && !knownPage.layoutMismatch)) return previous;
        return { ...previous, document: { ...previous.document, pages: previous.document.pages.map(item => item.pageNumber === page ? { ...item, layoutHash: hash, layoutMismatch: undefined } : item) } };
      });
    }
    return svg;
  };
  // Pages that are pictures have no text to read, and their data is large.
  const readElements = async (svg: string): Promise<PageElements> => /<text[\s>]/u.test(svg) ? (await import('../pageElements')).readPageElements(svg) : [];
  const loadElements = async (target: PaperOcrDemo, onlyPages?: readonly number[]): Promise<ReadonlyMap<number, PageElements>> => {
    const { documentId, pages } = target.document;
    if (onlyPages) {
      // Exact-source PDF annotation import is atomic across its referenced pages.
      // Unrelated preview failures are not relevant to their layout identity.
      const found = new Map<number, PageElements>();
      for (const number of onlyPages) {
        try {
          const existing = documentId === activeId ? elements.get(number) : undefined;
          found.set(number, existing ?? await readElements(await fetchPage(documentId, number)));
        } catch (cause) {
          throw new Error(`Page ${number}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      return found;
    }
    if (documentId === activeId && pages.every((page) => elements.has(page.pageNumber))) return elements;
    const found = new Map<number, PageElements>();
    for (const page of pages) found.set(page.pageNumber, await readElements(await fetchPage(documentId, page.pageNumber)));
    return found;
  };
  useEffect(() => {
    const owner = session?.document.documentId;
    setPreviewOwner(owner); setPreviewUrls({}); setPreviewErrors({}); setSpot(null);
    // Clearing cached images is not a reason to erase already inspected text.
    if (owner !== inspectedDocument.current) { setElements(new Map()); inspectedDocument.current = owner; }
    if (!session) return;
    const abort = new AbortController();
    const urls: string[] = [];
    const pages = session.document.pages.map(page => page.pageNumber);
    const progressive = session.document.progressivePreview;
    const documentId = session.document.documentId;
    const load = async () => {
      while (pages.length && !abort.signal.aborted) {
        const number = progressive ? nextPreviewPage(pages, requestedPage.current)! : pages.shift()!;
        try {
          const svg = await fetchPage(documentId, number, abort.signal);
          if (abort.signal.aborted) return;
          const url = createSvgPreviewUrl(svg); urls.push(url);
          setPreviewUrls((previous) => ({ ...previous, [number]: url }));
          const found = await readElements(svg);
          if (!abort.signal.aborted) setElements((previous) => new Map(previous).set(number, found));
        } catch (cause) {
          if (abort.signal.aborted) return;
          const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
          if (code === 'PREVIEW_LAYOUT_CHANGED') setElements(previous => { const next = new Map(previous); next.delete(number); return next; });
          setPreviewErrors(previous => ({ ...previous, [number]: { message: String(cause), code } }));
        }
      }
    };
    const control = { documentId, stop: () => { abort.abort(); urls.splice(0).forEach(revokeSvgPreviewUrl); } };
    previewControl.current = control;
    // Demand-driven PDFs keep only one render in flight; a jump reprioritizes the next request.
    for (let worker = 0; worker < (progressive ? 1 : 4); worker++) void load();
    return () => { control.stop(); if (previewControl.current === control) previewControl.current = undefined; };
  }, [session?.document.documentId, settings.apiServerUrl, previewCycle]);

  const releasePreviewCache = async () => {
    if (!session?.document.progressivePreview || locked || previewErrors[pageNumber]?.code !== 'PREVIEW_CAPACITY') return;
    const id = session.document.documentId;
    setLoading(true); setError('');
    // Stop this document's old request queue and revoke the displayed copies before
    // asking the browser API to release its own ready cache. Annotations and hashes
    // remain in the session; the selected page is the first requested after reset.
    if (previewControl.current?.documentId === id) previewControl.current.stop();
    setPreviewUrls({}); setPreviewErrors({});
    try {
      const reply = await apiFetch(`/api/documents/${id}/preview-cache`, { method: 'POST' }, settings.apiServerUrl);
      const detail = await readResponseJson<{ error?: string; released?: boolean }>(reply);
      if (!reply.ok || !detail.released) throw new Error(detail.error || 'Could not release the preview cache.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setPreviewCycle(value => value + 1); setLoading(false); }
  };

  const movePage = (value: number) => { if (!session) return; setPageNumber(Math.max(1, Math.min(session.document.pageCount, value))); setSelectedId(null); setSpot(null); setZoom(1); };
  const selectBlock = (block: PaperBlock) => {
    setSelectedId(block.id); setSpot(null);
    requestAnimationFrame(() => resultListRef.current?.querySelector(`[data-block-id="${CSS.escape(block.id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  };
  const updateBlock = (id: string, patch: Partial<PaperBlock>) => {
    if (!session || locked) return;
    updateSession(session.document.documentId, (previous) => {
      const page = previous.pages.find((item) => item.pageNumber === pageNumber);
      return page ? replacePage(previous, { ...page, blocks: page.blocks.map((block) => block.id === id ? { ...(patch.bbox ? withBox(block, patch.bbox) : block), ...patch, editedByHuman: true } : block) }) : previous;
    });
  };
  const deleteBlock = (id: string) => {
    if (!session || locked) return;
    const index = pageResult?.blocks.findIndex((block) => block.id === id) ?? -1;
    const removed = index >= 0 ? pageResult?.blocks[index] : undefined;
    updateSession(session.document.documentId, (previous) => ({ ...previous, pages: previous.pages.map((page) => page.pageNumber === pageNumber ? { ...page, blocks: page.blocks.filter((block) => block.id !== id) } : page) }));
    if (selectedId === id) setSelectedId(null);
    if (removed) { setLastUndo({ kind: 'delete', documentId: session.document.documentId, pageNumber, index, block: removed }); setNotice(''); }
  };
  /** Undoes the most recent delete or bulk confirm (toast button or Ctrl/Cmd+Z). */
  const undoLast = () => {
    if (!lastUndo || locked) return;
    const action = lastUndo;
    updateSession(action.documentId, (previous) => {
      const result = previous.pages.find((item) => item.pageNumber === action.pageNumber);
      if (!result) return previous;
      return replacePage(previous, action.kind === 'delete' ? restoreBlock(result, action.block, action.index) : revertBlocks(result, action.before));
    });
    setLastUndo(null);
    if (action.documentId !== session?.document.documentId) return;
    if (action.pageNumber !== pageNumber) movePage(action.pageNumber);
    setFilter('all'); setShowBoxes(true);
    if (action.kind === 'delete') focusBlock(action.block.id);
  };
  /** Confirms every annotation that still needs review on the current page in one step. */
  const confirmPage = () => {
    if (!session || locked || !pageResult) return;
    const before = pageResult.blocks.filter((block) => !confirmedWorkspaceBlock(block));
    if (!before.length) return;
    updateSession(session.document.documentId, (previous) => { const page = previous.pages.find((item) => item.pageNumber === pageNumber); return page ? replacePage(previous, confirmBlocks(page, new Set(before.map((block) => block.id)))) : previous; });
    setLastUndo({ kind: 'confirm', documentId: session.document.documentId, pageNumber, before }); setNotice('');
  };
  /** The page surface reports where a person drew; the workspace decides what the new annotation is. */
  const createBlock = (bbox: NormalizedTextBox, shape?: AnnotationShape, extractedText = '') => {
    if (!session || locked) return;
    const block: PaperBlock = {
      id: `manual-${crypto.randomUUID()}`, type: 'region', bbox, label: activeTool === 'note' ? tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' }) : tr({ ja: '新しい注釈', en: 'New annotation', 'zh-CN': '新注释' }),
      ...(shape ? { shape } : {}), note: '', extractedText, latex: null, uncertain: false, uncertaintyReason: '', source: 'manual', editedByHuman: true, provisional: false,
    };
    updateSession(session.document.documentId, (previous) => { const page = previous.pages.find((item) => item.pageNumber === pageNumber) ?? freshPage(previous, pageNumber); return replacePage(previous, { ...page, status: page.status === 'unprocessed' ? 'manual' : page.status, blocks: [...page.blocks, block] }); });
    setFilter('all'); setActiveTool('select'); selectBlock(block);
  };
  /** Puts a saved annotation file on the open document. What can't be confirmed in its old place waits for review. */
  const openAnnotations = async (file: File) => {
    if (!session || locked) { setError(tr({ ja: '先に注釈の付いた文書を開いてください。', en: 'Open the annotated document first.', 'zh-CN': '请先打开带注释的文档。' })); return; }
    let target = session; setLoading(true); setError(''); setNotice('');
    try {
      const { parseAnnotationFile, placeAnnotations, annotationEvidencePages } = await import('../annotationContract');
      const saved = parseAnnotationFile(await file.text());
      const found = await loadElements(target, annotationEvidencePages(target.document, saved));
      if (target.document.progressivePreview) {
        const hashes = renderedHashes.current.get(target.document.documentId);
        // loadElements awaits pages, but React's session snapshot may still have old metadata.
        target = { ...target, document: { ...target.document, pages: target.document.pages.map(page => ({ ...page, layoutHash: hashes?.get(page.pageNumber) ?? page.layoutHash })) } };
      }
      const placed = placeAnnotations(target, saved, found, {
        moved: tr({ ja: '文書の表示が変わったため、引用文の位置に合わせました。', en: 'The document looks different now, so this was placed at its quoted text.', 'zh-CN': '文档显示已更改，已按引用文字定位。' }),
        unsure: tr({ ja: '文書の表示が変わり、元の位置を確かめられません。', en: 'The document looks different now, and the old place can’t be confirmed.', 'zh-CN': '文档显示已更改，无法确认原位置。' }),
      }, (number) => freshPage(target, number));
      if (!placed) throw new Error(tr({ ja: 'この文書の注釈ではありません。', en: 'These annotations belong to another document.', 'zh-CN': '这些注释属于其他文档。' }));
      updateSession(target.document.documentId, () => placed.session); setFilter('all'); setShowBoxes(true);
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
    if (incoming.some(file=>/\.(?:csv|astra\.json)$/i.test(file.name))) {
      if(fileRef.current) fileRef.current.value='';
      if(incoming.length>2 || (incoming.length>1&&!incoming.every(file=>/\.csv$/i.test(file.name)))){
        setError(tr({ja:'計測CSVは1〜2件、実験ノートは1件ずつ開けます。',en:'Choose one or two CSV logs or one experiment notebook.', 'zh-CN':'请选择一至两个 CSV 日志或一个实验笔记。'}));return false;
      }
      setError('');setBenchFiles(incoming);setBench('open');return true;
    }
    if (incoming.length === 1 && annotationFiles.test(incoming[0]!.name)) { await openAnnotations(incoming[0]!); return true; }
    if (incoming.some((file) => !supportedFiles.test(file.name))) { setError(tr({ ja: 'PDF、Office文書、画像、または動画を選択してください。', en: 'Choose PDF, Office documents, images, or videos.', 'zh-CN': '请选择 PDF、Office 文档、图像或视频。' })); return false; }
    for (const file of incoming.filter((item) => videoFiles.test(item.name))) openVideo({ id: `video-${crypto.randomUUID()}`, fileName: file.name, url: videoUrls.open(file), file, durationS: 0, width: 0, height: 0, track: null, segments: [] });
    const files = incoming.filter((item) => !videoFiles.test(item.name));
    if (!files.length) { if (fileRef.current) fileRef.current.value = ''; return true; }
    const abort = new AbortController(); abortRef.current = abort; setLoading(true); setError('');
    try {
      for (const file of files) {
        const form = new FormData(); form.append('file', file); if (worksheets) form.append('worksheets', worksheets);
        if (usesBrowserRuntime(settings.apiServerUrl) && /\.pdf$/iu.test(file.name)) form.append('progressivePdf', '1');
        const response = await apiFetch('/api/convert', { method: 'POST', body: form, signal: abort.signal }, settings.apiServerUrl);
        const doc = await readResponseJson<ConvertedDocument & { error?: string; paperSource?: PaperOcrDemo['paper'] }>(response);
        if (!response.ok) throw new Error(doc.error || 'Could not open document.');
        if (!doc.documentId || !doc.pages?.length) throw new Error('The document contains no readable pages.');
        if (doc.worksheets) sourceFiles.current.set(doc.documentId, file);
        const opened: PaperOcrDemo = { document: doc, paper: doc.paperSource ?? { title: file.name, sourceUrl: '', pdfUrl: '', sourcePages: doc.pages.map((page) => page.pageNumber) }, pages: [], provenance: { kind: 'user-upload', uploadedAt: new Date().toISOString(), sourceFileName: file.name } };
        // A draft prepared before the import belongs to the whole selection. Never copy
        // an earlier document's private instructions into an unrelated desktop upload.
        const fresh = desktop && activeId && !worksheets;
        library.register(opened, file, worksheets ?? 'visible', undefined, fresh ? { instruction: starterInstruction, labelRules: [] } : undefined);
        if (fresh) { setInstruction(null); setLabelRuleDrafts([]); }
        setScope(null);
        openSession(opened);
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
    setSessions((previous) => previous.filter((item) => item.document.documentId !== previousId));
  };
  const dropFiles = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault(); dragDepth.current = 0; setDragging(false);
    // Files dropped onto a modal must never switch the document behind the user's draft.
    if (document.querySelector('dialog[open]')) return;
    void openFiles(Array.from(event.dataTransfer.files));
  };

  const restore = async (entry: LibraryEntry, signal: AbortSignal, batch = false) => {
    const current = sessions.find(item => library.entryForDocument(item.document.documentId)?.id === entry.id);
    if (current) return current;
    if (!desktop) throw new Error('Desktop only');
    const file = await readSavedFile(entry.id);
    const form = new FormData(); form.append('file', file); form.append('worksheets', entry.worksheets);
    const response = await apiFetch('/api/convert', { method: 'POST', body: form, signal }, settings.apiServerUrl);
    const document = await readResponseJson<ConvertedDocument & { paperSource?: PaperOcrDemo['paper'] }>(response);
    if (!response.ok || !document.sourceHash || document.sourceHash !== entry.sourceHash) {
      throw new Error(tr({ja:'元文書またはページ構成が一致しません。',en:'The source or pagination has changed.', 'zh-CN':'原文档或分页已改变。'}));
    }
    // Subset PDFs can have nonconsecutive page numbers in the original paper.
    const paper = document.paperSource ?? { title: entry.fileName, sourceUrl: '', pdfUrl: '', sourcePages: document.pages.map(p => p.pageNumber) };
    const restored: PaperOcrDemo = { document, paper, pages: entry.pages, provenance: { kind: 'user-upload' } };
    if (layoutChanged(entry, document)) {
      if (batch) throw new Error(tr({ ja: '配置が変わりました。先に文書を開いてください。', en: 'Layout changed. Open this document before processing it.', 'zh-CN': '版式已变化，请先打开文档。' }));
      if (entry.pages.some(page => page.blocks.length)) {
        const reason = tr({ ja: '配置が変わったため、原文と枠を再確認してください。', en: 'Layout changed. Check the quote and position again.', 'zh-CN': '版式已变化，请重新核对原文和位置。' });
        restored.pages = relocatePages(entry.pages, await loadElements(restored), reason);
      } else restored.pages = [];
    }
    signal.throwIfAborted();
    if (document.paperSource && restored.pages.some(p => p.sourcePageNumber !== sourceNumber(restored, p.pageNumber))) {
      restored.pages = restored.pages.map(p => ({ ...p, sourcePageNumber: sourceNumber(restored, p.pageNumber) }));
    }
    library.register(restored, file, entry.worksheets, entry);
    return restored;
  };
  const openSaved = async (entry: LibraryEntry, target?: {page:number;blockId:string}) => {
    setLoading(true); setError('');
    const controller = new AbortController(); abortRef.current = controller;
    try {
      const item = await restore(entry, controller.signal);
      restoreDraft(library.entryForDocument(item.document.documentId) ?? entry); openSession(item);
      if (layoutChanged(entry, item.document)) {
        setScope(null);
        const total = entry.pages.reduce((n, page) => n + page.blocks.length, 0);
        const moved = item.pages.reduce((n, page) => n + page.blocks.length, 0);
        if (total) setNotice(tr({
          ja: '配置変更により{moved}件を要確認として再配置しました。{unplaced}件は「旧配置のJSON」にのみ残っています。',
          en: 'Layout changed. {moved} moved for review. {unplaced} are available only in Previous layout JSON.',
          'zh-CN': '版式变化，已重新定位 {moved} 条待确认标注。另有 {unplaced} 条仅保留在旧版式 JSON 中。',
        }, { moved, unplaced: total - moved }));
      } else if (target) { setPageNumber(target.page); setSelectedId(target.blockId); setShowBoxes(true); }
      else setScope(null);
    } catch (error) { setError(error instanceof Error ? error.message : 'Open failed'); }
    finally { setLoading(false); }
  };

  const runIntent = async (batch?: LibraryEntry[], resume = false) => {
    if ((!session && !batch?.length) || locked || !instruction.trim() || preparedLabelRules.issue) return;
    if (!opus && missingApiKey(settings, apiKey)) { onOpenSettings?.(); setError(tr({ ja: '設定にAPIエンドポイントとキーを入力してください。', en: 'Enter your API endpoint and key in Settings to run AI.', 'zh-CN': '请在设置中输入 API 端点和密钥以运行 AI。' })); return; }
    const abort = new AbortController(); abortRef.current = abort; stopRef.current = false;
    const labelRules = structuredClone(preparedLabelRules.rules);
    setBusy(true); setOperation('ai'); setError(''); setNotice(''); setActivities([]); setFilter('all'); setShowBoxes(true); setActiveTool('select'); setComposerPinned(false);
    const failures: string[] = [];
    const ids = batch?.map(entry => entry.id) ?? [resultId(session!.document.documentId)];
    // Private to this invocation. Publish once, after all page callbacks have settled.
    const documents = new Map<string, PagePlan | 'failed'>();
    setScope({ ids: [], rules: [] });
    setRunProgress(null); setLastUndo(null);
    try {
      for (const [index, entry] of (batch ?? [null]).entries()) {
        if (abort.signal.aborted) break;
        let source: PaperOcrDemo;
        if (entry) {
          setRunProgress(null);
          setBatchProgress(`${index + 1} / ${batch!.length} · ${entry.fileName}`);
          try { source = await restore(entry, abort.signal, true); }
          catch (cause) {
            if (!abort.signal.aborted) {
              documents.set(entry.id, 'failed');
              failures.push(entry.fileName + (cause instanceof Error ? ` (${cause.message})` : ''));
            }
            continue;
          }
          if (abort.signal.aborted) break;
          restoreDraft(library.entryForDocument(source.document.documentId) ?? entry);
          openSession(source);
        } else { source = session!; }
        const requested = !batch && currentOnly ? [pageNumber] : source.document.pages.map(page => page.pageNumber);
        const plan = planExtraction(source.pages, requested, labelRules, instruction, resume, number => sourceNumber(source, number));
        documents.set(entry?.id ?? resultId(source.document.documentId), plan);
        const pages = requested.filter(number => plan.get(number) === 'requested');
        const failPage = (target: number, detail: string, state: 'failed' | 'cancelled') => {
          plan.set(target, state);
          updateSession(source.document.documentId, (previous) => {
            const page = previous.pages.find(item => item.pageNumber === target) ?? freshPage(previous, target);
            return replacePage(previous, markIntentPageIncomplete(page, detail));
          });
        };
        if (!pages.length) continue;
        const redefined = tr({
          ja: '指示または項目の定義が変わりました。以前の注釈を再確認してください。',
          en: 'The instruction or field definition changed. Recheck this earlier annotation.',
          'zh-CN': '指令或字段定义已更改，请重新核对之前的标注。',
        });
        updateSession(source.document.documentId, previous => ({ ...previous, provenance: { ...previous.provenance, lastInstruction: instruction, labelRules, lastRunStartedAt: new Date().toISOString() } }));
        // Two documents can both return the same block ID on their first page.
        const runId = crypto.randomUUID();
        const outcome = await runDocumentPagePool({
            pages, concurrency: 3, signal: abort.signal,
            onProgress: setRunProgress,
            onStart: (target) => updateSession(source.document.documentId, (previous) => {
              const page = previous.pages.find((item) => item.pageNumber === target) ?? freshPage(previous, target);
              return replacePage(previous, { ...page, status: 'running', error: undefined, blocks: page.blocks.filter((block) => !block.provisional) });
            }),
            run: async (target, signal) => {
              const pageRunId = `${runId}:p${target}`;
              const response = await apiFetch('/api/ai/intent-stream', {
                method: 'POST', signal, headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
                body: JSON.stringify({ documentId: source.document.documentId, pageNumber: target, sourcePageNumber: sourceNumber(source, target), instruction, labelRules, ...(opus ? { model: 'claude-opus-5-6', settings: { provider: 'anthropic' } } : { model, settings: { ...settings, apiKey } }) }),
              }, settings.apiServerUrl);
              const result = await consumeIntentStream(response, {
                pageNumber: target, labelRules,
                onStart: (value) => setActivities((items) => [...items, { phase: 'Connected', message: `${String(value.model ?? modelLabel)} · ${String(value.provider ?? (opus ? 'anthropic' : settings.provider))}`, pageNumber: target }].slice(-60)),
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
                elsewhere: tr({ ja: '抜粋と枠の位置が一致しません。原文を確認し、枠または抜粋を修正してください。', en: 'The quoted text stands elsewhere on this page.', 'zh-CN': '引用文字位于本页其他位置。' }),
                ambiguous: tr({ ja: '引用文がページ内に複数あり、この位置とは一致しません。', en: 'The quoted text appears several times, but not here.', 'zh-CN': '引用文字在本页出现多次，但不在此处。' }),
                not_printed: tr({ ja: '引用文がページの文字と一致しません。', en: 'The quoted text does not match the text of the page.', 'zh-CN': '引用文字与页面文字不一致。' }),
              }) }, pageRunId);
            },
            onComplete: (target, result) => {
              plan.set(target, 'accepted');
              updateSession(source.document.documentId, previous => {
                const old = previous.pages.find(page => page.pageNumber === target);
                const merged = reconcileIntentPage(old, { ...result, extractionInstruction: instruction, extractionFields: labelRules });
                return replacePage(previous, reviewRedefinedFields(old, merged, redefined));
              });
              if (result.usage) onUsage?.(result.provider as ProviderId | 'anthropic', result.model, result.usage);
            },
            onFailure: (target, cause) => failPage(target, cause instanceof Error ? cause.message : String(cause), 'failed'),
            onCancel: (target) => failPage(target, tr({ ja: '停止しました。このページの途中結果は未確認です。', en: 'Stopped. Partial results on this page still need review.', 'zh-CN': '已停止。此页的部分结果仍待审核。' }), 'cancelled'),
          });
          if (outcome.failedPages.length) failures.push(source.document.fileName);
      }
      if (abort.signal.aborted) setNotice(tr({ ja: '処理を停止しました。完了分は保持しています。', en: 'Stopped. Completed pages were kept.', 'zh-CN': '已停止，保留已完成的页面。' }));
      else if (batch && !failures.length) {
        const states = [...documents.values()].flatMap(plan => plan === 'failed' ? [] : [...plan.values()]);
        setNotice(tr({
          ja: '一括処理が完了しました。新規 {done}ページ、保存結果の再利用 {reused}ページ。',
          en: 'Batch complete. Processed {done} pages and reused {reused} saved pages.',
          'zh-CN': '批量处理完成。新处理 {done} 页，复用已保存结果 {reused} 页。',
        }, { done: states.filter(state => state === 'accepted').length, reused: states.filter(state => state === 'reused').length }));
      }
      if (failures.length) setError(tr({ ja: '処理が未完了の文書', en: 'Incomplete documents', 'zh-CN': '未完成的文档' }) + ' · ' + failures.join(', '));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally {
      setScope({ ids, rules: labelRules, run: { instruction, documents } });
      // A retry must use the shared prompt that launched this batch, not the last file's draft.
      if (batch) {
        setActiveId(activeId); setPageNumber(pageNumber); setSelectedId(null);
        setInstruction(instructionDraft); setLabelRuleDrafts(labelRuleDrafts);
        setRunProgress(null); setActivities([]);
      }
      setBusy(false); setBatchProgress('');
    }
  };

  const rasterCanvas = async (url: string) => {
    const image = await loadExtractionImage(url);
    const scale = Math.min(3, 2200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas is unavailable.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height); return canvas;
  };
  const rasterPage = async (number: number) => {
    const cached = previewUrls[number];
    if (!session) throw new Error('Page image is not ready.');
    const url = cached ?? createSvgPreviewUrl(await fetchPage(session.document.documentId, number));
    try { return (await rasterCanvas(url)).toDataURL('image/png'); }
    finally { if (!cached) revokeSvgPreviewUrl(url); }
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
    if (locked || !confirmedWorkspaceBlock(block)) return;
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
      const rows = [['page', 'source_page', 'category', 'label', 'note', 'text', 'latex', 'needs_review', 'provisional', 'source', 'x', 'y', 'width', 'height'], ...source.pages.flatMap((page) => page.blocks.map((block) => [page.pageNumber, page.sourcePageNumber, block.type, blockLabel(block), block.note ?? '', block.extractedText, block.latex ?? '', block.uncertain, Boolean(block.provisional), block.source ?? 'ai', block.bbox.x, block.bbox.y, block.bbox.width, block.bbox.height]))];
      download(new Blob(['\uFEFF' + rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${name}-annotations.csv`); return;
    }
    const confirmed = source.pages.flatMap((page) => page.blocks.filter(confirmedWorkspaceBlock).map((block) => ({ block, pageNumber: page.pageNumber, sourcePageNumber: page.sourcePageNumber })));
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
      const drawn = confirmed.filter(({ block }) => block.shape).length;
      if (drawn && format !== 'zip') setNotice((shown) => [shown, tr({ ja: '点・線・多角形 {count}件は外枠で書き出しました。', en: '{count} shapes were written as boxes.', 'zh-CN': '{count} 个形状已导出为外框。' }, { count: drawn })].filter(Boolean).join(' '));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const copyText = async (block: PaperBlock) => { try { await navigator.clipboard.writeText(block.latex || block.extractedText || block.note || ''); setNotice(tr({ ja: 'コピーしました。', en: 'Copied.', 'zh-CN': '已复制。' })); } catch { setNotice(tr({ ja: 'テキストを選択してコピーしてください。', en: 'Select the text to copy it.', 'zh-CN': '请选中文字后复制。' })); } };
  const statusName = (page?: PaperPageResult, number?: number) => busy && operation === 'ai' && number !== undefined && runProgress?.queuedPages.includes(number) ? tr({ ja: '待機中', en: 'Queued', 'zh-CN': '排队中' }) : page?.status === 'running' ? tr({ ja: '解析中', en: 'Running', 'zh-CN': '分析中' }) : page?.status === 'incomplete' ? tr({ ja: '未完了', en: 'Incomplete', 'zh-CN': '未完成' }) : page?.status === 'manual' ? tr({ ja: '手動注釈', en: 'Manual', 'zh-CN': '手动注释' }) : page?.generatedAt ? tr({ ja: '解析済み', en: 'Analyzed', 'zh-CN': '已分析' }) : tr({ ja: '未解析', en: 'Not analyzed', 'zh-CN': '未分析' });
  const pageCountLabel = (count: number) => tr({ ja: '{count}ページ', en: count === 1 ? '{count} page' : '{count} pages', 'zh-CN': '{count} 页' }, { count });
  const providerName = opus ? 'Anthropic' : settings.provider === 'codex-app-server' ? 'Codex App Server' : settings.provider === 'azure-openai' ? 'Azure OpenAI' : settings.provider === 'openai-compatible' ? 'Compatible API' : 'OpenAI API';
  // Word-style "next change": one queue across every page, in reading order.
  const reviewQueue = session ? session.pages.flatMap((page) => page.blocks.map((block, index) => ({ pageNumber: page.pageNumber, index, id: block.id, pending: needsReview(block) })).filter((item) => item.pending)) : [];
  const reviewCount = reviewQueue.length;
  const pagePendingCount = reviewQueue.filter((item) => item.pageNumber === pageNumber).length;
  const searching = searchQuery.trim().length > 0;
  const searchMatches = useMemo(() => session ? searchAnnotations(session.pages, searchQuery) : [], [session, searchQuery]);
  const openMatch = (match: { pageNumber: number; block: PaperBlock }) => {
    if (navigationLocked) return;
    if (match.pageNumber !== pageNumber) movePage(match.pageNumber);
    setSearchQuery(''); setFilter('all'); setShowBoxes(true); setActiveTool('select'); focusBlock(match.block.id);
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
    setFilter('all'); setShowBoxes(true); focusBlock(next.id);
  };
  const confirmBlock = (block: PaperBlock) => updateBlock(block.id, { uncertain: false, provisional: false, uncertaintyReason: '' });
  const chooseTool = (tool: ManualTool) => { setActiveTool(tool); setShapesOpen(false); setSpot(null); };
  const stepAnnotation = (direction: 1 | -1) => {
    if (!visibleBlocks.length) return;
    const current = visibleBlocks.findIndex((block) => block.id === selectedId);
    const next = visibleBlocks[current < 0 ? (direction > 0 ? 0 : visibleBlocks.length - 1) : (current + direction + visibleBlocks.length) % visibleBlocks.length];
    selectBlock(next);
  };
  // Figma-style single-key shortcuts; ignored while typing or while a dialog is open.
  const shortcutHandler = useRef<(event: KeyboardEvent) => void>(() => undefined);
  shortcutHandler.current = (event) => {
    if (!session || event.defaultPrevented || event.altKey || document.querySelector('dialog[open]')) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="menu"]') || document.querySelector('[role="dialog"]')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.metaKey || event.ctrlKey) {
      if (key !== 'z' || event.shiftKey || !lastUndo) return;
      undoLast(); event.preventDefault(); return;
    }
    const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
    if (event.shiftKey && nudge && selected && !locked) {
      updateBlock(selected.id, { bbox: moveBox(selected.bbox, nudge[0] * .005, nudge[1] * .005) }); event.preventDefault(); return;
    }
    if (key === 'Escape') {
      if (activeTool !== 'select') chooseTool('select'); else if (spot) setSpot(null); else if (selectedId) setSelectedId(null); else return;
    } else if ((key === 'v' || key === 'r' || key === 'n' || key === 'e' && pageElements.length) && activePage && !locked) chooseTool(key === 'v' ? 'select' : key === 'r' ? 'rectangle' : key === 'n' ? 'note' : 'element');
    else if ((key === 'ArrowLeft' || key === 'PageUp') && !navigationLocked) movePage(pageNumber - 1);
    else if ((key === 'ArrowRight' || key === 'PageDown') && !navigationLocked) movePage(pageNumber + 1);
    else if (key === 'j' || key === 'k') stepAnnotation(key === 'j' ? 1 : -1);
    else if ((key === 'Delete' || key === 'Backspace') && selected && !locked) deleteBlock(selected.id);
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
  };
  const activeShape = shapeKinds.find((kind) => kind === activeTool);
  const pageElements = elements.get(pageNumber) ?? noElements;
  const capabilities = session ? documentCapabilities(session.document) : null;
  const readText = session?.document.pages.every((page) => elements.has(page.pageNumber)) ? [...elements.values()].some((page) => page.length > 0) : null;
  const previewReady = Object.keys(previewUrls).length;
  const previewFailed = Object.keys(previewErrors).filter(number => !previewUrls[Number(number)]).length;
  const examples = [
    [tr({ ja: '期限と金額', en: 'Dates and amounts', 'zh-CN': '期限与金额' }), tr({ ja: '期限と合計金額を別々に囲み、日付と金額を原文どおりに抜き出してください。', en: 'Mark deadlines and totals separately. Extract the dates and amounts exactly as printed.', 'zh-CN': '分别框选截止日期与合计金额，按原文提取日期和金额。' })],
    [tr({ ja: '重要な数値', en: 'Key figures', 'zh-CN': '关键数字' }), tr({ ja: '重要な数値を囲み、項目名をラベルにして、単位と対象期間をメモに残してください。', en: 'Mark key figures. Label each with its name and note the units and reporting period.', 'zh-CN': '框选关键数字，以项目名为标签并备注单位和期间。' })],
    [tr({ ja: '担当と作業', en: 'Action items', 'zh-CN': '待办事项' }), tr({ ja: '対応が必要な作業を囲み、明記されている担当者と期限をメモに残してください。', en: 'Mark action items and note the owners and deadlines explicitly stated.', 'zh-CN': '框选待办事项，注明原文中明确的负责人和截止日期。' })],
  ];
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
      <span className="ocr-run-detail">{!busy && !troubled ? tr({ ja: '全{total}ページ中 {count}ページ処理 · {seconds}秒', en: finished < (session?.document.pageCount ?? 0) ? '{count} of {total} pages processed · {seconds}s' : '{count}/{total} complete · 0 failed · {seconds}s', 'zh-CN': '已处理 {count}/{total} 页 · {seconds} 秒' }, { count: finished, total: session?.document.pageCount ?? finished, seconds: elapsedSeconds }) : tr({ ja: '完了 {done}/{total} · 失敗 {failed} · 停止 {cancelled} · {seconds}秒', en: '{done}/{total} complete · {failed} failed · {cancelled} stopped · {seconds}s', 'zh-CN': '已完成 {done}/{total} · 失败 {failed} · 停止 {cancelled} · {seconds} 秒' }, { done: runProgress.completedPages.length, total: runProgress.total, failed: runProgress.failedPages.length, cancelled: runProgress.cancelledPages.length, seconds: elapsedSeconds })}</span>
      {busy && latestActivity && <span className="ocr-live-activity" aria-live="polite">P.{latestActivity.pageNumber} · {latestActivity.message}</span>}
      {(runProgress.activePages.length > 0 || runProgress.failedPages.length > 0) && <div className="ocr-active-pages">{runProgress.activePages.map((number) => <button key={number} aria-pressed={number === pageNumber} onClick={() => movePage(number)}>{tr({ ja: 'ページ{page}', en: 'Page {page}', 'zh-CN': '第 {page} 页' }, { page: session ? sourceNumber(session, number) : number })}</button>)}{runProgress.failedPages.map((number) => <button className="is-failed" key={number} onClick={() => movePage(number)}>{tr({ ja: '未完了 · ページ{page}', en: 'Incomplete · page {page}', 'zh-CN': '未完成 · 第 {page} 页' }, { page: session ? sourceNumber(session, number) : number })}</button>)}</div>}
    </div>;
  })() : null;

  const collectSaved = (entries: LibraryEntry[]) => {
    setError(''); setNotice('');
    // A failed collection must not leave the previous selection ready to export.
    setScope({ ids: [], rules: [] });
    if (entries.some(entry => !entry.layout && /\.(docx|pptx|xlsx)$/i.test(entry.fileName))) {
      setError(tr({ja:'更新前の文書を一度開き、配置を確認してから集計してください。', en:'Open older documents once to check their layout before collecting results.', 'zh-CN':'请先打开旧文档并检查版式再汇总。'})); return;
    }
    const fields = entries.flatMap(item=>item.pages.map(page=>page.extractionFields)).filter((rules): rules is HumanLabelRule[]=>!!rules?.length);
    const rules = preparedLabelRules.rules.length ? preparedLabelRules.rules : fields[0];
    if (preparedLabelRules.issue || !rules || !fields.some(item => sameFields(item, rules))) {
      setError(tr({ja:'一致する抽出結果がありません。抽出項目と定義を確認してください。',en:'No results match these field definitions.', 'zh-CN':'没有匹配的提取结果。'})); return;
    }
    setScope({ids:entries.map(item=>item.id), rules});
    setNotice(tr({ja:'保存結果を集計しました。「抽出項目」から書き出すか「分析資料」を開いてください。',en:'Saved results are ready in Extraction fields and Analysis report.', 'zh-CN':'已汇总保存的结果，可导出或分析。'}));
  };
  const revealSource = (id:string, page:number, blockId:string) => {
    const entry = library.entries.find(item=>item.id===id);
    if (entry) { void openSaved(entry, {page,blockId}); return; }
    const item = sessions.find(item=>item.document.documentId===id);
    if (item) {
      followDocument(id); restoreDraft(library.entryForDocument(id)); openSession(item);
      setPageNumber(page); setSelectedId(blockId); setShowBoxes(true);
    }
  };
  const results = useMemo(() => {
    const selection = scope ?? (session && {
      ids: [resultId(session.document.documentId)], rules: latestFields(session.pages) ?? [],
    });
    if (!selection?.rules.length) return { rules: [], rows: [], names: [] };
    const docs = selection.ids.flatMap(id => {
      const saved = library.entries.find(item => item.id === id);
      const live = sessions.find(item => resultId(item.document.documentId) === id);
      const doc = live?.document ?? saved;
      if (!doc) return [];
      return [scopedDocument({
        id, fileName: doc.fileName, sourceHash: doc.sourceHash ?? '', pageCount: doc.pageCount,
        sourcePages: live?.paper.sourcePages, pages: live?.pages ?? saved?.pages ?? [],
      }, selection)];
    });
    return { rules: selection.rules, rows: extractionRows(docs, selection.rules), names: docs.map(doc => doc.fileName) };
  }, [sessions, scope, session, library.entries, library.entryForDocument]);
  const { rows } = results;
  const resultInfo = results.names.length ? [
    results.names.join(' · '),
    results.rules.map(rule => rule.name).join(' / '),
    tr({ ja: '値 {n}件', en: 'Values {n}', 'zh-CN': '值 {n} 个' }, { n: rows.filter(row => row.record === 'value').length }),
    tr({ ja: '未完了・対象外 {n}ページ', en: 'Incomplete or outside scope {n} pages', 'zh-CN': '未完成或未选中 {n} 页' },
      { n: rows.filter(row => row.record === 'page').length }),
  ].join(' · ') : undefined;
  const exportFields = (format: 'json'|'csv') => {
    const json = format === 'json';
    const text = json ? JSON.stringify({fields:results.rules,coordinates:'normalized top-left x, y, width, height', rows}, null, 2) : '\uFEFF'+extractionCsv(rows);
    download(new Blob([text], {type: json ? 'application/json' : 'text/csv;charset=utf-8'}), 'extraction.'+format);
  };
  const prior = session && library.entryForDocument(session.document.documentId)?.previousLayouts;
  const openItemCount = sessions.length + videos.length;
  const fileList = openItemCount > 1 ? <div className="ocr-file-list" aria-label={tr({ ja: '開いているファイル', en: 'Open files', 'zh-CN': '已打开的文件' })}>
    {sessions.map((item) => { const current = !activeVideo && item.document.documentId === activeId; return <button key={item.document.documentId} className={current ? 'is-selected' : ''} aria-current={current ? 'true' : undefined} disabled={locked} onClick={() => { setActiveVideoId(null); setActiveId(item.document.documentId); followDocument(item.document.documentId); restoreDraft(library.entryForDocument(item.document.documentId)); setPageNumber(1); setSelectedId(null); setFilter('all'); setZoom(1); setActivities([]); setError(''); setRunProgress(null); setComposerPinned(false); }}><FileText size={14} /><span title={item.document.fileName}>{item.document.fileName}</span></button>; })}
    {videos.map((item) => { const current = item.id === activeVideoId; return <button key={item.id} className={current ? 'is-selected' : ''} aria-current={current ? 'true' : undefined} disabled={locked} onClick={() => { setActiveVideoId(item.id); setError(''); }}><Film size={14} /><span title={item.fileName}>{item.fileName}</span></button>; })}
  </div> : null;

  return <div className={`ocr-shell ocr-doc-dropzone${dragging ? ' is-dragging' : ''}`} data-testid="paper-ocr-workspace"
    onDragEnter={(event) => { if (event.dataTransfer.types.includes('Files') && !document.querySelector('dialog[open]')) { event.preventDefault(); dragDepth.current++; setDragging(true); } }}
    onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
    onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }} onDrop={dropFiles}>
    <header className="ocr-topbar">
      <div className="ocr-brand">
        {onBack && <button className="ocr-icon-button" onClick={onBack} disabled={locked} aria-label={tr({ ja: '戻る', en: 'Back', 'zh-CN': '返回' })}><ArrowLeft size={18} /></button>}
        <span className="brand-mark"><ScanLine size={16} /></span><strong>Astra Annotator</strong>
        {(session || activeVideo) && <><span className="ocr-brand-divider" aria-hidden="true">/</span><span className="ocr-breadcrumb" title={activeVideo?.fileName ?? session?.document.fileName}>{activeVideo?.fileName ?? session?.document.fileName}</span></>}
      </div>
      <div className="ocr-header-actions">
        <button className="ocr-bench-open" disabled={locked} aria-haspopup="dialog" onClick={()=>setBench('open')}><Activity size={15}/>{tr({ja:'実験ノート',en:'Experiments','zh-CN':'实验笔记'})}</button>
        {desktop && <DesktopLibrary entries={library.entries} openIds={library.openIds} disabled={locked} instruction={instruction + (preparedLabelRules.rules.length ? '\n' + preparedLabelRules.rules.map(r => [r.name, r.description].filter(Boolean).join(' · ')).join('\n') : '')} provider={providerName + ' · ' + modelLabel} canRun={!preparedLabelRules.issue && !!instruction.trim() && !activeVideo} onOpen={entry=>void openSaved(entry)} onDelete={entry=>void library.remove(entry.id)} onCollect={collectSaved} onRun={(entries,resume)=>void runIntent(entries,resume)} />}
        {!activeVideo && <ExtractionFields rules={preparedLabelRules.rules} resultInfo={resultInfo} disabled={locked} canExport={!locked && !!rows.length} onExport={exportFields} onApply={rules => {
          setLabelRuleDrafts(rules.map(rule => ({...rule,id:crypto.randomUUID()})));
          if (rules.length && (!instructionDraft?.trim() || instructionDraft === starterInstruction)) setInstruction(tr({ja:'定義した項目ごとに該当する値をすべて囲み、値は単位を含め原文どおりに抜き出してください。根拠のない項目は省き、補足はメモに記載してください。',en:'Extract all matching values exactly, including units. Mark each occurrence, omit absent fields and put context in notes.', 'zh-CN':'按字段框选所有匹配的值，原样提取并保留单位。缺失的字段略过，补充信息放入备注。'}));
          setComposerPinned(true);
        }}/>}
        {opusAvailable && <span hidden={!!activeVideo}><AnalysisDialog onUsage={onUsage} onSource={revealSource} rows={rows} disabled={locked} apiServerUrl={settings.apiServerUrl} /></span>}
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
    {desktop && <div className="desktop-save-bar" role="status">
      <span>{batchProgress || (library.status.state === 'error' ? tr({ja:'保存できませんでした',en:'Save failed','zh-CN':'保存失败'}) : library.status.state === 'saving' ? tr({ja:'保存中…',en:'Saving…','zh-CN':'保存中…'}) : tr({ja:'文書と注釈をこの端末に自動保存',en:'Documents and annotations autosave on this device','zh-CN':'文档和标注自动保存在本设备'}))}</span>
      {batchProgress && busy && !runProgress && <button onClick={() => abortRef.current?.abort()}>
        {tr({ ja: '停止', en: 'Stop', 'zh-CN': '停止' })}
      </button>}
      {session && prior?.length ? <button onClick={() => download(new Blob([JSON.stringify({fileName:session.document.fileName, sourceHash: session.document.sourceHash, previousLayouts:prior},null,2)],{type:'application/json'}), session.document.fileName+'-previous.json')}>{tr({ja:'旧配置のJSON',en:'Previous layout JSON','zh-CN':'旧版式 JSON'})}</button> : null}
      {library.status.state === 'error' && <button onClick={()=>void library.retry()}>{tr({ja:'再試行',en:'Retry','zh-CN':'重试'})}</button>}
      {session && library.entryForDocument(session.document.documentId) && <button disabled={locked} onClick={async () => {
        setLoading(true);
        try { if (!await library.flush()) return; }
        finally { setLoading(false); }
        const remaining = sessions.filter(item=>item !== session);
        setSessions(current => current.filter(item => item.document.documentId !== session.document.documentId));
        if (remaining.length) { const next = remaining[0]; followDocument(next.document.documentId); restoreDraft(library.entryForDocument(next.document.documentId)); openSession(next); }
        else { setActiveId(null); setScope(null); setRunProgress(null); setInstruction(null); setLabelRuleDrafts([]); }
      }}>{tr({ja:'文書を閉じる',en:'Close document','zh-CN':'关闭文档'})}</button>}
    </div>}
    <input ref={fileRef} className="visually-hidden" data-testid="document-file-input" type="file" multiple accept={acceptFiles} onChange={(event) => void openFiles(Array.from(event.target.files ?? []))} />
    <div className={`ocr-workspace${session || activeVideo ? '' : ' is-empty'}`}>
      {activeVideo && <VideoWorkspace onPoseStudy={file=>{setBenchFiles([file]);setBench('open')}} session={activeVideo} settings={settings} apiKey={apiKey} headerSlot={headerSlot} sidebarList={fileList} onUpdate={updateVideo} onOpenFile={() => fileRef.current?.click()} onOpenSettings={onOpenSettings} onUsage={onUsage} onBusyChange={setVideoBusy}
        onSampleReference={() => createSampleClip({ operators: ['veteran', 'veteran', 'veteran'], seed: 11 }).track} />}
      {session && <aside className="ocr-documents" aria-label={tr({ ja: '文書とページ', en: 'Document and pages', 'zh-CN': '文档与页面' })}>
        <div className="ocr-doc-head">
          <h1 title={session.document.fileName}>{session.document.fileName}</h1>
          <p className="ocr-file-meta">{session.document.fileType.toUpperCase()} · {pageCountLabel(session.document.pageCount)}{session.paper.sourceUrl && <> · <a className="ocr-source" href={session.paper.sourceUrl} target="_blank" rel="noreferrer">{tr({ ja: '原文', en: 'Source', 'zh-CN': '原文' })}<ExternalLink size={11} /></a></>}</p>
          {session.document.progressivePreview && <p className="ocr-file-meta" role="status" data-testid="preview-progress">{tr({ ja: '表示済み {ready}/{total} · 失敗 {failed} · 未読込 {pending}', en: '{ready}/{total} previews ready · {failed} failed · {pending} not loaded', 'zh-CN': '预览就绪 {ready}/{total} · 失败 {failed} · 未加载 {pending}' }, { ready: previewReady, total: session.document.pageCount, failed: previewFailed, pending: Math.max(0, session.document.pageCount - previewReady - previewFailed) })}</p>}
          {capabilities && <details className="ocr-capabilities"><summary>{tr({ ja: 'この表示について', en: 'About this view', 'zh-CN': '关于此显示' })}</summary><dl data-testid="document-capabilities">
            <dt>{tr({ ja: '配置', en: 'Layout', 'zh-CN': '版式' })}</dt><dd>{{ original: tr({ ja: '元のまま', en: 'Original', 'zh-CN': '原样' }), reflowed: tr({ ja: '組み直し', en: 'Reflowed', 'zh-CN': '重新排版' }), picture: tr({ ja: '画像', en: 'Picture', 'zh-CN': '图片' }) }[capabilities.layout]}</dd>
            <dt>{tr({ ja: '元の要素', en: 'Source', 'zh-CN': '源元素' })}</dt><dd>{session.document.progressivePreview || readText === false || capabilities.elements === 'none' ? tr({ ja: '位置のみ', en: 'Position only', 'zh-CN': '仅位置' }) : capabilities.elements === 'ids' ? tr({ ja: '文字とID', en: 'Text and IDs', 'zh-CN': '文字和 ID' }) : tr({ ja: '文字', en: 'Text', 'zh-CN': '文字' })}</dd>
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
            <span className="ocr-thumbnail-image" style={{ aspectRatio: String(Math.max(0.65, Math.min(1.8, page.width / page.height))) }}>{previewUrls[page.pageNumber] ? <img src={previewUrls[page.pageNumber]} alt="" /> : <FileText size={22} />}</span>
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
            <div className="ocr-shape-menu" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setShapesOpen(false); }} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setShapesOpen(false); } }}>
              <button disabled={!activePage || locked} className={activeShape ? 'is-active' : ''} aria-haspopup="menu" aria-expanded={shapesOpen} title={tr({ ja: '図形', en: 'Shapes', 'zh-CN': '形状' })} aria-label={tr({ ja: '図形', en: 'Shapes', 'zh-CN': '形状' })} onClick={() => setShapesOpen(!shapesOpen)}>{activeShape ? shapeTools[activeShape].icon : <Shapes size={15} />}<ChevronDown size={12} /></button>
              {shapesOpen && <div role="menu">{shapeKinds.map((kind) => <button key={kind} role="menuitemradio" aria-checked={activeTool === kind} onClick={() => chooseTool(kind)}>{shapeTools[kind].icon}{shapeTools[kind].text}</button>)}</div>}
            </div>
            {selected && <><i aria-hidden="true" /><button disabled={locked || !confirmedWorkspaceBlock(selected)} onClick={() => void cropBlock(selected)} title={tr({ ja: '選択した範囲をPNGで保存', en: 'Save the selected region as PNG', 'zh-CN': '将所选区域保存为 PNG' })}><Download size={14} /><span>PNG</span></button></>}
          </div>
          <div className="ocr-pager">
            <button disabled={pageNumber <= 1 || navigationLocked} onClick={() => movePage(pageNumber - 1)} aria-label={tr({ ja: '前のページ', en: 'Previous page', 'zh-CN': '上一页' })} title="←"><ChevronLeft size={16} /></button>
            <span><b>{pageNumber}</b> / {session.document.pageCount}{sourcePage !== pageNumber && <small> · p.{sourcePage}</small>}</span>
            <button disabled={pageNumber >= session.document.pageCount || navigationLocked} onClick={() => movePage(pageNumber + 1)} aria-label={tr({ ja: '次のページ', en: 'Next page', 'zh-CN': '下一页' })} title="→"><ChevronRight size={16} /></button>
          </div>
          <div className="ocr-view-controls">
            <button className={showBoxes ? 'is-active' : ''} onClick={() => setShowBoxes(!showBoxes)} aria-pressed={showBoxes} aria-label={tr({ ja: '注釈を表示', en: 'Show annotations', 'zh-CN': '显示注释' })} title={tr({ ja: '注釈を表示', en: 'Show annotations', 'zh-CN': '显示注释' })}><Eye size={15} /></button>
            <i aria-hidden="true" />
            <button onClick={() => setZoom(Math.max(.6, zoom - .2))} aria-label={tr({ ja: '縮小', en: 'Zoom out', 'zh-CN': '缩小' })}><ZoomOut size={15} /></button>
            <span className="ocr-zoom-value">{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom(Math.min(3, zoom + .2))} aria-label={tr({ ja: '拡大', en: 'Zoom in', 'zh-CN': '放大' })}><ZoomIn size={15} /></button>
            <button className={fitMode === 'width' && zoom === 1 ? 'is-active' : ''} aria-pressed={fitMode === 'width' && zoom === 1} onClick={() => setFitMode('width')} aria-label={tr({ ja: '幅に合わせる', en: 'Fit width', 'zh-CN': '适合宽度' })} title={tr({ ja: '幅に合わせる', en: 'Fit width', 'zh-CN': '适合宽度' })}><MoveHorizontal size={15} /></button>
            <button className={fitMode === 'page' && zoom === 1 ? 'is-active' : ''} aria-pressed={fitMode === 'page' && zoom === 1} onClick={() => setFitMode('page')} aria-label={tr({ ja: 'ページ全体', en: 'Fit page', 'zh-CN': '适合页面' })} title={tr({ ja: 'ページ全体', en: 'Fit page', 'zh-CN': '适合页面' })}><Maximize2 size={15} /></button>
          </div>
        </div>}
        {session && activeTool !== 'select' && <div className="ocr-draw-hint" role="status">{activeShape ? shapeTools[activeShape].hint : activeTool === 'element' ? tr({ ja: 'クリックして文字を選ぶ', en: 'Click a piece of text', 'zh-CN': '点击选择文字' }) : activeTool === 'note' ? tr({ ja: 'クリックしてメモを置く', en: 'Click to place a note', 'zh-CN': '点击放置备注' }) : tr({ ja: 'ドラッグして範囲を囲む', en: 'Drag to mark a region', 'zh-CN': '拖动以框选区域' })}<kbd>Esc</kbd></div>}
        <div className="ocr-page-viewport" data-reference={!!referenceBlock&&referenceBlock===selectedId} onPointerDownCapture={()=>setReferenceBlock(null)}>
          {loading ? <div className="ocr-loading"><LoaderCircle className="spin" size={25} />{tr({ ja: '文書を開いています', en: 'Opening document', 'zh-CN': '正在打开文档' })}</div> : !session ? <div className="ocr-welcome">
            <img src={assetUrl('/images/document-sculpture.png')} alt="" />
            <h1>{tr({ ja: '文書に注釈を付ける', en: 'Your documents. Your direction.', 'zh-CN': '为文档添加标注' })}</h1>
            <p>{tr({ ja: 'AI に探したい内容を伝えるか、自分で範囲を囲んでメモを残せます。', en: 'Ask AI to find details or mark a region and leave a note yourself.', 'zh-CN': '让 AI 查找所需信息，或手动框选区域并添加备注。' })}</p>
            <div className="ocr-welcome-drop">
              <div className="ocr-formats">{([['PDF', FileText], ['Word', FileText], ['Excel', FileSpreadsheet], ['PowerPoint', Presentation]] as const).map(([name, Icon]) => <span key={name}><Icon size={18} />{name}</span>)}</div>
              <div className="ocr-welcome-actions"><button className="ocr-button ocr-dark" onClick={() => fileRef.current?.click()}><Upload size={15} />{tr({ ja: '文書を開く', en: 'Open document', 'zh-CN': '打开文档' })}</button></div>
              <small>{tr({ ja: 'ここにドロップ · 計測CSV、画像、動画にも対応', en: 'Drop files here · CSV logs, images and videos supported', 'zh-CN': '拖入文件 · 也支持 CSV 日志、图片和视频' })}</small>
            </div>
            <div className="ocr-samples"><button className="ocr-button" onClick={() => void loadDemo()} data-testid="load-paper-demo">{tr({ ja: '論文デモを見る', en: 'Explore a paper', 'zh-CN': '查看论文演示' })}</button><button className="ocr-button" onClick={loadVideoDemo} data-testid="load-video-demo"><Film size={15} />{tr({ ja: '動画のサンプルを見る', en: 'Try a video sample', 'zh-CN': '查看视频示例' })}</button></div>
          </div> : activePage && previewUrls[pageNumber] ? <PageSurface key={`${session.document.documentId}:${pageNumber}`} image={previewUrls[pageNumber]!} alt={`${session.document.fileName} — ${tr({ ja: 'ページ', en: 'Page', 'zh-CN': '页面' })} ${sourcePage}`} width={activePage.width} height={activePage.height}
            blocks={visibleBlocks} showBoxes={showBoxes} selectedId={selectedId} hoveredId={hoveredId} tool={activeTool} editable={!locked&&(!referenceBlock||referenceBlock!==selectedId)} zoom={zoom} fit={fitMode} language={language}
            onSelect={selectBlock} onHover={setHoveredId} onDrawStart={() => { setSelectedId(null); setShowBoxes(true); }} onCreate={createBlock} onMove={(id, bbox) => updateBlock(id, { bbox })} elements={pageElements} onPick={(element) => createBlock(element.boundingBox, undefined, element.text)} spot={spot?.pageNumber === pageNumber ? spot.bbox : null} /> : <div className="ocr-loading">{previewErrors[pageNumber] ? <><FileText size={25} /><span>{previewErrors[pageNumber].message}</span>{previewErrors[pageNumber].code === 'PREVIEW_CAPACITY' && <button className="ocr-button" data-testid="release-preview-cache" disabled={locked} onClick={() => void releasePreviewCache()}>{tr({ ja: 'プレビューを解放してこのページを再読込', en: 'Free previews and reload this page', 'zh-CN': '释放预览并重新加载此页' })}</button>}</> : <><LoaderCircle className="spin" size={25} /><span>{tr({ ja: 'ページを準備しています', en: 'Preparing page', 'zh-CN': '正在准备页面' })}</span></>}</div>}
        </div>
      </main>}
      {session && <aside className="ocr-inspector" aria-label={tr({ ja: '指示と注釈', en: 'Instruction and annotations', 'zh-CN': '指令与注释' })}>
        {composerOpen ? <section className="ocr-instruction">
          <div className="ocr-inspector-heading"><h2>{tr({ ja: '何を見つけますか？', en: 'What do you need?', 'zh-CN': '你想找到什么？' })}</h2>{hasAiResults && !locked && <button className="ocr-text-button" onClick={() => setComposerPinned(false)}>{tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })}</button>}</div>
          <label className="visually-hidden" htmlFor="ocr-instruction">{tr({ ja: '指示', en: 'Instruction', 'zh-CN': '指令' })}</label>
          <textarea id="ocr-instruction" value={instruction} maxLength={4000} disabled={locked} onChange={(event) => setInstruction(event.target.value)} placeholder={tr({ ja: '例：期限と金額を囲み、確認事項をメモして', en: 'For example: mark deadlines and amounts, and note anything to check.', 'zh-CN': '例如：标出截止日期和金额，并注明需要检查的事项。' })} />
          {!preparedLabelRules.rules.length && !hasAiResults && (instructionDraft === null || !instruction.trim() || examples.some(([, text]) => text === instruction)) &&
            <div className="ocr-examples">{examples.map(([label, text]) => <button key={label} disabled={locked} aria-pressed={instruction === text} onClick={() => setInstruction(text)}>{label}</button>)}</div>}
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
          {opusAvailable && <label className="ocr-opus"><input type="checkbox" checked={useOpus} disabled={locked} onChange={event => setUseOpus(event.target.checked)} /> {tr({ ja: 'Claude Opus 5.6 を使う', en: 'Use Claude Opus 5.6 for document annotations', 'zh-CN': '使用 Claude Opus 5.6 标注文档' })}</label>}
          <div className="ocr-run-row">
            <div className="ocr-run-scope">
              {session.document.pageCount > 1 && <select aria-label={tr({ ja: '処理範囲', en: 'Page range', 'zh-CN': '处理范围' })} disabled={locked} value={currentOnly ? 'current' : 'all'} onChange={event => setCurrentOnly(event.target.value === 'current')}>
                <option value="all">{tr({ ja: '全{n}ページ', en: 'All {n} pages', 'zh-CN': '全部 {n} 页' }, { n: session.document.pageCount })}</option>
                <option value="current">{tr({ ja: 'このページのみ', en: 'Current page', 'zh-CN': '仅当前页' })}</option>
              </select>}
              <span>{opus ? tr({ ja: 'Anthropic に送信', en: 'Send to Anthropic', 'zh-CN': '发送至 Anthropic' }) : providerName}</span>
            </div>
            <button className={`ocr-button${composerOpen ? ' ocr-dark' : ''}`} data-testid="run-document" disabled={locked || !instruction.trim() || Boolean(preparedLabelRules.issue)} onClick={() => void runIntent()}>{aiRunning ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}{hasAiResults ? tr({ ja: 'もう一度実行', en: 'Run again', 'zh-CN': '重新运行' }) : tr({ ja: '実行', en: 'Run', 'zh-CN': '运行' })}</button>
          </div>
        </section> : <section className="ocr-instruction-summary">
          <p title={instruction}>{instruction}</p>
          <button className="ocr-button ocr-compact" disabled={locked} onClick={() => setComposerPinned(true)}><Pencil size={13} />{tr({ ja: currentOnly && !pageResult?.generatedAt ? 'このページに注釈' : '指示を編集', en: currentOnly && !pageResult?.generatedAt ? 'Annotate page' : 'Edit instruction', 'zh-CN': currentOnly && !pageResult?.generatedAt ? '标注本页' : '编辑指令' })}</button>
        </section>}
        {runStatus}
        {pageResult?.status === 'incomplete' && <div className="ocr-incomplete-note" role="status"><strong>{tr({ ja: 'このページは未完了です', en: 'This page is incomplete', 'zh-CN': '此页尚未完成' })}</strong><p>{pageResult.error}</p></div>}
        <section className="ocr-review">
          {reviewCount > 0 ? <div className="ocr-review-bar"><span><CircleAlert size={15} />{tr({ ja: '要確認', en: 'To review', 'zh-CN': '待审核' })}<b>{reviewCount}</b></span><span className="ocr-review-actions"><button className={`ocr-button${composerOpen ? '' : ' ocr-dark'}`} disabled={navigationLocked} onClick={goToNextReview}>{tr({ ja: '次の要確認へ', en: 'Next to review', 'zh-CN': '下一条待审核' })}<ArrowRight size={14} /></button></span></div>
            : allBlocks.length > 0 && <div className="ocr-review-bar is-done"><span><CircleCheck size={15} />{tr({ ja: '書き出し対象（文書全体）', en: 'Ready to export across pages', 'zh-CN': '全文可导出标注' })}<b>{confirmedCount}</b></span></div>}
          <div className="ocr-results-heading"><h3>{tr({ ja: '注釈', en: 'Annotations', 'zh-CN': '注释' })}<span>{searching ? searchMatches.length : pageResult?.blocks.length ?? 0}</span></h3><small>{searching ? tr({ ja: '文書全体', en: 'Whole document', 'zh-CN': '整个文档' }) : tr({ ja: 'このページ', en: 'This page', 'zh-CN': '本页' })}</small><button className="ocr-text-button" data-testid="open-checks" disabled={locked} onClick={() => setChecksOpen(true)}>{tr({ ja: 'チェック手順', en: 'Check steps', 'zh-CN': '检查步骤' })}</button><button className="ocr-icon-button" disabled={locked} title={tr({ ja: '注釈を読み込む', en: 'Load annotations', 'zh-CN': '载入注释' })} aria-label={tr({ ja: '注釈を読み込む', en: 'Load annotations', 'zh-CN': '载入注释' })} onClick={() => annotationFileRef.current?.click()}><FolderInput size={15} /></button><input ref={annotationFileRef} className="visually-hidden" data-testid="annotation-file-input" type="file" accept=".json,.jsonl" aria-label={tr({ ja: '注釈ファイル', en: 'Annotation file', 'zh-CN': '注释文件' })} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void openAnnotations(file); }} /></div>
          {(allBlocks.length > 0 || readText) && <div className="ocr-search"><Search size={14} aria-hidden="true" /><input ref={searchRef} type="search" value={searchQuery} placeholder={tr({ ja: '注釈と本文を検索', en: 'Search annotations and text', 'zh-CN': '搜索注释和正文' })} aria-label={tr({ ja: '注釈と本文を検索', en: 'Search annotations and text', 'zh-CN': '搜索注释和正文' })} onChange={(event) => setSearchQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && searchMatches[0]) { event.preventDefault(); openMatch(searchMatches[0]); } else if (event.key === 'Enter') event.currentTarget.closest('.ocr-review')?.querySelector<HTMLButtonElement>('.is-region')?.click(); else if (event.key === 'Escape') { event.preventDefault(); setSearchQuery(''); event.currentTarget.blur(); } }} /><kbd aria-hidden="true">/</kbd></div>}
          {searching ? <div className="ocr-search-results" role="list">{searchMatches.length ? searchMatches.map((match) => <button key={`${match.pageNumber}:${match.block.id}`} role="listitem" className="ocr-search-result" disabled={navigationLocked} style={{ '--block-color': paperBlockColors[match.block.type] } as CSSProperties} onClick={() => openMatch(match)}><span className="ocr-search-page">P.{match.pageNumber}</span><span className="ocr-search-body"><b><span className="ocr-result-number">{match.index + 1}</span>{match.block.label || tr(kindNames[match.block.type])}</b><small>{match.snippet}</small></span>{needsReview(match.block) && <span className="ocr-review-badge">{tr({ ja: '要確認', en: 'Review', 'zh-CN': '待审核' })}</span>}</button>) : null}<Suspense fallback={null}><RegionResults query={searchQuery} elements={elements} pages={session.document.pages} images={previewUrls} disabled={navigationLocked} onOpen={openRegion} /></Suspense></div> : <>
          {(filter !== 'all' || new Set(pageResult?.blocks.map(block => block.type)).size > 1) && <div className="ocr-filters" role="group" aria-label={tr({ ja: '結果を絞り込み', en: 'Filter results', 'zh-CN': '筛选结果' })}><button className={filter === 'all' ? 'is-selected' : ''} aria-pressed={filter === 'all'} onClick={() => { setFilter('all'); setSelectedId(null); }}>{tr({ ja: 'すべて', en: 'All', 'zh-CN': '全部' })}</button>{kinds.filter((kind) => pageResult?.blocks.some((block) => block.type === kind)).map((kind) => <button key={kind} className={filter === kind ? 'is-selected' : ''} onClick={() => { setFilter(kind); setSelectedId(null); }} aria-pressed={filter === kind}><i style={{ background: paperBlockColors[kind] }} />{tr(kindNames[kind])}</button>)}</div>}
          <div className="ocr-results" ref={resultListRef}>{visibleBlocks.length ? visibleBlocks.map((block, index) => {
            const open = selectedId === block.id; const pending = needsReview(block);
            return <article className={`ocr-result${open ? ' is-selected' : ''}${block.provisional ? ' is-provisional' : ''}${pending ? ' needs-review' : ''}${hoveredId === block.id ? ' is-hovered' : ''}`} key={block.id} data-block-id={block.id} style={{ '--block-color': paperBlockColors[block.type] } as CSSProperties} onMouseEnter={() => setHoveredId(block.id)} onMouseLeave={() => setHoveredId(null)}>
              <button className="ocr-result-title" aria-expanded={open} onClick={() => open ? setSelectedId(null) : selectBlock(block)}><span className="ocr-result-number">{index + 1}</span><b>{block.label || tr(kindNames[block.type])}</b>{block.provisional ? <span className="ocr-review-badge">{tr({ ja: '途中結果', en: 'Provisional', 'zh-CN': '临时结果' })}</span> : block.uncertain ? <span className="ocr-review-badge">{tr({ ja: '要確認', en: 'Review', 'zh-CN': '待审核' })}</span> : null}{block.source === 'manual' && <span className="ocr-result-origin">{tr({ ja: '手動', en: 'Manual', 'zh-CN': '手动' })}</span>}<ChevronDown size={14} /></button>
              {open ? <div className="ocr-result-detail">
                {block.uncertaintyReason && <p className="ocr-review-reason"><CircleAlert size={13} />{block.uncertaintyReason}</p>}
                {pageElements.length > 0 && <Suspense fallback={null}><SourceElements block={block} elements={pageElements} /></Suspense>}
                <label>{tr({ ja: 'ラベル', en: 'Label', 'zh-CN': '标签' })}<input className="ocr-label-input" aria-label={tr({ ja: '注釈ラベル', en: 'Annotation label', 'zh-CN': '注释标签' })} value={block.label ?? tr(kindNames[block.type])} maxLength={120} disabled={locked} onChange={(event) => updateBlock(block.id, { label: event.target.value })} /></label>
                <label>{tr({ ja: 'メモ', en: 'Note', 'zh-CN': '备注' })}<textarea className="ocr-note-input" aria-label={tr({ ja: '注釈メモ', en: 'Annotation note', 'zh-CN': '注释备注' })} value={block.note ?? ''} maxLength={5000} disabled={locked} onChange={(event) => updateBlock(block.id, { note: event.target.value })} /></label>
                <label>{tr({ ja: '原文の抜粋', en: 'Source excerpt', 'zh-CN': '原文摘录' })}<textarea value={block.extractedText} maxLength={18000} disabled={locked} spellCheck={false} onChange={(event) => updateBlock(block.id, { extractedText: event.target.value })} /></label>
                <label>{tr({ ja: '分類', en: 'Category', 'zh-CN': '分类' })}<select value={block.type} disabled={locked} onChange={(event) => updateBlock(block.id, { type: event.target.value as PaperBlockType, ...(event.target.value !== 'equation' ? { latex: null } : {}) })}>{kinds.map((kind) => <option value={kind} key={kind}>{tr(kindNames[kind])}</option>)}</select></label>
                {(block.type === 'equation' || block.latex) && <label>LaTeX{block.latex && <FormulaPreview latex={block.latex} />}<textarea className="ocr-latex" value={block.latex ?? ''} maxLength={5000} disabled={locked} spellCheck={false} onChange={(event) => updateBlock(block.id, { latex: event.target.value })} /></label>}
                <div className="ocr-result-actions">{pending && <button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確定', en: 'Confirm', 'zh-CN': '确认' })}</button>}{!pending && block.source !== 'manual' && !block.editedByHuman && <button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確認済みにする', en: 'Mark reviewed', 'zh-CN': '标记为已审核' })}</button>}<button onClick={() => void copyText(block)}><Copy size={13} />{tr({ ja: 'コピー', en: 'Copy', 'zh-CN': '复制' })}</button><button disabled={locked || pending} onClick={() => void cropBlock(block)}><Download size={13} />PNG</button><button className="ocr-result-delete" disabled={locked} aria-label={tr({ ja: '注釈を削除', en: 'Delete annotation', 'zh-CN': '删除注释' })} title={tr({ ja: '注釈を削除', en: 'Delete annotation', 'zh-CN': '删除注释' })} onClick={() => deleteBlock(block.id)}><Trash2 size={13} /></button></div>
              </div> : <>
                <button className="ocr-result-preview" onClick={() => selectBlock(block)}>
                  {block.extractedText && <strong>{block.extractedText}</strong>}
                  {block.note && block.note !== block.extractedText && <span>{block.note}</span>}
                  {!block.extractedText && !block.note && (block.latex || tr({ ja: '選択してラベルやメモを追加', en: 'Select to add a label or note', 'zh-CN': '选择后添加标签或备注' }))}</button>
                {pending && !block.provisional && <div className="ocr-result-quick">{block.uncertaintyReason && <p className="ocr-review-reason"><CircleAlert size={13} />{block.uncertaintyReason}</p>}<button className="ocr-confirm" disabled={locked} onClick={() => confirmBlock(block)}><Check size={13} />{tr({ ja: '確定', en: 'Confirm', 'zh-CN': '确认' })}</button><button className="ocr-result-delete" disabled={locked} onClick={() => deleteBlock(block.id)}><X size={13} />{tr({ ja: '削除', en: 'Remove', 'zh-CN': '删除' })}</button></div>}
              </>}
            </article>;
          }) : <div className="ocr-no-results"><ScanLine size={22} /><p>{tr({ ja: 'このページに注釈はまだありません。指示を実行するか、範囲ツールでページを囲みます。', en: 'No annotations on this page yet. Run your instruction, or mark a region with the Rectangle tool.', 'zh-CN': '此页还没有注释。运行指令，或用矩形工具框选区域。' })}</p></div>}
            {filter === 'all' && pagePendingCount > 0 && <button className="ocr-button ocr-confirm-page" disabled={locked} onClick={confirmPage} title={tr({ ja: 'このページで要確認の注釈をまとめて確定します（元に戻せます）', en: 'Confirm every annotation on this page that needs review (you can undo)', 'zh-CN': '一次确认本页所有待审核的注释（可撤销）' })}><Check size={14} />{tr({ ja: 'このページを確定 ({count})', en: 'Confirm page ({count})', 'zh-CN': '确认本页 ({count})' }, { count: pagePendingCount })}</button>}</div>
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
    {bench !== 'new' && <Suspense fallback={null}><BenchWorkspace onUsage={onUsage} incoming={benchFiles} consumed={()=>setBenchFiles([])} open={bench==='open'} onClose={()=>setBench('closed')} rows={rows} onSource={(id,page,blockId)=>{setReferenceBlock(blockId);revealSource(id,page,blockId)}} opusAvailable={opusAvailable} apiServerUrl={settings.apiServerUrl}/></Suspense>}
    {checksOpen && session && <Suspense fallback={null}><RecipeChecks key={session.document.documentId} session={session} opened={checkRecipe} file={recipeFile} instruction={instructionDraft ?? ''} labels={preparedLabelRules.issue ? [] : preparedLabelRules.rules} apiServerUrl={settings.apiServerUrl} locked={locked}
      onLoad={setCheckRecipe} onOpen={loadRecipe} onApply={applyRecipe} onPropose={proposeSteps} onSave={saveRecipeFile}
      onShow={(number) => { movePage(number); }} onClose={() => setChecksOpen(false)} /></Suspense>}
    {datasetOpen && <Suspense fallback={null}><DatasetDialog sessions={sessions} drawPage={drawPage} loadElements={loadElements} onSave={download} onClose={() => setDatasetOpen(false)} /></Suspense>}
    {!error && !notice && lastUndo && <div className="ocr-notice" role="status"><span>{lastUndo.kind === 'delete' ? tr({ ja: '「{label}」を削除しました。', en: 'Deleted “{label}”.', 'zh-CN': '已删除“{label}”。' }, { label: blockLabel(lastUndo.block) }) : tr({ ja: 'P.{page}の{count}件を確定しました。', en: 'Confirmed {count} on page {page}.', 'zh-CN': '已确认第 {page} 页的 {count} 条。' }, { page: lastUndo.pageNumber, count: lastUndo.before.length })}</span><button className="ocr-notice-action" disabled={locked} onClick={undoLast}><Undo2 size={14} />{tr({ ja: '元に戻す', en: 'Undo', 'zh-CN': '撤销' })}</button><button aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={() => setLastUndo(null)}><X size={15} /></button></div>}
    {(error || notice) && <div className={`ocr-notice${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}><span>{error || notice}</span><button aria-label={tr({ ja: '閉じる', en: 'Close', 'zh-CN': '关闭' })} onClick={() => { setError(''); setNotice(''); }}><X size={15} /></button></div>}
  </div>;
}
