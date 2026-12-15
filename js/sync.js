// Sync through a Dropbox app folder, plus backup export/import.
// Remote layout (inside Apps/<app name>/):  data.json  (all records)   blobs/<id>  (photos, plans)
// Merge rule: per record, the newer updatedAt wins. Deletes are tombstones, so they sync too.
import * as db from './db.js';
import { DROPBOX_APP_KEY } from './config.js';
import { blobToBase64, base64ToBlob, download, todayISO } from './util.js';

const API = 'https://api.dropboxapi.com';
const CONTENT = 'https://content.dropboxapi.com';

// ---------- Merge (shared by Dropbox sync and backup import)

async function mergeIn(remote) {
  let changed = 0;
  for (const store of db.STORES) {
    const local = new Map((await db.all(store, { includeDeleted: true })).map(r => [r.id, r]));
    const newer = (remote[store] || []).filter(r => !local.has(r.id) || r.updatedAt > local.get(r.id).updatedAt);
    await db.putRaw(store, newer);
    changed += newer.length;
  }
  return changed;
}

async function snapshot() {
  const out = { format: 'door-servicing', version: 1, exportedAt: Date.now() };
  for (const store of db.STORES) out[store] = await db.all(store, { includeDeleted: true });
  return out;
}

function referencedBlobIds(data) {
  const ids = new Set();
  for (const l of data.levels || []) if (!l.deleted && l.planBlobId) ids.add(l.planBlobId);
  for (const s of data.services || []) if (!s.deleted) (s.photoIds || []).forEach(i => ids.add(i));
  for (const i of data.issues || []) if (!i.deleted) (i.photoIds || []).forEach(x => ids.add(x));
  return ids;
}

// ---------- Backup file

export async function exportBackup() {
  const data = await snapshot();
  const blobs = {};
  for (const id of referencedBlobIds(data)) {
    const b = await db.getBlob(id);
    if (b) blobs[id] = { type: b.type, data: await blobToBase64(b) };
  }
  data.blobs = blobs;
  download(`door-servicing-backup-${todayISO()}.json`, JSON.stringify(data), 'application/json');
}

export async function importBackup(file) {
  const data = JSON.parse(await file.text());
  if (data.format !== 'door-servicing') throw new Error('This is not a door servicing backup file.');
  const have = new Set(await db.blobIds());
  for (const [id, b] of Object.entries(data.blobs || {})) {
    if (!have.has(id)) await db.putBlob(id, base64ToBlob(b.data, b.type));
  }
  return mergeIn(data);
}

// ---------- Dropbox auth (OAuth PKCE, no secret needed in the browser)

// The key built into the app wins; the Settings box is only used when none is built in.
async function appKey() {
  return DROPBOX_APP_KEY || (await db.getMeta('dropboxAppKey', ''));
}

export const builtInAppKey = !!DROPBOX_APP_KEY;

function redirectUri() { return location.origin + location.pathname; }

function b64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function isConnected() { return !!(await db.getMeta('dropboxRefresh')); }

export async function connect() {
  const key = await appKey();
  if (!key) throw new Error('Enter the Dropbox app key first (see the setup guide).');
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = b64url(crypto.getRandomValues(new Uint8Array(12)));
  sessionStorage.setItem('dbx_pkce', JSON.stringify({ verifier, state }));
  const params = new URLSearchParams({
    client_id: key, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
    token_access_type: 'offline', redirect_uri: redirectUri(), state,
  });
  location.href = `https://www.dropbox.com/oauth2/authorize?${params}`;
}

// Call at start-up: finishes the sign-in when Dropbox redirects back with ?code=
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return false;
  const saved = JSON.parse(sessionStorage.getItem('dbx_pkce') || 'null');
  sessionStorage.removeItem('dbx_pkce');
  history.replaceState(null, '', redirectUri() + '#/settings');
  if (q.has('error')) throw new Error('Dropbox sign-in was cancelled.');
  if (!saved || saved.state !== q.get('state')) throw new Error('Dropbox sign-in failed (state mismatch). Try again.');
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      code: q.get('code'), grant_type: 'authorization_code', client_id: await appKey(),
      code_verifier: saved.verifier, redirect_uri: redirectUri(),
    }),
  });
  if (!res.ok) throw new Error('Dropbox sign-in failed: ' + await res.text());
  const tok = await res.json();
  await db.setMeta('dropboxRefresh', tok.refresh_token);
  await db.setMeta('dropboxAccess', { token: tok.access_token, expires: Date.now() + (tok.expires_in - 60) * 1000 });
  return true;
}

export async function disconnect() {
  await db.setMeta('dropboxRefresh', null);
  await db.setMeta('dropboxAccess', null);
}

async function accessToken() {
  const cur = await db.getMeta('dropboxAccess');
  if (cur && cur.expires > Date.now()) return cur.token;
  const refresh = await db.getMeta('dropboxRefresh');
  if (!refresh) throw new Error('Dropbox is not connected.');
  const res = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: await appKey() }),
  });
  if (!res.ok) throw new Error('Dropbox session expired. Connect again in Settings.');
  const tok = await res.json();
  await db.setMeta('dropboxAccess', { token: tok.access_token, expires: Date.now() + (tok.expires_in - 60) * 1000 });
  return tok.access_token;
}

// ---------- Dropbox calls

async function rpc(path, body) {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 409) return { error: await res.json() };
  if (!res.ok) throw new Error(`Dropbox ${path} failed (${res.status})`);
  return res.json();
}

async function downloadFile(path) {
  const res = await fetch(CONTENT + '/2/files/download', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(), 'Dropbox-API-Arg': JSON.stringify({ path }) },
  });
  if (res.status === 409) return null;
  if (!res.ok) throw new Error(`Dropbox download failed (${res.status})`);
  return res.blob();
}

async function uploadFile(path, blob, mode) {
  const res = await fetch(CONTENT + '/2/files/upload', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + await accessToken(),
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': JSON.stringify({ path, mode, autorename: false, mute: true }),
    },
    body: blob,
  });
  if (res.status === 409) return { conflict: true };
  if (!res.ok) throw new Error(`Dropbox upload failed (${res.status})`);
  return res.json();
}

async function listRemoteBlobs() {
  const names = new Set();
  let r = await rpc('/2/files/list_folder', { path: '/blobs', limit: 2000 });
  if (r.error) return names; // folder not created yet
  for (;;) {
    for (const e of r.entries) if (e['.tag'] === 'file') names.add(e.name);
    if (!r.has_more) break;
    r = await rpc('/2/files/list_folder/continue', { cursor: r.cursor });
  }
  return names;
}

// ---------- Sync

let running = null;
export function syncing() { return !!running; }

export function sync(onProgress = () => {}) {
  if (!running) running = doSync(onProgress).finally(() => { running = null; });
  return running;
}

async function doSync(onProgress) {
  let pulled = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    onProgress('Downloading changes…');
    const meta = await rpc('/2/files/get_metadata', { path: '/data.json' });
    let mode = { '.tag': 'add' };
    if (!meta.error) {
      const blob = await downloadFile('/data.json');
      if (blob) pulled += await mergeIn(JSON.parse(await blob.text()));
      mode = { '.tag': 'update', update: meta.rev };
    }
    onProgress('Uploading changes…');
    const data = await snapshot();
    const up = await uploadFile('/data.json', new Blob([JSON.stringify(data)], { type: 'application/json' }), mode);
    if (up.conflict) continue; // another device synced in between: merge again

    // Photos and plans
    const wanted = referencedBlobIds(data);
    const local = new Set(await db.blobIds());
    const remote = await listRemoteBlobs();
    const toUpload = [...local].filter(id => wanted.has(id) && !remote.has(id));
    const toDownload = [...wanted].filter(id => !local.has(id) && remote.has(id));
    let i = 0;
    for (const id of toUpload) {
      onProgress(`Uploading photos ${++i}/${toUpload.length}…`);
      await uploadFile('/blobs/' + id, await db.getBlob(id), { '.tag': 'overwrite' });
    }
    i = 0;
    for (const id of toDownload) {
      onProgress(`Downloading photos ${++i}/${toDownload.length}…`);
      const b = await downloadFile('/blobs/' + id);
      if (b) await db.putBlob(id, new Blob([b], { type: id.endsWith('.png') ? 'image/png' : 'image/jpeg' }));
    }
    await db.setMeta('lastSync', Date.now());
    return { pulled, uploadedFiles: toUpload.length, downloadedFiles: toDownload.length };
  }
  throw new Error('Sync kept clashing with another device. Try again in a minute.');
}
