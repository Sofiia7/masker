/**
 * Reads a dropped or chosen file into plain text, entirely in this tab.
 * PDFs are parsed with pdf.js (loaded only when needed); nothing is uploaded.
 */

export class FileReadError extends Error {}

const MAX_BYTES = 15 * 1024 * 1024;

/** Reads a photo into text; only provided when Gemini Nano can run on this computer. */
export type ImageReader = (jpeg: Blob) => Promise<string>;

const IMAGE_NAME = /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/;

export async function readFileText(file: File, readImage?: ImageReader): Promise<string> {
  if (file.size > MAX_BYTES) throw new FileReadError('This file is too big. Please use a file under 15 MB.');
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return readPdf(file);
  if (file.type.startsWith('text/') || /\.(txt|md|eml|csv)$/.test(name)) return file.text();
  if (file.type.startsWith('image/') || IMAGE_NAME.test(name)) {
    if (!readImage) {
      throw new FileReadError(
        'Photos are read by on-device AI (Gemini Nano in desktop Chrome), which is not available here. ' +
          'Photos are never sent to the cloud, so please type or paste the text instead.',
      );
    }
    const text = (await readImage(await toJpeg(file))).trim();
    if (!text) throw new FileReadError('No text was found in this photo. Try a sharper photo, or paste the text.');
    return text;
  }
  throw new FileReadError('Masker reads PDFs, photos and text files. For other files, copy the text and paste it.');
}

/** Decodes a photo and shrinks it to at most 1600 px, so the local model reads it faster. */
async function toJpeg(file: File): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new FileReadError('This photo format cannot be opened here (for example HEIC from an iPhone). Save it as JPEG or PNG and try again.');
  }
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

async function readPdf(file: File): Promise<string> {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  const data = new Uint8Array(await file.arrayBuffer());
  const task = pdfjs.getDocument({ data, disableFontFace: true });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, 30); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = '';
      let lastY: number | undefined;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const y = item.transform[5];
        const height = item.height || 10;
        // A big vertical jump means a new paragraph.
        if (lastY !== undefined && lastY - y > height * 1.8 && !text.endsWith('\n\n')) text += text.endsWith('\n') ? '\n' : '\n\n';
        text += item.str;
        if (item.hasEOL) text += '\n';
        lastY = y;
      }
      pages.push(text.trim());
    }
  } finally {
    await task.destroy();
  }
  const all = pages.filter(Boolean).join('\n\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (!all.trim()) throw new FileReadError('This PDF looks like a scan with no text inside. Copy the text from it and paste it here.');
  return all;
}
