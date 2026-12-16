import type { Annotation, AnnotationCandidate, AnnotationReviewPriority, DocumentAnnotationRecord, NormalizedTextBox, SpreadsheetCellChange, TextAnchor, VeteranRationale, VideoSegmentAnnotation, VideoSegmentDetail, VideoTimeRange } from './types';
import { annotationReviewStatus } from './annotationStatus';

function visualTarget(annotation: Annotation, fileType: string): DocumentAnnotationRecord['target'] {
  const boundingBox = { x: annotation.x, y: annotation.y, width: annotation.width, height: annotation.height };
  const fragments = annotation.fragments?.slice(0, 32);
  const textAnchor = annotation.textAnchor;
  return fileType.toLowerCase() === 'pptx'
    ? { kind: 'slide', slide: annotation.pageNumber, boundingBox, ...(fragments?.length ? { fragments } : {}), ...(textAnchor ? { textAnchor } : {}) }
    : { kind: 'page', page: annotation.pageNumber, boundingBox, ...(fragments?.length ? { fragments } : {}), ...(textAnchor ? { textAnchor } : {}) };
}

function visualStatus(annotation: Annotation): DocumentAnnotationRecord['status'] {
  // Older workspaces encoded a pending decision as high priority without an
  // explicit requiresReview flag. Keep that legacy state during migration.
  if (annotation.requiresReview === undefined && annotation.reviewPriority === 'high' && annotation.source === 'ai' && !annotation.reviewedByHuman) return 'needs_review';
  return annotationReviewStatus(annotation);
}

function visualRecord(documentId: string, fileType: string, sourceHash: string | undefined, annotation: Annotation & Pick<Partial<AnnotationCandidate>, 'approvalRunId' | 'approvalId'>, status = visualStatus(annotation)): DocumentAnnotationRecord {
  return {
    id: annotation.id,
    documentId,
    ...(sourceHash ? { sourceHash } : {}),
    target: visualTarget(annotation, fileType),
    label: annotation.label,
    evidence: annotation.excerpt ?? '',
    explanation: [annotation.reason, annotation.note].filter(Boolean).join('\n'),
    reviewPriority: annotation.reviewPriority ?? (status === 'needs_review' ? 'high' : annotation.source === 'manual' ? 'low' : 'medium'),
    status,
    ...(annotation.confidence !== undefined ? { confidence: annotation.confidence } : {}),
    note: annotation.note,
    reason: annotation.reason ?? '',
    excerpt: annotation.excerpt ?? '',
    color: annotation.color,
    source: annotation.source,
    requiresReview: Boolean(annotation.requiresReview),
    reviewedByHuman: Boolean(annotation.reviewedByHuman),
    ...(annotation.approvalRunId ? { approvalRunId: annotation.approvalRunId } : {}),
    ...(annotation.approvalId ? { approvalId: annotation.approvalId } : {}),
  };
}

export function normalizeDocumentAnnotationRecords(args: {
  documentId: string;
  sourceHash?: string;
  fileType: string;
  annotations: Annotation[];
  candidates: AnnotationCandidate[];
  rejectedCandidates: AnnotationCandidate[];
  spreadsheetChanges: SpreadsheetCellChange[];
}): DocumentAnnotationRecord[] {
  const records = [
    ...args.annotations.map((annotation) => visualRecord(args.documentId, args.fileType, args.sourceHash, annotation)),
    ...args.candidates.map((candidate) => visualRecord(args.documentId, args.fileType, args.sourceHash, candidate, 'needs_review')),
    ...args.rejectedCandidates.map((candidate) => visualRecord(args.documentId, args.fileType, args.sourceHash, candidate, 'rejected')),
    ...args.spreadsheetChanges.map((change): DocumentAnnotationRecord => {
      const status = change.rejected ? 'rejected' : change.requiresReview ? 'needs_review' : change.reviewOutcome ?? 'auto';
      return {
        id: change.id,
        documentId: args.documentId,
        ...(args.sourceHash ? { sourceHash: args.sourceHash } : {}),
        target: { kind: 'sheet', sheet: change.sheetName, cellRange: change.range },
        label: change.operation === 'create_column' ? `Create column: ${String(change.values[0]?.[0] ?? '')}` : 'Workbook cell update',
        evidence: JSON.stringify(change.values),
        explanation: change.reason,
        reviewPriority: change.reviewPriority ?? (status === 'needs_review' ? 'high' : 'medium'),
        status,
        ...(change.confidence !== undefined ? { confidence: change.confidence } : {}),
        note: change.reason,
        reason: change.reason,
        operation: change.operation,
        values: change.values,
        requiresReview: change.requiresReview,
        approved: Boolean(change.approved),
        rejected: Boolean(change.rejected),
        ...(change.approvalRunId ? { approvalRunId: change.approvalRunId } : {}),
        ...(change.approvalId ? { approvalId: change.approvalId } : {}),
      };
    }),
  ];
  const byId = new Map<string, DocumentAnnotationRecord>();
  for (const record of records) byId.set(record.id, record);
  return [...byId.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function boundedNumber(value: unknown, fallback: number, minimum: number, maximum: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(maximum, Math.max(minimum, parsed)) : fallback;
}

function readNormalizedBox(value: unknown): NormalizedTextBox | null {
  if (!isRecord(value) || !['x', 'y', 'width', 'height'].every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]))) return null;
  const x = value.x as number;
  const y = value.y as number;
  const width = value.width as number;
  const height = value.height as number;
  if (x < 0 || x >= 1 || y < 0 || y >= 1 || width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001) return null;
  return { x, y, width: x + width > 1 ? 1 - x : width, height: y + height > 1 ? 1 - y : height };
}

function readTextAnchor(value: unknown): TextAnchor | undefined {
  if (!isRecord(value) || !isRecord(value.quote) || !isRecord(value.position)) return undefined;
  const { exact, prefix, suffix } = value.quote;
  const { start, end, unit } = value.position;
  if (typeof exact !== 'string' || !exact.trim() || typeof prefix !== 'string' || typeof suffix !== 'string' ||
    !Number.isInteger(start) || !Number.isInteger(end) || Number(start) < 0 || Number(end) < Number(start) || unit !== 'normalized-page-text') return undefined;
  return {
    quote: { exact: exact.slice(0, 1000), prefix: prefix.slice(-100), suffix: suffix.slice(0, 100) },
    position: { start: Number(start), end: Number(end), unit },
  };
}

const reviewPriorities = new Set(['low', 'medium', 'high']);
const annotationStatuses = new Set(['auto', 'needs_review', 'approved', 'corrected', 'rejected']);

export function spreadsheetChangeStatusLabel(change: SpreadsheetCellChange): string {
  if (change.rejected) return '却下';
  if (change.requiresReview) return '承認待ち';
  if (change.reviewOutcome === 'approved') return '承認済み';
  if (change.reviewOutcome === 'corrected') return '修正済み';
  return change.approved ? '適用済み' : '未適用';
}

/** Restores UI-facing arrays from the canonical document annotation records. */
export function restoreDocumentAnnotationRecords(value: unknown) {
  const annotations: Annotation[] = [];
  const candidates: AnnotationCandidate[] = [];
  const rejectedCandidates: AnnotationCandidate[] = [];
  const spreadsheetChanges: SpreadsheetCellChange[] = [];
  if (!Array.isArray(value)) return { annotations, candidates, rejectedCandidates, spreadsheetChanges };

  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.label !== 'string' || !isRecord(raw.target)) continue;
    const target = raw.target;
    const hasCanonicalStatus = annotationStatuses.has(String(raw.status));
    const status = hasCanonicalStatus ? raw.status as DocumentAnnotationRecord['status'] : 'auto';
    const reviewPriority = reviewPriorities.has(String(raw.reviewPriority)) ? raw.reviewPriority as AnnotationReviewPriority : status === 'needs_review' ? 'high' : 'medium';
    const confidence = typeof raw.confidence === 'number' && Number.isFinite(raw.confidence) ? Math.min(1, Math.max(0, raw.confidence)) : undefined;

    if (target.kind === 'page' || target.kind === 'slide') {
      if (!isRecord(target.boundingBox)) continue;
      const rawPageNumber = Number(target.kind === 'page' ? target.page : target.slide);
      if (!Number.isFinite(rawPageNumber) || rawPageNumber < 1 || rawPageNumber > 120) continue;
      const pageNumber = Math.floor(rawPageNumber);
      const fragments = Array.isArray(target.fragments)
        ? target.fragments.slice(0, 32).map(readNormalizedBox).filter((box): box is NormalizedTextBox => box !== null)
        : [];
      const textAnchor = readTextAnchor(target.textAnchor);
      // Canonical coordinates are already page-normalized. Do not impose
      // display-size minima or move a valid small mark away from an edge.
      const boundingBox = readNormalizedBox(target.boundingBox) ?? (() => {
        // Preserve the previous recovery of older/malformed workspace boxes.
        const x = boundedNumber(target.boundingBox.x, 0, 0, 0.98);
        const y = boundedNumber(target.boundingBox.y, 0, 0, 0.98);
        return {
          x, y,
          width: Math.min(1 - x, boundedNumber(target.boundingBox.width, 0.02, 0.015, 1)),
          height: Math.min(1 - y, boundedNumber(target.boundingBox.height, 0.02, 0.01, 1)),
        };
      })();
      const source = raw.source === 'demo' ? 'demo' : raw.source === 'manual' ? 'manual' : 'ai';
      const requiresReview = hasCanonicalStatus ? status === 'needs_review' : Boolean(raw.requiresReview);
      const annotation: AnnotationCandidate = {
        id: raw.id.slice(0, 100), pageNumber, ...boundingBox,
        label: raw.label.slice(0, 60),
        note: typeof raw.note === 'string' ? raw.note.slice(0, 500) : typeof raw.explanation === 'string' ? raw.explanation.slice(0, 500) : '',
        color: typeof raw.color === 'string' ? raw.color.slice(0, 30) : source === 'manual' ? '#178b87' : '#278779',
        source,
        ...(confidence !== undefined ? { confidence } : {}),
        reviewPriority,
        reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 500) : typeof raw.explanation === 'string' ? raw.explanation.slice(0, 500) : '',
        requiresReview,
        excerpt: typeof raw.excerpt === 'string' ? raw.excerpt.slice(0, 1000) : typeof raw.evidence === 'string' ? raw.evidence.slice(0, 1000) : '',
        ...(fragments.length ? { fragments } : {}),
        ...(textAnchor ? { textAnchor } : {}),
        reviewedByHuman: hasCanonicalStatus ? status === 'approved' || status === 'corrected' : Boolean(raw.reviewedByHuman),
        ...(status === 'approved' || status === 'corrected' ? { reviewOutcome: status } : {}),
        ...(typeof raw.approvalRunId === 'string' ? { approvalRunId: raw.approvalRunId.slice(0, 100) } : {}),
        ...(typeof raw.approvalId === 'string' ? { approvalId: raw.approvalId.slice(0, 200) } : {}),
      };
      if (status === 'rejected') rejectedCandidates.push(annotation);
      else if (status === 'needs_review' || requiresReview) candidates.push(annotation);
      else annotations.push(annotation);
      continue;
    }

    if (target.kind === 'sheet' && ['write_cell', 'write_range', 'create_column'].includes(String(raw.operation)) && typeof target.sheet === 'string') {
      const values = Array.isArray(raw.values) ? raw.values.slice(0, 100).map((row) => Array.isArray(row) ? row.slice(0, 50) as SpreadsheetCellChange['values'][number] : []) : [];
      spreadsheetChanges.push({
        id: raw.id.slice(0, 100), operation: raw.operation as SpreadsheetCellChange['operation'],
        sheetName: target.sheet.slice(0, 120), range: typeof target.cellRange === 'string' ? target.cellRange.slice(0, 30) : '',
        values, reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 500) : typeof raw.explanation === 'string' ? raw.explanation.slice(0, 500) : '',
        ...(confidence !== undefined ? { confidence } : {}), reviewPriority,
        requiresReview: hasCanonicalStatus ? status === 'needs_review' : Boolean(raw.requiresReview),
        ...((hasCanonicalStatus ? ['auto', 'approved', 'corrected'].includes(status) : Boolean(raw.approved)) ? { approved: true } : {}),
        ...((hasCanonicalStatus ? status === 'rejected' : Boolean(raw.rejected)) ? { rejected: true } : {}),
        ...(status === 'approved' || status === 'corrected' ? { reviewOutcome: status } : {}),
        ...(typeof raw.approvalRunId === 'string' ? { approvalRunId: raw.approvalRunId.slice(0, 100) } : {}),
        ...(typeof raw.approvalId === 'string' ? { approvalId: raw.approvalId.slice(0, 200) } : {}),
      });
    }
  }
  return { annotations, candidates, rejectedCandidates, spreadsheetChanges };
}

export function resolveCandidateReview(
  current: ReturnType<typeof restoreDocumentAnnotationRecords>,
  candidateId: string,
  outcome:
    | { type: 'approve' | 'correct'; annotation: Annotation }
    | { type: 'reject'; candidate: AnnotationCandidate },
) {
  const withoutCandidate = current.candidates.filter((candidate) => candidate.id !== candidateId);
  if (outcome.type === 'reject') {
    return {
      ...current,
      candidates: withoutCandidate,
      annotations: current.annotations.filter((annotation) => annotation.id !== candidateId),
      rejectedCandidates: [...current.rejectedCandidates.filter((candidate) => candidate.id !== candidateId), outcome.candidate],
    };
  }
  return {
    ...current,
    candidates: withoutCandidate,
    rejectedCandidates: current.rejectedCandidates.filter((candidate) => candidate.id !== candidateId),
    annotations: [...current.annotations.filter((annotation) => annotation.id !== candidateId), outcome.annotation],
  };
}

export function agentAnnotationProtectedIds(current: ReturnType<typeof restoreDocumentAnnotationRecords>): ReadonlySet<string> {
  const confirmed = new Set(current.annotations.filter((annotation) => {
    const status = annotationReviewStatus(annotation);
    return annotation.source === 'manual' || status === 'approved' || status === 'corrected';
  }).map((annotation) => annotation.id));
  const blocked = new Set([...confirmed, ...current.rejectedCandidates.map((candidate) => candidate.id)]);
  // Visual and workbook annotations share a canonical ID namespace.
  current.spreadsheetChanges.forEach((change) => blocked.add(change.id));
  return blocked;
}

/**
 * A rejection is about one finding, not a reusable label or inspection rule.
 * Exact IDs are handled separately by agentAnnotationProtectedIds.
 */
export function reconcileRejectedAnnotationTargets(
  candidates: AnnotationCandidate[],
  rejectedCandidates: AnnotationCandidate[],
): AnnotationCandidate[] {
  const decisionsByPage = new Map<number, AnnotationCandidate[]>();
  for (const rejection of rejectedCandidates) {
    const page = decisionsByPage.get(rejection.pageNumber) ?? [];
    page.push(rejection);
    decisionsByPage.set(rejection.pageNumber, page);
  }
  const normalized = (value: string | undefined) => (value ?? '').trim().replace(/\s+/gu, ' ');
  const evidenceMatches = (a: AnnotationCandidate, b: AnnotationCandidate) => {
    const first = a.textAnchor;
    const second = b.textAnchor;
    if (first && second) {
      return normalized(first.quote.exact) !== '' && normalized(first.quote.exact) === normalized(second.quote.exact)
        && first.position.unit === second.position.unit && first.position.start === second.position.start
        && first.position.end === second.position.end;
    }
    const excerpt = normalized(a.excerpt);
    return excerpt !== '' && excerpt === normalized(b.excerpt);
  };
  const overlap = (a: AnnotationCandidate, b: AnnotationCandidate) => {
    const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const intersection = width * height;
    const aArea = a.width * a.height;
    const bArea = b.width * b.height;
    const smaller = Math.min(aArea, bArea);
    return {
      similarTarget: smaller > 0 && intersection / (aArea + bArea - intersection) >= 0.9,
      ambiguous: smaller > 0 && intersection / smaller >= 0.78,
    };
  };

  return candidates.flatMap((candidate) => {
    let ambiguous = false;
    const label = normalized(candidate.label).toLowerCase();
    for (const rejection of decisionsByPage.get(candidate.pageNumber) ?? []) {
      if (normalized(rejection.label).toLowerCase() !== label) continue;
      const match = overlap(candidate, rejection);
      if (match.similarTarget && evidenceMatches(candidate, rejection)) return [];
      ambiguous ||= match.ambiguous;
    }
    if (!ambiguous) return [candidate];
    return [{ ...candidate, requiresReview: true, reviewedByHuman: false, reviewOutcome: undefined }];
  });
}

/**
 * Merge normal and resumed scan results against current review state, not
 * the snapshot the request started with. Explicit human review and approved
 * update/delete operations are handled separately.
 */
export function mergeAgentAnnotationResults(
  current: ReturnType<typeof restoreDocumentAnnotationRecords>,
  autoAccepted: AnnotationCandidate[],
  needsReview: AnnotationCandidate[],
  replacePages?: ReadonlySet<number>,
): ReturnType<typeof restoreDocumentAnnotationRecords> {
  const blocked = agentAnnotationProtectedIds(current);
  const incoming = new Map<string, { candidate: AnnotationCandidate; pending: boolean }>();
  for (const candidate of reconcileRejectedAnnotationTargets(autoAccepted, current.rejectedCandidates)) {
    if (!blocked.has(candidate.id)) incoming.set(candidate.id, { candidate, pending: Boolean(candidate.requiresReview) && !candidate.reviewedByHuman });
  }
  for (const candidate of reconcileRejectedAnnotationTargets(needsReview, current.rejectedCandidates)) {
    if (!blocked.has(candidate.id)) incoming.set(candidate.id, { candidate, pending: true });
  }
  const annotations = new Map(current.annotations.map((annotation) => [annotation.id, annotation]));
  const candidates = new Map(current.candidates.filter((candidate) =>
    !blocked.has(candidate.id) && !replacePages?.has(candidate.pageNumber) && !incoming.has(candidate.id)
  ).map((candidate) => [candidate.id, candidate]));
  for (const [id, { candidate, pending }] of incoming) {
    if (pending) {
      annotations.delete(id);
      candidates.set(id, candidate);
    } else {
      annotations.set(id, { ...candidate, source: 'ai', requiresReview: false });
    }
  }
  return { ...current, annotations: [...annotations.values()], candidates: [...candidates.values()] };
}

/** Reads a saved per-document workspace and rebinds its records to the current server session. */
export function readStoredDocumentAnnotationRecords(raw: string | null, documentId: string, fileType: string, sourceHash?: string): DocumentAnnotationRecord[] {
  if (!raw) return [];
  try {
    const stored: unknown = JSON.parse(raw);
    let restored: ReturnType<typeof restoreDocumentAnnotationRecords>;
    if (Array.isArray(stored)) {
      restored = { annotations: stored.filter(isRecord) as unknown as Annotation[], candidates: [], rejectedCandidates: [], spreadsheetChanges: [] };
    } else if (isRecord(stored)) {
      if (Array.isArray(stored.documentAnnotations)) {
        restored = restoreDocumentAnnotationRecords(stored.documentAnnotations);
      } else {
        restored = {
          annotations: Array.isArray(stored.annotations) ? stored.annotations.filter(isRecord) as unknown as Annotation[] : [],
          candidates: Array.isArray(stored.candidates) ? stored.candidates.filter(isRecord) as unknown as AnnotationCandidate[] : [],
          rejectedCandidates: Array.isArray(stored.rejectedCandidates) ? stored.rejectedCandidates.filter(isRecord) as unknown as AnnotationCandidate[] : [],
          spreadsheetChanges: Array.isArray(stored.spreadsheetChanges) ? stored.spreadsheetChanges.filter(isRecord) as unknown as SpreadsheetCellChange[] : [],
        };
      }
    } else {
      return [];
    }
    const rawHashes = Array.isArray(stored)
      ? stored.filter(isRecord).map((record) => record.sourceHash).filter((hash): hash is string => typeof hash === 'string')
      : isRecord(stored) && Array.isArray(stored.documentAnnotations)
        ? stored.documentAnnotations.filter(isRecord).map((record) => record.sourceHash).filter((hash): hash is string => typeof hash === 'string')
        : [];
    if (sourceHash && rawHashes.some((hash) => hash !== sourceHash)) return [];
    const normalized = normalizeDocumentAnnotationRecords({ documentId, sourceHash, fileType, ...restored });
    const checked = restoreDocumentAnnotationRecords(normalized);
    return normalizeDocumentAnnotationRecords({ documentId, sourceHash, fileType, ...checked });
  } catch {
    return [];
  }
}

// ---- Video segments ------------------------------------------------------------
// Video segments share the canonical record and review states with documents:
// an AI segment is `auto` or `needs_review`, a human decision makes it
// `approved`, `corrected` or `rejected`, and later AI runs never overwrite it.

export function videoSegmentStatus(segment: Pick<VideoSegmentAnnotation, 'rejected' | 'reviewOutcome' | 'reviewedByHuman' | 'source' | 'requiresReview'>): DocumentAnnotationRecord['status'] {
  return segment.rejected ? 'rejected' : annotationReviewStatus(segment);
}

export function videoSegmentRecord(videoId: string, sourceHash: string | undefined, segment: VideoSegmentAnnotation): DocumentAnnotationRecord {
  const status = videoSegmentStatus(segment);
  const evidence = segment.detail.rationale.flatMap((item) => item.evidence.map((value) => `${value.metric}=${value.value}${value.unit === 'ratio' || value.unit === 'count' || value.unit === 'score' ? '' : ` ${value.unit}`}`));
  return {
    id: segment.id,
    documentId: videoId,
    ...(sourceHash ? { sourceHash } : {}),
    target: { kind: 'video', timeRange: { ...segment.timeRange } },
    label: segment.label,
    evidence: [...new Set(evidence)].join('; '),
    explanation: segment.note,
    reviewPriority: segment.reviewPriority ?? (status === 'needs_review' ? 'high' : 'medium'),
    status,
    ...(segment.confidence !== undefined ? { confidence: segment.confidence } : {}),
    note: segment.note,
    reason: segment.reviewReason ?? '',
    ...(segment.color ? { color: segment.color } : {}),
    source: segment.source,
    requiresReview: status === 'needs_review',
    reviewedByHuman: status === 'approved' || status === 'corrected' || (status === 'rejected' && Boolean(segment.reviewedByHuman)),
    video: structuredClone(segment.detail),
  };
}

const veteranAspectSet = new Set(['posture', 'timing', 'economy', 'consistency', 'safety']);
const veteranAssessmentSet = new Set(['veteran', 'developing', 'novice', 'unclear']);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readVideoDetail(value: unknown, fallbackAction: string): VideoSegmentDetail | null {
  if (!isRecord(value)) return null;
  const rationale = Array.isArray(value.rationale) ? value.rationale.slice(0, 6).flatMap((item) => {
    if (!isRecord(item) || !veteranAspectSet.has(String(item.aspect)) || typeof item.claim !== 'string') return [];
    const evidence = Array.isArray(item.evidence) ? item.evidence.slice(0, 6).flatMap((entry) => isRecord(entry) && typeof entry.metric === 'string' && finite(entry.value)
      ? [{
        metric: entry.metric.slice(0, 60), value: entry.value, unit: typeof entry.unit === 'string' ? entry.unit.slice(0, 20) : '',
        ...(finite(entry.reference) ? { reference: entry.reference } : {}),
        ...(typeof entry.verified === 'boolean' ? { verified: entry.verified } : {}),
        ...(finite(entry.claimed) ? { claimed: entry.claimed } : {}),
      }] : []) : [];
    return [{ aspect: item.aspect as VeteranRationale['aspect'], claim: item.claim.slice(0, 600), evidence }];
  }) : [];
  const features = isRecord(value.features) ? Object.fromEntries(Object.entries(value.features).slice(0, 40).filter(([, number]) => finite(number))) as Record<string, number> : {};
  return {
    action: typeof value.action === 'string' && value.action.trim() ? value.action.slice(0, 120) : fallbackAction,
    ...(Number.isInteger(value.step) && Number(value.step) >= 1 ? { step: Number(value.step) } : {}),
    assessment: veteranAssessmentSet.has(String(value.assessment)) ? value.assessment as VideoSegmentDetail['assessment'] : 'unclear',
    veteranLikeness: boundedNumber(value.veteranLikeness, 0, 0, 1),
    rationale,
    keyFrameTimes: Array.isArray(value.keyFrameTimes) ? value.keyFrameTimes.filter(finite).slice(0, 6) : [],
    features,
  };
}

/** Restores UI segments from canonical records, ignoring anything that is not a well-formed video record. */
export function restoreVideoSegments(value: unknown): VideoSegmentAnnotation[] {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, VideoSegmentAnnotation>();
  for (const raw of value.slice(0, 500)) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.label !== 'string' || !isRecord(raw.target) || raw.target.kind !== 'video' || !isRecord(raw.target.timeRange)) continue;
    const start = Number(raw.target.timeRange.start); const end = Number(raw.target.timeRange.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > 24 * 3600) continue;
    const label = raw.label.slice(0, 120);
    const detail = readVideoDetail(raw.video, label);
    if (!detail) continue;
    const status = annotationStatuses.has(String(raw.status)) ? raw.status as DocumentAnnotationRecord['status'] : 'auto';
    const source = raw.source === 'manual' ? 'manual' : raw.source === 'demo' ? 'demo' : 'ai';
    byId.set(raw.id, {
      id: raw.id.slice(0, 100), timeRange: { start, end }, label,
      note: typeof raw.note === 'string' ? raw.note.slice(0, 2000) : typeof raw.explanation === 'string' ? raw.explanation.slice(0, 2000) : '',
      ...(typeof raw.color === 'string' && /^#[0-9a-f]{6}$/iu.test(raw.color) ? { color: raw.color } : {}),
      source,
      ...(finite(raw.confidence) ? { confidence: Math.min(1, Math.max(0, raw.confidence)) } : {}),
      reviewPriority: reviewPriorities.has(String(raw.reviewPriority)) ? raw.reviewPriority as AnnotationReviewPriority : status === 'needs_review' ? 'high' : 'medium',
      requiresReview: status === 'needs_review',
      ...(typeof raw.reason === 'string' && raw.reason ? { reviewReason: raw.reason.slice(0, 1000) } : {}),
      reviewedByHuman: status === 'approved' || status === 'corrected' || (status === 'rejected' && raw.reviewedByHuman === true),
      ...(status === 'approved' || status === 'corrected' ? { reviewOutcome: status } : {}),
      ...(status === 'rejected' ? { rejected: true } : {}),
      detail,
    });
  }
  return [...byId.values()].sort((a, b) => a.timeRange.start - b.timeRange.start);
}

export type VideoReviewDecision =
  | { action: 'approve' }
  | { action: 'correct'; patch: Partial<Pick<VideoSegmentAnnotation, 'label' | 'note' | 'timeRange'>> & { assessment?: VideoSegmentDetail['assessment'] } }
  | { action: 'reject' };

/** Applies one human decision. The same three actions as document review (HumanDecisionAction). */
export function reviewVideoSegment(segment: VideoSegmentAnnotation, decision: VideoReviewDecision): VideoSegmentAnnotation {
  const base = { ...segment, requiresReview: false, reviewedByHuman: true, reviewReason: undefined };
  if (decision.action === 'reject') return { ...base, rejected: true, reviewOutcome: undefined };
  if (decision.action === 'approve') return { ...base, rejected: false, reviewOutcome: segment.source === 'manual' ? 'corrected' : 'approved' };
  const { assessment, ...patch } = decision.patch;
  const timeRange = patch.timeRange && Number.isFinite(patch.timeRange.start) && Number.isFinite(patch.timeRange.end) && patch.timeRange.end > patch.timeRange.start && patch.timeRange.start >= 0
    ? { start: patch.timeRange.start, end: patch.timeRange.end } : segment.timeRange;
  const label = patch.label?.trim() ? patch.label.trim().slice(0, 120) : segment.label;
  return {
    ...base, ...patch, label, timeRange, rejected: false, reviewOutcome: 'corrected',
    note: (patch.note ?? segment.note).slice(0, 2000),
    detail: { ...segment.detail, action: label, ...(assessment ? { assessment } : {}) },
  };
}

const temporalIou = (a: VideoTimeRange, b: VideoTimeRange) => {
  const intersection = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const union = Math.max(a.end, b.end) - Math.min(a.start, b.start);
  return union > 0 ? intersection / union : 0;
};

/**
 * Merges a new AI run into the current segments. Manual and human-reviewed
 * segments stay as they are; earlier unreviewed AI segments are replaced. An
 * incoming segment is dropped when it reuses a protected ID or repeats a
 * rejected or reviewed one (same action, ≥80% temporal overlap).
 */
export function mergeVideoSegmentResults(current: VideoSegmentAnnotation[], incoming: VideoSegmentAnnotation[]): VideoSegmentAnnotation[] {
  const kept = current.filter((segment) => segment.source === 'manual' || segment.reviewedByHuman || segment.rejected);
  const protectedIds = new Set(kept.map((segment) => segment.id));
  const normalized = (label: string) => label.trim().toLowerCase().replace(/\s+/gu, ' ');
  const fresh = incoming.filter((segment) => !protectedIds.has(segment.id) && !kept.some((other) =>
    normalized(other.label) === normalized(segment.label) && temporalIou(other.timeRange, segment.timeRange) >= 0.8));
  return [...kept, ...fresh].sort((a, b) => a.timeRange.start - b.timeRange.start);
}
