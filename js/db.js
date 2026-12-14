// IndexedDB storage. Every synced record has: id, updatedAt (ms), deleted (tombstone).
// Photos and plan images live in the "blobs" store and are never changed once written.

const DB_NAME = 'door-servicing';
const DB_VERSION = 1;

export const STORES = ['projects', 'buildings', 'levels', 'doors', 'services', 'issues'];

const INDEXES = {
  buildings: ['projectId'],
  levels: ['buildingId'],
  doors: ['buildingId', 'levelId'],
  services: ['doorId'],
  issues: ['doorId'],
};

let dbPromise;
const listeners = new Set();

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of STORES) {
        if (db.objectStoreNames.contains(name)) continue;
        const os = db.createObjectStore(name, { keyPath: 'id' });
        for (const idx of INDEXES[name] || []) os.createIndex(idx, idx);
      }
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function wrap(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}

async function tx(store, mode = 'readonly') {
  const db = await open();
  return db.transaction(store, mode).objectStore(store);
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed(store) { for (const fn of listeners) fn(store); }

export async function get(store, id) {
  if (!id) return undefined;
  const rec = await wrap((await tx(store)).get(id));
  return rec && !rec.deleted ? rec : undefined;
}

export async function all(store, { includeDeleted = false } = {}) {
  const recs = await wrap((await tx(store)).getAll());
  return includeDeleted ? recs : recs.filter(r => !r.deleted);
}

export async function byIndex(store, index, value) {
  const recs = await wrap((await tx(store)).index(index).getAll(value));
  return recs.filter(r => !r.deleted);
}

export async function put(store, rec) {
  const now = Date.now();
  const out = { createdAt: now, ...rec, updatedAt: now, deleted: false };
  await wrap((await tx(store, 'readwrite')).put(out));
  changed(store);
  return out;
}

export async function remove(store, id) {
  const os = await tx(store, 'readwrite');
  const rec = await wrap(os.get(id));
  if (!rec) return;
  await wrap(os.put({ ...rec, deleted: true, updatedAt: Date.now() }));
  changed(store);
}

// Used by sync and backup import: keeps the incoming updatedAt.
export async function putRaw(store, recs) {
  if (!recs.length) return;
  const db = await open();
  await new Promise((res, rej) => {
    const t = db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    for (const r of recs) os.put(r);
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
  changed(store);
}

// ---- Blobs (photos, plans)

export async function putBlob(id, blob) {
  await wrap((await tx('blobs', 'readwrite')).put({ id, blob, type: blob.type, size: blob.size }));
}

export async function getBlob(id) {
  const rec = await wrap((await tx('blobs')).get(id));
  return rec?.blob;
}

export async function blobIds() {
  return wrap((await tx('blobs')).getAllKeys());
}

const urlCache = new Map();
export async function blobUrl(id) {
  if (urlCache.has(id)) return urlCache.get(id);
  const blob = await getBlob(id);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  urlCache.set(id, url);
  return url;
}

// ---- Settings (not synced)

export async function getMeta(key, fallback = undefined) {
  const rec = await wrap((await tx('meta')).get(key));
  return rec ? rec.value : fallback;
}

export async function setMeta(key, value) {
  await wrap((await tx('meta', 'readwrite')).put({ key, value }));
}
