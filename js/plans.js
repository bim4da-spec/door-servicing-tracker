// Level plan import. PDFs are rendered once to an image at import, so viewing needs no PDF library.
import * as db from './db.js';

const MAX_SIDE = 3000;
let pdfjs;

async function loadPdfJs() {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

export function isPdf(file) {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

export async function pdfPageCount(file) {
  const lib = await loadPdfJs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const n = doc.numPages;
  doc.destroy();
  return n;
}

async function canvasFromPdf(file, pageNo) {
  const lib = await loadPdfJs();
  const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
  const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: MAX_SIDE / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  doc.destroy();
  return canvas;
}

async function canvasFromImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const toBlob = (canvas, type, q) => new Promise(res => canvas.toBlob(res, type, q));

// Returns { planBlobId, planW, planH }.
export async function importPlan(file, pageNo = 1) {
  const canvas = isPdf(file) ? await canvasFromPdf(file, pageNo) : await canvasFromImage(file);
  // Line drawings compress well as PNG; fall back to JPEG if the PNG is large.
  let blob = await toBlob(canvas, 'image/png');
  let ext = 'png';
  if (blob.size > 4 * 1024 * 1024) { blob = await toBlob(canvas, 'image/jpeg', 0.85); ext = 'jpg'; }
  const id = `plan_${crypto.randomUUID()}.${ext}`;
  await db.putBlob(id, blob);
  return { planBlobId: id, planW: canvas.width, planH: canvas.height };
}
