/**
 * Reads a dropped or chosen file into plain text, entirely in this tab.
 * PDFs are parsed with pdf.js (loaded only when needed); nothing is uploaded.
 */

export class FileReadError extends Error {}

const MAX_BYTES = 15 * 1024 * 1024;

export async function readFileText(file: File): Promise<string> {
  if (file.size > MAX_BYTES) throw new FileReadError('This file is too big. Please use a file under 15 MB.');
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return readPdf(file);
  if (file.type.startsWith('text/') || /\.(txt|md|eml|csv)$/.test(name)) return file.text();
  throw new FileReadError('Masker reads PDF and text files. For other files, copy the text and paste it.');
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
