import { z } from 'zod';
import type { TokenUsage } from './types';
export type RecordReportUsage = (provider: 'anthropic', model: string, usage: TokenUsage) => void;
const count = z.number().int().nonnegative();
export const reportSchema = z.object({
  model: z.string().trim().min(1),
  usage: z
    .object({ inputTokens: count, outputTokens: count, cachedInputTokens: count, reasoningTokens: count, totalTokens: count })
    .optional(),
  title: z.string().trim().min(1),
  sections: z
    .array(
      z.object({
        heading: z.string().trim().min(1),
        text: z.string().trim().min(1),
        citations: z.array(z.number().int().positive()).min(1),
      }),
    )
    .min(1),
});
export type Report = z.infer<typeof reportSchema>;

export type SentEvidence = { id: number; field: string; value: string; note?: string | undefined };
export type ReportSection = { heading: string; text: string; citations: number[] };
export type ReportContent = { title: string; sections: ReportSection[] };

// Reports are always written in Japanese, so these are report content rather than UI strings.
export const unverifiedMarker = '［参照番号を確認できません］';
const quoteOpen = '原文「';
const quoteClose = '」';

// Bracketed integers only: [2], [1, 3], [1-3], ［２］, 【2】, [出典2], [id: 2].
// Decimals and signed numbers never match.
const marker =
  /[[［【〔]\s*(?:(?:ids?|evidence|refs?|出典|証拠|根拠|資料|項目|\^|#)(?:\s*[:：#])?\s*)?[0-9０-９]+(?:\s*[,，、;；\-‐–—~〜～]\s*[0-9０-９]+)*\s*[\]］】〕]/;
const allMarkers = new RegExp(marker.source, 'gi');
const inlineMarkers = new RegExp('([ \\t\\u3000]?)(' + marker.source + ')', 'gi');

const markerKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[【〔]/g, '[')
    .replace(/[】〕]/g, ']')
    .replace(/[、;]/g, ',');

function evidenceMarkers(sent: readonly SentEvidence[]) {
  const keys = new Set<string>();
  for (const { field, value, note } of sent)
    for (const part of [field, value, note ?? '']) for (const match of part.matchAll(allMarkers)) keys.add(markerKey(match[0]));
  return keys;
}

function allCited(key: string, cited: ReadonlySet<number>) {
  const groups = key.match(/\d+(?:[-‐–—~〜]\d+)*/g) ?? [];
  return (
    groups.length > 0 &&
    groups.every((group) => {
      const ids = group.split(/[-‐–—~〜]/).map(Number);
      if (ids.length > 2 || !ids.every(Number.isSafeInteger)) return false;
      const low = Math.min(...ids),
        high = Math.max(...ids);
      if (high - low >= cited.size) return false;
      for (let i = low; i <= high; i++) if (!cited.has(i)) return false;
      return true;
    })
  );
}

function cleanText(text: string, cited: ReadonlySet<number>, quoted: ReadonlySet<string>, rowCount: number) {
  return text
    .replace(inlineMarkers, (_match: string, lead: string, raw: string, offset: number) => {
      const key = markerKey(raw);
      const ids = (key.match(/\d+/g) ?? []).map(Number);
      if (quoted.has(key)) {
        const couldBeRow = ids.every((id) => id >= 1 && id <= rowCount);
        const alreadyQuoted = text.startsWith(quoteOpen, offset + lead.length - quoteOpen.length);
        return lead + (couldBeRow && !alreadyQuoted ? quoteOpen + raw + quoteClose : raw);
      }
      return allCited(key, cited) ? '' : lead + unverifiedMarker;
    })
    .trim();
}

const hasContent = (text: string) => text.replace(/^【(?:事実|解釈)】/, '').trim() !== '';

/**
 * Validates citations against the submitted IDs and neutralizes inline markers.
 * rowCount is the highest number the reader can see, including unsent rows.
 * Safe to run twice. Throws if a citation is unknown or a text has no content.
 */
export function checkReport<T extends ReportContent>(report: T, sent: readonly SentEvidence[], rowCount = 0): T {
  if (!report.sections.length) throw new Error('No report sections');
  const known = new Set(sent.map(({ id }) => id));
  const highest = sent.reduce((n, { id }) => Math.max(n, id), rowCount);
  const quoted = evidenceMarkers(sent);
  const allCited = new Set<number>();
  const sections = report.sections.map((section) => {
    const citations = [...new Set(section.citations)];
    if (!citations.length || citations.some((id) => !known.has(id))) throw new Error('Unknown or missing citation');
    citations.forEach((id) => allCited.add(id));
    const cited = new Set(citations);
    const heading = cleanText(section.heading, cited, quoted, highest);
    const text = cleanText(section.text, cited, quoted, highest);
    if (!heading || !hasContent(text)) throw new Error('Empty report section');
    return { ...section, heading, text, citations };
  });
  const title = cleanText(report.title, allCited, quoted, highest);
  if (!title) throw new Error('Empty report title');
  return { ...report, title, sections };
}
