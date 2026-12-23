import type { ConvertedDocument } from './types';

/** What the open copy of a document can and can't do, so a missing link to the original is stated and not assumed. */
export type DocumentCapabilities = {
  layout: 'original' | 'reflowed' | 'picture';
  /** `ids`: text elements with the converter's ids. `text`: text without ids. `none`: only positions can be saved. */
  elements: 'ids' | 'text' | 'none';
  /** Pages are still pictures everywhere: animation in a slide or an SVG is not played. */
  motion: 'still';
};
export function documentCapabilities(document: Pick<ConvertedDocument, 'fileType' | 'converter' | 'demo'>): DocumentCapabilities {
  const type = document.fileType.toLowerCase(); const office = ['docx', 'pptx', 'xlsx'].includes(type);
  if (!office && type !== 'pdf') return { layout: 'picture', elements: 'none', motion: 'still' };
  if (document.converter?.name === 'astra-browser-preview') return office ? { layout: 'reflowed', elements: 'text', motion: 'still' } : { layout: 'picture', elements: 'none', motion: 'still' };
  return { layout: 'original', elements: document.converter ? 'ids' : 'none', motion: 'still' };
}
