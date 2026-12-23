import { apiFetch } from '../api';
import { consumeIntentStream } from '../intentStream';
import { readResponseJson } from '../responseJson';
import { usesBrowserRuntime } from '../runtime';
import { requestModel } from '../settings';
import type { AppSettings, ConvertedDocument } from '../types';
import type { ProposalAdapter } from './proposals';
import type { AssetSource } from './project';
import { AssetError, assetLimits, browserDom } from './svgAsset';
import { isTrustedSender, packageSource, parsePackage, receivedMessage, receiverMessage } from './svgPackage';

export type Converter = 'browser' | 'server';
/** An opened file. `file` keeps the original bytes; only copies are ever edited. */
export type OpenSource = AssetSource & { file: Blob; pageCount: number; page: (index: number) => Promise<string>; notes: string[] };
export const sha256 = async (blob: Blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((value) => value.toString(16).padStart(2, '0')).join('');

/** True when a document server answers. The browser-only build answers for itself and says so. */
export async function serverAvailable(settings: AppSettings): Promise<boolean> {
  if (usesBrowserRuntime(settings.apiServerUrl)) return false;
  try { const response = await apiFetch('/api/health', undefined, settings.apiServerUrl); const health = response.ok ? await response.json() as { ok?: boolean; browserMode?: boolean } : {}; return Boolean(health.ok) && !health.browserMode; } catch { return false; }
}

const upload = async (file: Blob, name: string, settings: AppSettings, signal?: AbortSignal) => {
  const body = new FormData(); body.append('file', file, name);
  const response = await apiFetch('/api/convert', { method: 'POST', body, signal }, settings.apiServerUrl);
  const result = await readResponseJson<ConvertedDocument & { error?: string }>(response);
  if (!response.ok) throw new AssetError(result.error ?? `HTTP ${response.status}`);
  return result;
};

export async function openSource(file: File, converter: Converter, settings: AppSettings): Promise<OpenSource> {
  if (!file.size || file.size > assetLimits.sourceBytes) throw new AssetError('Files must be between 1 byte and 30 MB.');
  const base = { id: `source-${crypto.randomUUID().slice(0, 8)}`, name: file.name, sha256: await sha256(file), bytes: file.size, file };
  if (/\.svg$/iu.test(file.name)) { const svg = await file.text(); return { ...base, converter: 'svg', pageCount: 1, page: async () => svg, notes: [] }; }
  if (converter === 'server') {
    const document = await upload(file, file.name, settings); const pages = new Map<number, string>();
    return {
      ...base, converter: `server ${document.converter?.name ?? 'document-svg'}`, pageCount: document.pageCount, notes: document.warnings ?? [],
      page: async (index) => {
        if (!pages.has(index)) {
          const response = await apiFetch(`/api/documents/${document.documentId}/pages/${index + 1}.svg`, undefined, settings.apiServerUrl);
          if (!response.ok) throw new AssetError(`HTTP ${response.status}`);
          pages.set(index, await response.text());
        }
        return pages.get(index)!;
      },
    };
  }
  const { importStaticDocument, STATIC_CONVERTER } = await import('../staticDocuments');
  const { document, svgs } = await importStaticDocument(file);
  return { ...base, converter: `browser ${STATIC_CONVERTER.name} ${STATIC_CONVERTER.version}`, pageCount: svgs.length, notes: document.warnings, page: async (index) => svgs[index]! };
}

/** Waits for the one drawing a browser extension hands over when it opened this window. Returns a function that stops waiting. */
export function receivePackage(onSource: (source: OpenSource) => void, onError: (cause: unknown) => void): () => void {
  const opener = window.opener as Window | null;
  if (new URLSearchParams(location.search).get('receive') !== '1' || !opener) return () => {};
  const listen = (event: MessageEvent) => {
    if (!isTrustedSender(event, opener)) return;
    window.removeEventListener('message', listen);
    const answer = (ok: boolean) => opener.postMessage({ kind: receivedMessage, ok }, event.origin);
    void (async () => {
      const value = parsePackage(event.data, browserDom()); const file = new Blob([value.svg], { type: 'image/svg+xml' });
      onSource({ id: `source-${crypto.randomUUID().slice(0, 8)}`, name: value.name, sha256: await sha256(file), bytes: file.size, file, converter: 'extension', pageCount: 1, page: async () => value.svg, notes: [], ...packageSource(value) });
      answer(true);
    })().catch((cause) => { answer(false); onError(cause); });
  };
  window.addEventListener('message', listen);
  // Says only that this page can receive; it holds nothing worth protecting.
  opener.postMessage({ kind: receiverMessage, version: 1 }, '*');
  return () => window.removeEventListener('message', listen);
}

/** The provider chosen in Settings, reached the same way page annotation reaches it: directly, or through the document server. */
export function providerAdapter(settings: AppSettings, apiKey: string): ProposalAdapter {
  return async ({ imageDataUrl, instruction, labelRules, signal }) => {
    const model = requestModel(settings);
    if (usesBrowserRuntime(settings.apiServerUrl)) {
      const { runStaticIntent } = await import('../staticProvider');
      return runStaticIntent({ imageDataUrl, instruction, labelRules, pageNumber: 1, model, settings: { ...settings, apiKey }, signal });
    }
    const { documentId } = await upload(await (await fetch(imageDataUrl)).blob(), 'canvas.png', settings, signal);
    const response = await apiFetch('/api/ai/intent-stream', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentId, pageNumber: 1, instruction, labelRules, model, settings: { ...settings, apiKey } }), signal }, settings.apiServerUrl);
    return consumeIntentStream(response, { pageNumber: 1, labelRules, onActivity: () => {}, onBlock: () => {} });
  };
}
