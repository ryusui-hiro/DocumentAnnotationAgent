import { saveBlob, svgToPng } from '../svgRaster';
import { composeSvg, type AssetProject } from './project';
import type { Dom } from './svgAsset';

export const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });
export const projectPng = async (project: AssetProject, width: number, dom: Dom) => (await svgToPng(composeSvg(project, dom, { width }), () => ({ width, height: width * project.height / project.width }))).blob;

async function pdf(project: AssetProject, width: number, dom: Dom): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const file = await PDFDocument.create(); file.setTitle(project.name); file.setCreator('Astra Annotator');
  const picture = await file.embedPng(await (await projectPng(project, Math.min(width * 2, 4000), dom)).arrayBuffer());
  // 96 px to the inch, as in CSS.
  const page = file.addPage([width * 0.75, width * 0.75 * project.height / project.width]);
  page.drawImage(picture, { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
  return new Blob([Uint8Array.from(await file.save()).buffer], { type: 'application/pdf' });
}

/** One file per size, zipped when there is more than one. */
export async function exportProject(project: AssetProject, dom: Dom) {
  const { format, widths } = project.output; const files: Array<{ name: string; blob: Blob }> = [];
  for (const width of widths) {
    const blob = format === 'svg' ? new Blob([composeSvg(project, dom, { width })], { type: 'image/svg+xml' }) : format === 'png' ? await projectPng(project, width, dom) : await pdf(project, width, dom);
    files.push({ name: `${project.name}-${width}.${format}`, blob });
  }
  if (files.length === 1) { saveBlob(files[0]!.blob, files[0]!.name); return; }
  const { default: JSZip } = await import('jszip'); const zip = new JSZip();
  for (const { name, blob } of files) zip.file(name, await blob.arrayBuffer());
  saveBlob(await zip.generateAsync({ type: 'blob' }), `${project.name}-${format}.zip`);
}
