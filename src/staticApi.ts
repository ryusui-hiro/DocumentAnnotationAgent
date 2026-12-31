import { assetUrl } from './runtime';
import { importStaticDocument, type StaticDocumentImport } from './staticDocuments';
import { runStaticIntent, runStaticStepProposals, runStaticVideoAnalysis, staticTestConnection } from './staticProvider';
import { createSvgPreviewUrl, revokeSvgPreviewUrl } from 'document-svg/preview-ui';
import type { ConvertedDocument } from './types';
import type { PaperOcrDemo } from './paperOcrTypes';
import { paper as publishedPaper } from '../public/demos/openai-paper-ocr.json';
import { modelIds } from './modelCapabilities';
import { PreviewPageError } from './staticPageLoader';

type LocalDocument = StaticDocumentImport;
const documents = new Map<string, LocalDocument>();
const activePages = new Map<string, Set<number>>();
let demoId: string | undefined;
let demoData: Promise<Omit<PaperOcrDemo, 'document'>> | undefined;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });
const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer))].map((value) => value.toString(16).padStart(2, '0')).join('');
function register(value: LocalDocument) {
  // Do not evict documents: an explicit limit prevents silent loss of another active file.
  if (documents.size >= 20 && !documents.has(value.document.documentId)) throw failure('This tab already has 20 documents. Export your work and reload before opening more.', 413);
  documents.set(value.document.documentId, value);
  return value.document;
}
async function publishedDemo() {
  return demoData ??= fetch(assetUrl('demos/openai-paper-ocr.json')).then(async (response) => {
    if (!response.ok) throw new Error('The paper demo could not be downloaded.');
    return response.json();
  }).catch((error) => { demoData = undefined; throw error; });
}
function localDocument(id: string) {
  const value = documents.get(id);
  if (!value) throw failure('This document is no longer in browser memory. Open the source file again.', 410);
  return value;
}
async function pageImage(svg: string) {
  const url = createSvgPreviewUrl(svg);
  try {
    const image = new Image();
    const loaded = new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('Could not render this document page.')); });
    image.src = url; await loaded;
    const scale = Math.min(4, 2200 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('Canvas rendering is unavailable.');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/png');
  } finally { revokeSvgPreviewUrl(url); }
}
function streamIntent(body: Record<string, any>, signal?: AbortSignal | null) {
  const source = localDocument(String(body.documentId));
  const pageNumber = Number(body.pageNumber);
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > source.svgs.length) throw failure('Choose a valid document page.');
  const pages = activePages.get(source.document.documentId) ?? new Set<number>();
  if (pages.has(pageNumber) || pages.size >= 3) throw failure('This page is already running, or three pages are active. Wait for a page to finish.', 409);
  if (!body.settings?.apiKey?.trim() && body.settings?.provider !== 'openai-compatible') throw failure('Enter your API endpoint and key in Settings first.');
  if (body.settings.provider === 'codex-app-server') throw failure('Codex App Server requires a connected document API server. GitHub Pages cannot start a local CLI.', 503);
  pages.add(pageNumber); activePages.set(source.document.documentId, pages);
  const abort = new AbortController(); const onAbort = () => abort.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) abort.abort();
  let closed = false;
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: string, value: unknown) => { if (!closed) controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)); };
      void (async () => {
        try {
          const sourcePageNumber = (source.document as ConvertedDocument & { paperSource?: PaperOcrDemo['paper'] }).paperSource?.sourcePages[pageNumber - 1] ?? pageNumber;
          emit('start', { pageNumber, sourcePageNumber, provider: body.settings.provider, model: body.model });
          emit('activity', { phase: 'analyzing', message: 'Rendering the page in your browser.', pageNumber });
          const svg = source.loadPage ? await source.loadPage(pageNumber, abort.signal) : source.svgs[pageNumber - 1];
          const imageDataUrl = await pageImage(svg);
          abort.signal.throwIfAborted();
          const result = await runStaticIntent({ imageDataUrl, instruction: body.instruction, labelRules: body.labelRules, pageNumber, sourcePageNumber, model: body.model, settings: body.settings, signal: abort.signal,
            onBlock: (block) => emit('block', { block, pageNumber }), onActivity: (activity) => emit('activity', { ...activity, pageNumber }) });
          emit('complete', result);
        } catch (error) { if (!abort.signal.aborted) emit('error', { pageNumber, error: error instanceof Error ? error.message : 'The API request failed.' }); }
        finally {
          pages.delete(pageNumber); if (!pages.size) activePages.delete(source.document.documentId);
          signal?.removeEventListener('abort', onAbort);
          if (!closed) { closed = true; controller.close(); }
        }
      })();
    },
    cancel() { closed = true; abort.abort(); },
  }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' } });
}
/** In a Pages build, these routes never make a request to a nonexistent /api backend. */
export async function staticApiFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    const route = new URL(path,'https://browser.local').pathname;
    if (route === '/api/health') return json({ok:true,provider:'browser',aiConfigured:false,codexAppServerConfigured:false,browserMode:true,models:modelIds,maxUploadMb:30,conversion:'browser'});
    if (route === '/api/demo/paper-ocr') {
      const data=await publishedDemo();
      let source=demoId?documents.get(demoId):undefined;
      if (!source) {
        const [previewResponse,pdfResponse]=await Promise.all([fetch(assetUrl('demos/openai-paper-preview.json')),fetch(assetUrl('demos/openai-paper-selected.pdf'))]);
        if(!previewResponse.ok||!pdfResponse.ok)throw new Error('The paper preview could not be downloaded.');
        const preview=await previewResponse.json(); const sourceBuffer=new Uint8Array(await pdfResponse.arrayBuffer());
        const document:ConvertedDocument={documentId:crypto.randomUUID(),fileName:'openai-paper-selected.pdf',fileType:'pdf',sourceHash:await hash(sourceBuffer),pageCount:preview.pages.length,elapsedMs:0,needsReview:false,warnings:[],demo:true,pages:preview.pages.map((p:any)=>({pageNumber:p.number,width:p.widthPoints,height:p.heightPoints,warnings:[],warningCount:0}))};
        Object.assign(document,{paperSource:data.paper}); source={document,sourceBuffer,svgs:preview.pages.map((p:any)=>p.svg)};register(source);demoId=document.documentId;
      }
      return json({...data,document:source.document});
    }
    if (route === '/api/convert') {
      if (!(init?.body instanceof FormData)) throw failure('Choose a file to open.');
      const file=init.body.get('file'); if(!(file instanceof File))throw failure('Choose a file to open.');
      const source=await importStaticDocument(file,{worksheets:init.body.get('worksheets')==='visible'?'visible':'all',progressivePdf:init.body.get('progressivePdf')==='1',signal:init.signal??undefined});
      // Only the exact published PDF needs paper-specific metadata. The bundled
      // hash comes from the same demo manifest, independently of its availability
      // over HTTP. Ordinary local PDFs must not wait for a demo asset request.
      if(source.document.fileType==='pdf' && source.document.sourceHash===publishedPaper.selectedSha256){
        const demo=await publishedDemo().catch(()=>undefined);
        if(demo && source.document.sourceHash === (demo.paper as PaperOcrDemo['paper'] & {selectedSha256?:string}).selectedSha256) Object.assign(source.document,{paperSource:demo.paper});
      }
      return json(register(source));
    }
    const cacheMatch=route.match(/^\/api\/documents\/([^/]+)\/preview-cache$/);
    if(cacheMatch){
      if(init?.method!=='POST')throw failure('Use POST to release preview data.',405);
      const source=localDocument(cacheMatch[1]);
      if(!source.releasePreviews)throw failure('This document does not use progressive previews.',409);
      if(activePages.get(source.document.documentId)?.size)throw failure('Wait for active analysis before releasing previews.',409);
      await source.releasePreviews();
      init?.signal?.throwIfAborted();
      return json({released:true});
    }
    const pageMatch=route.match(/^\/api\/documents\/([^/]+)\/pages\/(\d+)\.svg$/);
    if(pageMatch){
      const source=localDocument(pageMatch[1]); const number=Number(pageMatch[2]);
      if(!Number.isSafeInteger(number)||number<1||number>source.document.pageCount)throw failure('Page not found.',404);
      const svg=source.loadPage?await source.loadPage(number,init?.signal??undefined):source.svgs[number-1];
      if(!svg)throw failure('Page not found.',404);
      const layoutHash=source.document.pages[number-1]?.layoutHash;
      return new Response(svg,{headers:{'Content-Type':'image/svg+xml',...(layoutHash?{'X-Page-Layout-Hash':layoutHash}:{})}});
    }
    const identity=route.match(/^\/api\/documents\/([^/]+)\/identity$/);
    if(identity){const {document}=localDocument(identity[1]);return json({documentId:document.documentId,sourceHash:document.sourceHash,fileName:document.fileName});}
    const body=typeof init?.body==='string'?JSON.parse(init.body):{};
    if(route==='/api/ai/test')return json(await staticTestConnection(body.settings,body.model,init?.signal??undefined));
    if(route==='/api/ai/intent-stream')return streamIntent(body,init?.signal);
    if(route==='/api/ai/step-proposals')return json(await runStaticStepProposals({input:body.input,settings:body.settings,model:body.model,signal:init?.signal??undefined}));
    if(route==='/api/ai/video-analysis'){
      if(!body.measureOnly&&!body.settings?.apiKey?.trim()&&body.settings?.provider!=='openai-compatible')throw failure('Enter your API endpoint and key in Settings first.');
      if(!body.measureOnly&&body.settings?.provider==='codex-app-server')throw failure('Codex App Server requires a connected document API server. GitHub Pages cannot start a local CLI.',503);
      return json(await runStaticVideoAnalysis(body,init?.signal??undefined));
    }
    const exportMatch=route.match(/^\/api\/documents\/([^/]+)\/export$/);
    if(exportMatch) {
      const { exportStaticPdf } = await import('./staticPdfExport');
      return await exportStaticPdf(localDocument(exportMatch[1]), body.documentAnnotations);
    }
    if(route==='/api/codex/models')throw failure('Codex App Server needs a connected document API server. The static website cannot launch a CLI.',503);
    return json({error:'This advanced operation requires a connected document API server. The browser workspace supports local import, manual annotations and direct API analysis.'},501);
  }catch(error){if(init?.signal?.aborted)throw init.signal.reason;const status=error&&typeof error==='object'&&'status'in error?Number(error.status):500;return json({error:error instanceof Error?error.message:'The browser operation failed.',...(error instanceof PreviewPageError?{code:error.code}:{})},status>=400&&status<=599?status:500);}
}
