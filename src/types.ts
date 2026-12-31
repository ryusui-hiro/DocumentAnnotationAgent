export type ModelId = 'gpt-6.3-astra' | 'gpt-6-astra' | 'gpt-5.6-sol' | 'gpt-5.6-terra' | 'gpt-5.6-luna';
export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type ProviderId = 'openai-api' | 'azure-openai' | 'openai-compatible' | 'codex-app-server';
export type AgentMode = 'observe' | 'suggest' | 'assist' | 'autopilot';
export type AgentRunStatus = 'ready' | 'running' | 'waiting' | 'complete' | 'error';
export type AgentActivityPhase = 'Planning' | 'Navigating' | 'Reading' | 'Searching' | 'Annotating' | 'Reviewing' | 'Asking' | 'Continuing' | 'Exporting';

export interface AgentActivityEvent {
  id: string;
  phase: AgentActivityPhase;
  detail: string;
  pageNumber?: number;
  status: 'active' | 'complete' | 'waiting' | 'error';
  createdAt: number;
}

export interface AnnotationTaskPlanSpec {
  title: string;
  objective: string;
  labels: Array<{ name: string; description: string }>;
  actions: string[];
  uncertaintyPolicy: string;
  workflow: string[];
}

export type PageCoverageStatus = 'checked' | 'image_only' | 'opened' | 'failed' | 'demo_only';
export interface AgentPageCoverage {
  pageNumber: number;
  status: PageCoverageStatus;
  findingCount: number;
  reviewCount: number;
  warningCount: number;
  humanReviewed?: boolean;
  warningAcknowledged?: boolean;
  textBlockCount?: number;
  detail?: string;
}

export type HumanDecisionScope = 'item' | 'remaining_pages';
export type HumanDecisionAction = 'approve' | 'correct' | 'reject';

export interface AgentHumanDecisionRecord {
  id: string;
  action: HumanDecisionAction;
  scope: HumanDecisionScope;
  sourceCandidateId: string;
  pageNumber: number;
  text: string;
  createdAt: number;
  /** Present only for a rule explicitly applied to later pages. */
  ruleVersion?: number;
  appliesFromPage?: number;
}

export interface AgentRunHistory {
  id: string;
  fileName: string;
  sourceHash?: string;
  startedAt: number;
  endedAt?: number;
  instruction: string;
  mode: AgentMode;
  status: 'running' | 'waiting' | 'complete' | 'error' | 'interrupted';
  totalPages: number;
  completedPages: number;
  summary?: string;
  taskPlan?: AnnotationTaskPlanSpec;
  observationFindings?: AnnotationCandidate[];
  observationFindingOverflow?: number;
  pageCoverageTargets?: number[];
  pageCoverage?: AgentPageCoverage[];
  humanDecisions?: AgentHumanDecisionRecord[];
  /** Monotonic across the whole run even when older decision records are pruned. */
  lastHumanRuleVersion?: number;
  events: AgentActivityEvent[];
}

export type WorkspaceFileStatus = 'ready' | 'running' | 'complete' | 'review' | 'error';

export interface WorkspaceDocumentEntry {
  id: string;
  relativePath: string;
  selected: boolean;
  status: WorkspaceFileStatus;
  error?: string;
  size?: number;
  lastModified?: number;
  sourceHash?: string;
  nativePath?: string;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  source: 'desktop' | 'browser';
  rootPath?: string;
  connected: boolean;
  documents: WorkspaceDocumentEntry[];
}

export interface AppSettings {
  apiServerUrl: string;
  provider: ProviderId;
  endpoint: string;
  azureDeployment: string;
  model: ModelId;
  /** Model name for an OpenAI-compatible endpoint called straight from the browser. Unset: use `model`. */
  customModel?: string;
  reasoningEffort: ReasoningEffort;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
}

export interface UsageByModel {
  provider: ProviderId | 'anthropic';
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
}

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
  totalTokens: number;
  byModel: Record<string, UsageByModel>;
}

export interface ConvertedPage {
  pageNumber: number;
  width: number;
  height: number;
  warnings: string[];
  warningCount: number;
  /** Hash of the rendered page; it changes when a converter update moves text on the same file. */
  layoutHash?: string;
  /** A rerender did not match the preserved verified hash. Do not auto-confirm placement. */
  layoutMismatch?: boolean;
}

/** Which converter produced the page images and positions that annotations are placed on. */
export interface ConverterIdentity {
  name: string;
  version: string;
}

export interface ConvertedDocument {
  documentId: string;
  sourceHash?: string;
  fileName: string;
  fileType: string;
  pageCount: number;
  elapsedMs: number;
  needsReview: boolean;
  warnings: string[];
  pages: ConvertedPage[];
  demo: boolean;
  converter?: ConverterIdentity;
  /** Browser PDF preview: page geometry is known; SVGs and their layout hashes arrive on demand. */
  progressivePreview?: boolean;
  /** Browser Excel imports only: how many sheets Excel hides and whether they were included. */
  worksheets?: WorksheetScope;
}

export interface WorksheetScope {
  total: number;
  hidden: number;
  veryHidden: number;
  /** 'visible' when hidden and veryHidden sheets were left out of the preview. */
  included: 'all' | 'visible';
}

export type NormalizedTextBox = { x: number; y: number; width: number; height: number };
export type TextAnchor = {
  quote: { exact: string; prefix: string; suffix: string };
  position: { start: number; end: number; unit: 'normalized-page-text' };
};

export type SpreadsheetValue = string | number | boolean | null;

export interface SpreadsheetCellChange {
  id: string;
  operation: 'write_cell' | 'write_range' | 'create_column';
  sheetName: string;
  range: string;
  values: SpreadsheetValue[][];
  reason: string;
  confidence?: number;
  reviewPriority?: AnnotationReviewPriority;
  requiresReview: boolean;
  approved?: boolean;
  rejected?: boolean;
  reviewOutcome?: 'approved' | 'corrected';
  approvalRunId?: string;
  approvalId?: string;
}

export interface SpreadsheetSheetSummary {
  name: string;
  rowCount: number;
  columnCount: number;
  headers: string[];
  sampleRows: Array<{ rowNumber: number; values: SpreadsheetValue[] }>;
}

export interface WorkbookSessionSummary {
  fileName: string;
  sheets: SpreadsheetSheetSummary[];
  changes: SpreadsheetCellChange[];
}

export interface Annotation {
  id: string;
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  note: string;
  color: string;
  source: 'manual' | 'ai' | 'demo';
  confidence?: number;
  reviewPriority?: AnnotationReviewPriority;
  reason?: string;
  requiresReview?: boolean;
  excerpt?: string;
  fragments?: NormalizedTextBox[];
  textAnchor?: TextAnchor;
  reviewedByHuman?: boolean;
  reviewOutcome?: 'approved' | 'corrected';
}

export interface AnnotationCandidate extends Annotation {
  approvalRunId?: string;
  approvalId?: string;
}

/** Seconds from the start of the source video. `end` is exclusive and always greater than `start`. */
export type VideoTimeRange = { start: number; end: number };

export type AnnotationTarget =
  | { kind: 'page'; page: number; boundingBox: NormalizedTextBox; fragments?: NormalizedTextBox[]; textAnchor?: TextAnchor }
  | { kind: 'slide'; slide: number; boundingBox: NormalizedTextBox; fragments?: NormalizedTextBox[]; textAnchor?: TextAnchor }
  | { kind: 'sheet'; sheet: string; cellRange: string }
  | { kind: 'video'; timeRange: VideoTimeRange; subjectBox?: NormalizedTextBox };

/**
 * One body landmark in normalized frame coordinates (0–1, origin top-left),
 * following the 33-point BlazePose topology that MediaPipe Pose Landmarker emits.
 */
export type PoseKeypoint = { x: number; y: number; z?: number; visibility: number };
/** `keypoints` is null when no person was detected in that frame. */
export type PoseFrame = { t: number; keypoints: PoseKeypoint[] | null };
export interface PoseTrack {
  keypointFormat: 'blazepose-33';
  /** Where the keypoints came from: in-browser estimation, the sample's ground truth, or an imported file. */
  source: 'mediapipe' | 'synthetic' | 'imported';
  model: string;
  sampleFps: number;
  frameWidth: number;
  frameHeight: number;
  frames: PoseFrame[];
}

export type VeteranAspect = 'posture' | 'timing' | 'economy' | 'consistency' | 'safety';
export type VeteranAssessment = 'veteran' | 'developing' | 'novice' | 'unclear';
/** A measured value the rationale relies on. `metric` names a key of the segment's computed features. */
export interface MotionEvidence {
  metric: string;
  value: number;
  unit: string;
  /** The same metric measured on the reference veteran clip, when one was supplied. */
  reference?: number;
  /** False when the model cited a value that does not match the locally computed feature. */
  verified?: boolean;
  /** The value the model cited, kept only when it differs from the measurement. */
  claimed?: number;
}
export interface VeteranRationale {
  aspect: VeteranAspect;
  claim: string;
  evidence: MotionEvidence[];
}
export interface VideoSegmentDetail {
  /** The action or task step, for example "Fasten bolt". */
  action: string;
  step?: number;
  assessment: VeteranAssessment;
  /** 0–1: how strongly the measured motion matches veteran patterns. */
  veteranLikeness: number;
  rationale: VeteranRationale[];
  keyFrameTimes: number[];
  /** Locally computed motion features for this time range (see src/videoMotion.ts). */
  features: Record<string, number>;
}

export type AnnotationReviewPriority = 'low' | 'medium' | 'high';
export type DocumentAnnotationStatus = 'auto' | 'needs_review' | 'approved' | 'corrected' | 'rejected';

export interface DocumentAnnotationRecord {
  id: string;
  documentId: string;
  sourceHash?: string;
  target: AnnotationTarget;
  label: string;
  evidence: string;
  explanation: string;
  reviewPriority: AnnotationReviewPriority;
  status: DocumentAnnotationStatus;
  confidence?: number;
  note?: string;
  reason?: string;
  excerpt?: string;
  color?: string;
  source?: 'manual' | 'ai' | 'demo';
  requiresReview?: boolean;
  reviewedByHuman?: boolean;
  approvalRunId?: string;
  approvalId?: string;
  operation?: SpreadsheetCellChange['operation'];
  values?: SpreadsheetCellChange['values'];
  approved?: boolean;
  rejected?: boolean;
  /** Present only for `target.kind === 'video'`. */
  video?: VideoSegmentDetail;
}

/** UI-facing video segment; maps to a DocumentAnnotationRecord with a `video` target. */
export interface VideoSegmentAnnotation {
  id: string;
  timeRange: VideoTimeRange;
  /** The action name; mirrors `detail.action`. */
  label: string;
  note: string;
  color?: string;
  source: 'manual' | 'ai' | 'demo';
  confidence?: number;
  reviewPriority?: AnnotationReviewPriority;
  requiresReview?: boolean;
  reviewReason?: string;
  reviewedByHuman?: boolean;
  reviewOutcome?: 'approved' | 'corrected';
  rejected?: boolean;
  detail: VideoSegmentDetail;
}

export type PreparedExportFormat = 'native-annotated' | 'annotations-json' | 'annotations-csv';

export interface PreparedDocumentExport {
  id: string;
  documentId: string;
  sourceDocumentName: string;
  /** SHA-256 of the source bytes used for this artifact, when verified. */
  sourceHash?: string;
  fileName: string;
  format: PreparedExportFormat;
  /** Snapshot checked by the in-run Validator before this visual-document export. */
  snapshotSignature?: string;
  annotationsExported: number;
  skippedCount: number;
  expiresAt: number;
}

export interface DocumentAnnotationOperation {
  id: string;
  operation: 'update' | 'delete';
  annotationId: string;
  pageNumber: number;
  existingLabel: string;
  existingNote: string;
  proposedLabel?: string;
  proposedNote?: string;
  reason: string;
  status: 'needs_review' | 'approved' | 'rejected';
  approvalRunId?: string;
  approvalId?: string;
}

export interface ApiHealth {
  ok: boolean;
  provider: 'openai' | 'azure';
  aiConfigured: boolean;
  models: ModelId[];
  conversion: string;
  maxUploadMb: number;
  codexAppServerConfigured: boolean;
}

export interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: ReasoningEffort; description: string }>;
  defaultReasoningEffort: ReasoningEffort;
}
