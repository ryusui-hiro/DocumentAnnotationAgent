import { SESSION_CONTRACT, applySave } from '../../dist-annotator/astra-annotator.js';

/** A made-up page. `shift` moves the "110 kPa" row, as another converter might, without changing the file. */
export const pageSvg = (shift = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 400" width="600" height="400"><rect width="600" height="400" fill="#fff"/><g font-family="sans-serif" font-size="16" fill="#222"><text x="40" y="50" font-size="22">Pump test record</text><text x="40" y="110">Inlet pressure</text><text x="260" y="110">95 kPa</text><text x="40" y="${150 + shift}">Outlet pressure</text><text x="260" y="${150 + shift}">110 kPa</text><text x="40" y="250">Inspector</text><text x="260" y="250">M. Sato</text></g></svg>`;

export function sampleSession(documentId, { shift = 0, capabilities = { edit: true, review: true } } = {}) {
  const layoutHash = `layout-${shift}`;
  return {
    contract: SESSION_CONTRACT, documentId, title: 'Pump test record', revision: 1, capabilities,
    page: { sourceHash: 'sample-source', layoutHash, pageNumber: 1, width: 600, height: 400 },
    image: `data:image/svg+xml,${encodeURIComponent(pageSvg(shift))}`,
    annotations: [
      { id: 'inlet', type: 'text', bbox: { x: .42, y: .23, width: .13, height: .06 }, extractedText: '95 kPa', latex: null, uncertain: false, uncertaintyReason: '', label: 'Inlet', note: 'Within range', source: 'manual', editedByHuman: true, layoutHash: 'layout-0' },
      { id: 'outlet', type: 'text', bbox: { x: .42, y: .33, width: .15, height: .06 }, extractedText: '110 kPa', latex: null, uncertain: true, uncertaintyReason: 'The limit is not on this page.', label: 'Outlet', note: '', source: 'ai', layoutHash: 'layout-0' },
    ],
  };
}

/** Stands in for the host's database. It keeps the saved session in this tab and answers a repeated request once. */
export class SampleStore {
  constructor(session) {
    this.key = `annotator-host:${session.documentId}`; this.answered = new Map();
    const saved = JSON.parse(sessionStorage.getItem(this.key) ?? 'null');
    this.session = saved && saved.page.layoutHash === session.page.layoutHash ? { ...saved, capabilities: session.capabilities } : session;
  }
  set(session) { this.session = session; sessionStorage.setItem(this.key, JSON.stringify(session)); }
  save(request) {
    const { session, result } = applySave(this.session, request, this.answered);
    if (result.status === 'saved') this.answered.set(request.requestId, result);
    this.set(session); return result;
  }
}
