// Small UI helpers: dialogs, toasts, photo strips, lightbox.
import * as db from './db.js';
import { h, compressImage } from './util.js';

export function toast(msg, ms = 2500) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// Shows a form in a dialog. Resolves with an object of field values, or null if cancelled.
export function formDialog(title, innerHtml, { submit = 'Save', danger = null } = {}) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = `
      <form method="dialog" class="dialog-form">
        <h2>${h(title)}</h2>
        ${innerHtml}
        <div class="row end">
          ${danger ? `<button type="button" class="btn danger" data-act="danger">${h(danger)}</button><span class="grow"></span>` : ''}
          <button type="button" class="btn" data-act="cancel">Cancel</button>
          <button type="submit" class="btn primary">${h(submit)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const form = dlg.querySelector('form');
    let result = null;
    form.addEventListener('submit', e => {
      if (!form.reportValidity()) { e.preventDefault(); return; }
      result = Object.fromEntries(new FormData(form).entries());
      for (const el of form.querySelectorAll('input[type=file]')) result[el.name] = el.files;
    });
    dlg.querySelector('[data-act=cancel]').onclick = () => dlg.close();
    const dangerBtn = dlg.querySelector('[data-act=danger]');
    if (dangerBtn) dangerBtn.onclick = () => { result = { __danger: true }; dlg.close(); };
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    dlg.showModal();
    form.querySelector('input:not([type=hidden]),textarea,select')?.focus();
  });
}

export async function confirmDialog(message, okLabel = 'Delete') {
  const r = await formDialog('Please confirm', `<p>${h(message)}</p>`, { submit: okLabel });
  return !!r;
}

// Photo strip with add/remove. Keeps a live array of blob ids on the container.
export function photoField(ids = [], name = 'photos') {
  return `
    <div class="photo-field" data-photo-field="${h(name)}" data-ids="${h(JSON.stringify(ids))}">
      <div class="thumbs"></div>
      <label class="btn small">📷 Add photos
        <input type="file" accept="image/*" capture="environment" multiple hidden>
      </label>
    </div>`;
}

export function bindPhotoFields(root) {
  for (const field of root.querySelectorAll('[data-photo-field]')) {
    const thumbs = field.querySelector('.thumbs');
    const render = async () => {
      const ids = JSON.parse(field.dataset.ids);
      const urls = await Promise.all(ids.map(id => db.blobUrl(id)));
      thumbs.innerHTML = ids.map((id, i) => `
        <span class="thumb"><img src="${urls[i]}" data-full="${id}" alt="Photo">
          <button type="button" class="x" data-rm="${id}" aria-label="Remove photo">×</button></span>`).join('');
    };
    thumbs.addEventListener('click', e => {
      const rm = e.target.closest('[data-rm]');
      if (rm) {
        field.dataset.ids = JSON.stringify(JSON.parse(field.dataset.ids).filter(x => x !== rm.dataset.rm));
        render();
      }
    });
    field.querySelector('input[type=file]').addEventListener('change', async e => {
      const ids = JSON.parse(field.dataset.ids);
      for (const file of e.target.files) {
        const blob = await compressImage(file);
        const id = 'p_' + crypto.randomUUID() + '.jpg';
        await db.putBlob(id, blob);
        ids.push(id);
      }
      e.target.value = '';
      field.dataset.ids = JSON.stringify(ids);
      render();
    });
    render();
  }
}

export function photoFieldValue(root, name = 'photos') {
  const el = root.querySelector(`[data-photo-field="${name}"]`);
  return el ? JSON.parse(el.dataset.ids) : [];
}

export async function thumbsHtml(ids = []) {
  if (!ids.length) return '';
  const urls = await Promise.all(ids.map(id => db.blobUrl(id)));
  return `<div class="thumbs">${ids.map((id, i) =>
    urls[i] ? `<span class="thumb"><img src="${urls[i]}" data-full="${id}" alt="Photo"></span>`
            : `<span class="thumb missing" title="Photo not downloaded yet. Sync to fetch it.">⟳</span>`).join('')}</div>`;
}

// Tap any thumbnail to view it full screen.
document.addEventListener('click', async e => {
  const img = e.target.closest('img[data-full]');
  if (!img) return;
  const url = await db.blobUrl(img.dataset.full);
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.innerHTML = `<img src="${url}" alt="Photo">`;
  box.onclick = () => box.remove();
  document.body.appendChild(box);
});
