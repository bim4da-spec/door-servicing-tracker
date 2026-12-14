// QR stickers and scanning. Sticker URL: <app url>#/b/<buildingId>/d/<doorNumber>
/* global qrcode, jsQR */
import * as db from './db.js';
import { normDoorNo } from './util.js';

export async function appBaseUrl() {
  const custom = (await db.getMeta('stickerBaseUrl', '')).trim();
  return custom || (location.origin + location.pathname);
}

export async function doorUrl(buildingId, number) {
  return `${await appBaseUrl()}#/b/${buildingId}/d/${encodeURIComponent(normDoorNo(number))}`;
}

export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const margin = 2;
  const size = n + margin * 2;
  let path = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if (qr.isDark(r, c)) path += `M${c + margin} ${r + margin}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">
    <rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

// Turns scanned text into a route. Accepts our sticker URLs or a bare door number.
export function routeFromScan(text) {
  const t = String(text || '').trim();
  const m = t.match(/#\/b\/([^/]+)\/d\/([^/?#\s]+)/);
  if (m) return `#/b/${m[1]}/d/${m[2]}`;
  return `#/find/${encodeURIComponent(normDoorNo(t))}`;
}

// Starts the camera in <video> and calls onResult(text) once a code is read. Returns stop().
export async function startScanner(video, onResult) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }, audio: false,
  });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  await video.play();

  let detector = null;
  if ('BarcodeDetector' in window) {
    try { detector = new BarcodeDetector({ formats: ['qr_code'] }); } catch { detector = null; }
  }
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let stopped = false;

  const stop = () => {
    stopped = true;
    stream.getTracks().forEach(t => t.stop());
    video.srcObject = null;
  };

  const tick = async () => {
    if (stopped) return;
    if (video.readyState >= 2 && video.videoWidth) {
      let text = null;
      if (detector) {
        const codes = await detector.detect(video).catch(() => []);
        text = codes[0]?.rawValue || null;
      } else {
        const scale = Math.min(1, 800 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        text = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || null;
      }
      if (text && !stopped) { stop(); onResult(text); return; }
    }
    setTimeout(tick, 200);
  };
  tick();
  return stop;
}
