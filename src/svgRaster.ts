export const saveBlob = (blob: Blob, name: string) => { const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };

/** Draws an SVG as a PNG. With a function the size follows from the drawing's own size. */
export async function svgToPng(svg: string, size: (width: number, height: number) => { width: number; height: number }): Promise<{ blob: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const image = new Image(); image.src = url; await image.decode();
    const { width, height } = size(image.naturalWidth, image.naturalHeight);
    if (width * height > 64_000_000) throw new Error('The picture is too large. Choose a smaller size.');
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(width)); canvas.height = Math.max(1, Math.round(height));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG');
    return { blob, width: canvas.width, height: canvas.height };
  } finally { URL.revokeObjectURL(url); }
}
