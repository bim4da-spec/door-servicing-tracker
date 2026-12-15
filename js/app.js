// Door Servicing Tracker: router and screens.
import * as db from './db.js';
import * as model from './model.js';
import * as sync from './sync.js';
import { importPlan, isPdf, pdfPageCount } from './plans.js';
import { readRows, planImport, runImport, TEMPLATE_CSV } from './importer.js';
import { collectReport, makePdf, makeXlsx, canShareFile, shareFile, saveFile } from './export.js';
import { doorUrl, qrSvg, startScanner, routeFromScan, appBaseUrl } from './qr.js';
import { formDialog, confirmDialog, toast, photoField, bindPhotoFields, photoFieldValue, thumbsHtml } from './ui.js';
import {
  h, todayISO, fmtDate, fmtDateTime, addMonths, normDoorNo, parseDoorNo, defaultDoorPrefix, csv, download,
} from './util.js';

export const APP_VERSION = '1.3.0';
const main = document.getElementById('main');
const titleEl = document.getElementById('title');
let cleanup = null;

// ---------------------------------------------------------------- Router

const routes = [
  [/^$/, home],
  [/^project\/([^/]+)$/, projectView],
  [/^building\/([^/]+)$/, buildingView],
  [/^level\/([^/]+)$/, levelView],
  [/^door\/([^/]+)$/, doorView],
  [/^b\/([^/]+)\/d\/([^/]+)$/, stickerResolve],
  [/^find\/([^/]*)$/, findDoor],
  [/^service\/new\/([^/]+)$/, id => serviceForm(null, id)],
  [/^service\/([^/]+)$/, id => serviceForm(id)],
  [/^issue\/new\/([^/]+)$/, id => issueForm(null, id)],
  [/^issue\/([^/]+)$/, id => issueForm(id)],
  [/^scan$/, scanView],
  [/^due$/, dueView],
  [/^export$/, exportView],
  [/^settings$/, settingsView],
  [/^stickers\/(level|building|door)\/([^/]+)$/, stickersView],
];

async function route() {
  if (cleanup) { try { cleanup(); } catch { /* ignore */ } cleanup = null; }
  const path = decodeURIComponent(location.hash.replace(/^#\/?/, '').split('?')[0]);
  document.body.classList.remove('print-mode');
  for (const [re, fn] of routes) {
    const m = path.match(re);
    if (m) {
      try { await fn(...m.slice(1)); } catch (e) { console.error(e); show('Error', `<p class="error">${h(e.message)}</p>`); }
      setActiveNav(path);
      window.scrollTo(0, 0);
      return;
    }
  }
  show('Not found', '<p>That page does not exist.</p><a class="btn" href="#/">Home</a>');
}

function show(title, html, { back = true } = {}) {
  titleEl.textContent = title;
  document.title = title === 'Door Servicing' ? title : `${title} · Door Servicing`;
  document.getElementById('back').hidden = !back;
  main.innerHTML = html;
}

function setActiveNav(path) {
  const key = path.split('/')[0] || 'home';
  for (const a of document.querySelectorAll('nav.bottom a')) a.classList.toggle('active', a.dataset.nav === key);
}

function query() {
  return new URLSearchParams(location.hash.split('?')[1] || '');
}

const go = hash => { location.hash = hash; };
const statusChip = s => `<span class="chip ${s}">${model.STATUS_LABEL[s]}</span>`;
const issueChip = n => n ? `<span class="chip issue">${n} open issue${n > 1 ? 's' : ''}</span>` : '';

async function technician() {
  let name = await db.getMeta('technician', '');
  if (!name) {
    const r = await formDialog('Your name', `
      <p>Your name is saved on the records you enter. You can change it in Settings.</p>
      <label>Name<input name="name" required autocomplete="name"></label>`);
    if (!r) return null;
    name = r.name.trim();
    await db.setMeta('technician', name);
  }
  return name;
}

function doorListHtml(summaries, { showWhere = null } = {}) {
  if (!summaries.length) return '<p class="muted">No doors yet.</p>';
  return `<ul class="list">${summaries.map(({ door, last, openIssues, status }) => `
    <li><a href="#/door/${door.id}">
      <span class="dot ${status}${openIssues ? ' has-issue' : ''}"></span>
      <span class="grow"><strong>${h(door.number)}</strong>
        ${showWhere ? `<small class="muted">${h(showWhere(door))}</small>` : ''}
        <small class="muted">${last ? 'Last service ' + fmtDate(last.date) : 'No service recorded'}${door.nextServiceDue ? ' · Next due ' + fmtDate(door.nextServiceDue) : ''}</small>
      </span>
      ${statusChip(status)} ${issueChip(openIssues)}
    </a></li>`).join('')}</ul>`;
}

function issuesSwitch(id) {
  return `<label class="switch"><input type="checkbox" id="${id}"> Open issues only</label>`;
}

// Open-issues-only filter: keeps doors with open issues, sorted by level then door number.
function openIssuesSorted(sums) {
  const cmp = model.byLevelThenDoor();
  return sums.filter(s => s.openIssues).sort((a, b) => cmp(a.door, b.door));
}

async function whereLookup() {
  const [projects, buildings, levels] = await Promise.all([db.all('projects'), db.all('buildings'), db.all('levels')]);
  const P = new Map(projects.map(p => [p.id, p])), B = new Map(buildings.map(b => [b.id, b])), L = new Map(levels.map(l => [l.id, l]));
  return door => {
    const b = B.get(door.buildingId), p = b && P.get(b.projectId), l = L.get(door.levelId);
    return [p?.name, b?.name, l?.name].filter(Boolean).join(' › ');
  };
}

// ---------------------------------------------------------------- Home

async function home() {
  const projects = (await db.all('projects')).sort((a, b) => a.name.localeCompare(b.name));
  const buildings = await db.all('buildings');
  const doors = await db.all('doors');
  const sums = await model.doorSummaries(doors);
  const overdue = sums.filter(s => s.status === 'overdue').length;
  const soon = sums.filter(s => s.status === 'soon').length;
  const issues = sums.reduce((n, s) => n + s.openIssues, 0);

  show('Door Servicing', `
    <div class="card search">
      <input id="q" type="search" placeholder="Find a door, e.g. T38-D27" autocapitalize="characters" autocomplete="off">
      <a class="btn primary" href="#/scan">📷 Scan</a>
    </div>
    <div class="row between">${issuesSwitch('homeIssues')}<a class="btn small" href="#/export">📤 Export issues</a></div>
    <div id="results"></div>
    <a class="card stats" href="#/due">
      <div><strong class="red">${overdue}</strong><small>Overdue</small></div>
      <div><strong class="amber">${soon}</strong><small>Due in 30 days</small></div>
      <div><strong class="red">${issues}</strong><small>Open issues</small></div>
      <div><strong>${doors.length}</strong><small>Doors</small></div>
    </a>
    <div class="row between"><h2>Projects</h2><button class="btn" id="addProject">+ Project</button></div>
    ${projects.length ? `<ul class="list">${projects.map(p => {
      const bs = buildings.filter(b => b.projectId === p.id);
      const n = doors.filter(d => bs.some(b => b.id === d.buildingId)).length;
      return `<li><a href="#/project/${p.id}"><span class="grow"><strong>${h(p.name)}</strong>
        <small class="muted">${bs.length} building${bs.length === 1 ? '' : 's'} · ${n} doors</small></span>›</a></li>`;
    }).join('')}</ul>` : '<p class="muted">No projects yet. Add a project, then a building and its levels.</p>'}
  `, { back: false });

  const where = await whereLookup();
  const q = main.querySelector('#q');
  const sw = main.querySelector('#homeIssues');
  const renderResults = () => {
    const t = normDoorNo(q.value);
    const res = main.querySelector('#results');
    if (sw.checked) {
      const hits = openIssuesSorted(sums.filter(s => s.door.number.includes(t)));
      res.innerHTML = hits.length ? doorListHtml(hits, { showWhere: where }) : '<p class="muted">No doors with open issues.</p>';
      return;
    }
    if (!t) { res.innerHTML = ''; return; }
    const hits = model.sortDoors(sums.filter(s => s.door.number.includes(t)).map(s => s.door)).slice(0, 30);
    res.innerHTML = hits.length
      ? doorListHtml(hits.map(d => sums.find(s => s.door === d)), { showWhere: where })
      : `<p class="muted">No door matches ${h(t)}.</p>`;
  };
  q.addEventListener('input', renderResults);
  sw.addEventListener('change', () => { sessionStorage.setItem('homeIssues', sw.checked ? '1' : ''); renderResults(); });
  if (sessionStorage.getItem('homeIssues')) { sw.checked = true; renderResults(); }
  q.addEventListener('keydown', e => { if (e.key === 'Enter' && q.value.trim()) go('#/find/' + encodeURIComponent(normDoorNo(q.value))); });

  main.querySelector('#addProject').onclick = async () => {
    const r = await formDialog('New project', `<label>Project name<input name="name" required></label>`);
    if (!r) return;
    const p = await db.put('projects', { id: crypto.randomUUID(), name: r.name.trim() });
    go('#/project/' + p.id);
  };
}

// ---------------------------------------------------------------- Project

async function projectView(id) {
  const p = await db.get('projects', id);
  if (!p) return show('Not found', '<p>Project not found. It may have been deleted on another device.</p>');
  const buildings = (await db.byIndex('buildings', 'projectId', id)).sort((a, b) => a.name.localeCompare(b.name));
  const doors = await db.all('doors');

  show(p.name, `
    <div class="row between"><h2>Buildings</h2><button class="btn" id="addB">+ Building</button></div>
    ${buildings.length ? `<ul class="list">${buildings.map(b => `
      <li><a href="#/building/${b.id}"><span class="grow"><strong>${h(b.name)}</strong>
      <small class="muted">${doors.filter(d => d.buildingId === b.id).length} doors · service every ${b.serviceIntervalMonths || 6} months</small></span>›</a></li>`).join('')}</ul>`
      : '<p class="muted">No buildings yet.</p>'}
    <div class="row gap top"><button class="btn" id="edit">Rename project</button><button class="btn danger" id="del">Delete project</button></div>
  `);

  main.querySelector('#addB').onclick = async () => {
    const r = await buildingDialog();
    if (!r) return;
    const b = await db.put('buildings', { id: crypto.randomUUID().slice(0, 8), projectId: id, ...r });
    go('#/building/' + b.id);
  };
  main.querySelector('#edit').onclick = async () => {
    const r = await formDialog('Rename project', `<label>Project name<input name="name" required value="${h(p.name)}"></label>`);
    if (r) { await db.put('projects', { ...p, name: r.name.trim() }); route(); }
  };
  main.querySelector('#del').onclick = async () => {
    if (await confirmDialog(`Delete project "${p.name}" with all its buildings, doors, services and issues?`)) {
      await model.deleteProject(id); go('#/');
    }
  };
}

async function buildingDialog(b = {}) {
  const r = await formDialog(b.id ? 'Edit building' : 'New building', `
    <label>Building name<input name="name" required value="${h(b.name || '')}" placeholder="e.g. Tower 1"></label>
    <label>Service interval (months)<input name="serviceIntervalMonths" type="number" min="1" max="60" required value="${h(b.serviceIntervalMonths || 6)}"></label>
    <p class="muted small">Used to suggest the next service due date after each visit.</p>`);
  return r && { name: r.name.trim(), serviceIntervalMonths: Number(r.serviceIntervalMonths) };
}

// ---------------------------------------------------------------- Building

async function buildingView(id) {
  const b = await db.get('buildings', id);
  if (!b) return show('Not found', '<p>Building not found. Sync to fetch it, or it may have been deleted.</p>');
  const p = await db.get('projects', b.projectId);
  const levels = (await db.byIndex('levels', 'buildingId', id)).sort((x, y) => Number(y.levelNo) - Number(x.levelNo));
  const doors = model.sortDoors(await db.byIndex('doors', 'buildingId', id));
  const sums = await model.doorSummaries(doors);

  show(b.name, `
    <p class="crumbs"><a href="#/project/${p?.id}">${h(p?.name || '')}</a></p>
    <div class="row between"><h2>Levels</h2><button class="btn" id="addL">+ Level</button></div>
    ${levels.length ? `<ul class="list">${levels.map(l => {
      const ls = sums.filter(s => s.door.levelId === l.id);
      const bad = ls.filter(s => s.status === 'overdue').length;
      return `<li><a href="#/level/${l.id}"><span class="grow"><strong>${h(l.name)}</strong>
        <small class="muted">${ls.length} doors${l.planBlobId ? '' : ' · no plan loaded'}</small></span>
        ${bad ? `<span class="chip overdue">${bad} overdue</span>` : ''}›</a></li>`;
    }).join('')}</ul>` : '<p class="muted">No levels yet. Add a level and load its plan.</p>'}
    <div class="row between"><h2>Doors</h2><span class="row gap"><button class="btn" id="importD">⇪ Import list</button><button class="btn" id="addD">+ Door</button></span></div>
    <input id="filter" type="search" placeholder="Filter doors" autocapitalize="characters">
    ${issuesSwitch('bIssues')}
    <div id="doorList">${doorListHtml(sums)}</div>
    <div class="row gap top wrap">
      <a class="btn" href="#/export?building=${id}">📤 Export issues</a>
      <a class="btn" href="#/stickers/building/${id}">🖨 Print stickers</a>
      <button class="btn" id="edit">Edit building</button>
      <button class="btn danger" id="del">Delete building</button>
    </div>
  `);

  const bsw = main.querySelector('#bIssues');
  const renderDoors = () => {
    const t = normDoorNo(main.querySelector('#filter').value);
    const list = sums.filter(s => s.door.number.includes(t));
    main.querySelector('#doorList').innerHTML = bsw.checked
      ? (openIssuesSorted(list).length ? doorListHtml(openIssuesSorted(list)) : '<p class="muted">No doors with open issues.</p>')
      : doorListHtml(list);
  };
  main.querySelector('#filter').addEventListener('input', renderDoors);
  bsw.addEventListener('change', () => { sessionStorage.setItem('bIssues', bsw.checked ? '1' : ''); renderDoors(); });
  if (sessionStorage.getItem('bIssues')) { bsw.checked = true; renderDoors(); }
  main.querySelector('#addL').onclick = () => levelDialog(b);
  main.querySelector('#importD').onclick = () => importDoors(b);
  main.querySelector('#addD').onclick = async () => {
    const r = await formDialog('New door', `
      <label>Door number<input name="number" required placeholder="e.g. T38-D27" autocapitalize="characters"></label>
      <p class="muted small">The level is read from the number (T38-D27 is level 38).</p>`);
    if (!r) return;
    try { const d = await model.createDoor({ buildingId: id, number: r.number }); go('#/door/' + d.id); }
    catch (e) { toast(e.message); }
  };
  main.querySelector('#edit').onclick = async () => {
    const r = await buildingDialog(b);
    if (r) { await db.put('buildings', { ...b, ...r }); route(); }
  };
  main.querySelector('#del').onclick = async () => {
    if (await confirmDialog(`Delete building "${b.name}" with all its levels, doors, services and issues?`)) {
      await model.deleteBuilding(id); go('#/project/' + b.projectId);
    }
  };
}

async function importDoors(building) {
  const r = await formDialog(`Import doors into ${building.name}`, `
    <p class="small">Choose an Excel (.xlsx) or CSV file. Put door numbers in a column headed <strong>Door</strong> (e.g. T38-D27).
      Optional columns: <em>Next service due</em>, <em>Warranty parts expiry</em>, <em>Warranty labour expiry</em>, <em>Notes</em>. Dates as DD/MM/YYYY.</p>
    <label>File<input type="file" name="file" required accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"></label>
    <p class="small"><a href="#" id="tpl">Download a template</a></p>`, { submit: 'Next' });
  if (!r) return;
  let plan;
  try {
    toast('Reading file…');
    plan = await planImport(await readRows(r.file[0]), building.id);
  } catch (e) { return toast(e.message, 6000); }
  const fresh = plan.items.filter(i => !i.existing);
  const existing = plan.items.filter(i => i.existing);
  const list = (arr, n = 12) => arr.slice(0, n).map(h).join(', ') + (arr.length > n ? ` and ${arr.length - n} more` : '');
  if (!plan.items.length) {
    return formDialog('Nothing to import', `<p>No door numbers like T38-D27 were found in the file.</p>
      ${plan.invalid.length ? `<p class="small">Not recognised: ${list(plan.invalid.map(i => `row ${i.row} "${i.value}"`))}</p>` : ''}`, { submit: 'OK' });
  }
  const colNames = { nextServiceDue: 'next service due', warrantyPartsExpiry: 'warranty parts', warrantyLabourExpiry: 'warranty labour', notes: 'notes' };
  const ok = await formDialog('Check the import', `
    <p><strong>${fresh.length}</strong> new door${fresh.length === 1 ? '' : 's'} will be added${fresh.length ? `: ${list(fresh.map(i => i.number))}` : ''}.</p>
    ${existing.length ? `<p>${existing.length} already exist: ${list(existing.map(i => i.number))}.</p>` : ''}
    ${plan.columns.length ? `<p class="small">Also reading: ${plan.columns.map(c => colNames[c]).join(', ')}.</p>` : ''}
    ${existing.length && plan.columns.length ? `<label class="check"><input type="checkbox" name="update"> Update existing doors with the file's dates and notes</label>` : ''}
    ${plan.missingLevels.length ? `<p class="small">No level set up yet for level${plan.missingLevels.length > 1 ? 's' : ''} ${plan.missingLevels.join(', ')}. Those doors are added to the building and join the level once you add it.</p>` : ''}
    ${plan.invalid.length ? `<p class="small error">Skipped ${plan.invalid.length} value${plan.invalid.length > 1 ? 's' : ''} that are not door numbers: ${list(plan.invalid.map(i => `row ${i.row} "${i.value}"`), 6)}</p>` : ''}
    ${plan.duplicates ? `<p class="small">Skipped ${plan.duplicates} repeated row${plan.duplicates > 1 ? 's' : ''}.</p>` : ''}
    <p class="small muted">Doors are listed under the building; place them on each level plan with ✎ Edit doors.</p>`,
  { submit: fresh.length ? `Import ${fresh.length} door${fresh.length === 1 ? '' : 's'}` : 'Import' });
  if (!ok) return;
  const res = await runImport(plan, building.id, { updateExisting: ok.update === 'on' });
  toast(`Imported: ${res.created} added${res.updated ? `, ${res.updated} updated` : ''}`, 4000);
  route();
}

document.addEventListener('click', e => {
  if (e.target.id !== 'tpl') return;
  e.preventDefault();
  download('door-import-template.csv', TEMPLATE_CSV, 'text/csv');
});

async function levelDialog(building, level = null) {
  const r = await formDialog(level ? 'Edit level' : 'New level', `
    <label>Level number<input name="levelNo" type="number" required value="${h(level?.levelNo ?? '')}" id="lvNo"></label>
    <label>Name<input name="name" required value="${h(level?.name || '')}" id="lvName" placeholder="e.g. Level 38"></label>
    <label>Door number prefix<input name="doorPrefix" value="${h(level?.doorPrefix || '')}" id="lvPrefix" placeholder="e.g. T38-D" autocapitalize="characters"></label>
    <label>${level?.planBlobId ? 'Replace plan' : 'Plan'} (PDF or image)<input name="plan" type="file" accept="application/pdf,image/*" id="lvPlan"></label>
    <label id="pageWrap" hidden>PDF page<input name="page" type="number" min="1" value="1" id="lvPage"></label>
    <p class="muted small" id="pageInfo"></p>`);
  if (!r) return;
  await saveLevel(building, level, r);
}

async function saveLevel(building, level, r) {
  const levelNo = Number(r.levelNo);
  const rec = {
    ...(level || { id: crypto.randomUUID(), buildingId: building.id }),
    levelNo,
    name: r.name.trim() || `Level ${levelNo}`,
    doorPrefix: normDoorNo(r.doorPrefix) || defaultDoorPrefix(levelNo),
  };
  const file = r.plan?.[0];
  if (file) {
    toast('Loading plan…');
    Object.assign(rec, await importPlan(file, Number(r.page) || 1));
  }
  const saved = await db.put('levels', rec);
  // Attach existing doors whose number says they are on this level.
  for (const d of await db.byIndex('doors', 'buildingId', building.id)) {
    if (!d.levelId && parseDoorNo(d.number)?.level === levelNo) await db.put('doors', { ...d, levelId: saved.id });
  }
  navigate('#/level/' + saved.id);
}

// Goes to a hash, re-rendering even when it is the current page.
function navigate(hash) {
  if (location.hash === hash) route(); else go(hash);
}

// Fill name/prefix as the level number is typed, and show PDF page count.
document.addEventListener('input', e => {
  if (e.target.id === 'lvNo') {
    const n = e.target.value;
    const name = document.getElementById('lvName'), pre = document.getElementById('lvPrefix');
    if (name && (!name.value || /^Level -?\d*$/.test(name.value))) name.value = n ? `Level ${n}` : '';
    if (pre && (!pre.value || /^T-?\d*-D$/.test(pre.value))) pre.value = n ? defaultDoorPrefix(n) : '';
  }
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'lvPlan') return;
  const file = e.target.files[0];
  const wrap = document.getElementById('pageWrap'), info = document.getElementById('pageInfo');
  if (!file || !isPdf(file)) { wrap.hidden = true; info.textContent = ''; return; }
  info.textContent = 'Reading PDF…';
  try {
    const n = await pdfPageCount(file);
    wrap.hidden = n < 2;
    document.getElementById('lvPage').max = n;
    info.textContent = n > 1 ? `This PDF has ${n} pages. Choose the page for this level.` : '';
  } catch { info.textContent = 'Could not read this PDF.'; }
});

// ---------------------------------------------------------------- Level plan

async function levelView(id) {
  const level = await db.get('levels', id);
  if (!level) return show('Not found', '<p>Level not found.</p>');
  const building = await db.get('buildings', level.buildingId);
  const doors = model.sortDoors(await db.byIndex('doors', 'levelId', id));
  const sums = await model.doorSummaries(doors);
  const planUrl = level.planBlobId ? await db.blobUrl(level.planBlobId) : '';
  const highlight = query().get('door');
  const placed = sums.filter(s => s.door.x != null);
  const unplaced = sums.filter(s => s.door.x == null);
  let zoom = Number(sessionStorage.getItem('zoom_' + id)) || 1;
  let editing = false;
  let moving = null;

  show(`${building?.name || ''} · ${level.name}`, `
    <p class="crumbs"><a href="#/building/${building?.id}">${h(building?.name || '')}</a></p>
    ${level.planBlobId ? `
      <div class="toolbar">
        <button class="btn small" data-zoom="-1" aria-label="Zoom out">−</button>
        <button class="btn small" data-zoom="0">Fit</button>
        <button class="btn small" data-zoom="1" aria-label="Zoom in">+</button>
        <span class="grow"></span>
        <button class="btn small" id="editToggle">✎ Edit doors</button>
      </div>
      <div class="edit-banner" id="banner" hidden></div>
      <div class="plan-scroll" id="scroll">
        ${planUrl ? `<div class="plan" id="plan" style="width:${zoom * 100}%">
          <img src="${planUrl}" alt="${h(level.name)} plan" draggable="false">
          ${placed.map(({ door, status, openIssues }) => `
            <button class="pin ${status}${openIssues ? ' has-issue' : ''}${door.id === highlight ? ' highlight' : ''}"
              data-door="${door.id}" style="left:${door.x * 100}%;top:${door.y * 100}%">${h(door.number.replace(level.doorPrefix, '') || door.number)}</button>`).join('')}
        </div>` : '<p class="muted">The plan image has not downloaded to this device yet. Sync to fetch it.</p>'}
      </div>
      <p class="legend"><span class="dot overdue"></span>Overdue <span class="dot soon"></span>Due in 30 days <span class="dot ok"></span>In date <span class="dot none"></span>No due date <span class="dot ok has-issue"></span>Open issue</p>
    ` : `<div class="card"><p>No plan loaded for this level.</p><button class="btn primary" id="loadPlan">Load plan (PDF or image)</button></div>`}
    ${unplaced.length ? `<h2>Not on the plan</h2>
      <p class="muted small">In edit mode, tap a door below and then tap its spot on the plan.</p>
      <div class="row wrap gap" id="unplaced">${unplaced.map(({ door }) => `<button class="btn small" data-place="${door.id}">${h(door.number)}</button>`).join('')}</div>` : ''}
    <h2>Doors on this level</h2>
    ${doorListHtml(sums)}
    <div class="row gap top wrap">
      <a class="btn" href="#/export?level=${id}">📤 Export issues</a>
      <a class="btn" href="#/stickers/level/${id}">🖨 Print stickers</a>
      <button class="btn" id="editLevel">Edit level / replace plan</button>
      <button class="btn danger" id="delLevel">Delete level</button>
    </div>
  `);

  main.querySelector('#loadPlan')?.addEventListener('click', () => levelDialog(building, level));
  main.querySelector('#editLevel').onclick = () => levelDialog(building, level);
  main.querySelector('#delLevel').onclick = async () => {
    if (await confirmDialog(`Delete ${level.name}? Its doors are kept but taken off the plan.`)) {
      await model.deleteLevel(id); go('#/building/' + level.buildingId);
    }
  };

  const plan = main.querySelector('#plan');
  const banner = main.querySelector('#banner');
  const setBanner = () => {
    if (!banner) return;
    banner.hidden = !editing;
    banner.textContent = moving
      ? `Tap the plan where ${moving.number} is.`
      : 'Edit mode: tap an empty spot to add a door. Tap a door to rename, move or remove it.';
    plan?.classList.toggle('editing', editing);
  };

  for (const btn of main.querySelectorAll('[data-zoom]')) {
    btn.onclick = () => {
      const z = Number(btn.dataset.zoom);
      zoom = z === 0 ? 1 : Math.min(6, Math.max(1, zoom * (z > 0 ? 1.5 : 1 / 1.5)));
      sessionStorage.setItem('zoom_' + id, zoom);
      if (plan) plan.style.width = zoom * 100 + '%';
    };
  }
  main.querySelector('#editToggle')?.addEventListener('click', e => {
    editing = !editing; moving = null;
    e.target.classList.toggle('primary', editing);
    e.target.textContent = editing ? '✓ Done' : '✎ Edit doors';
    setBanner();
  });
  main.querySelector('#unplaced')?.addEventListener('click', async e => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    if (!editing) main.querySelector('#editToggle')?.click();
    moving = await db.get('doors', b.dataset.place);
    setBanner();
    main.querySelector('#scroll')?.scrollIntoView({ behavior: 'smooth' });
  });

  if (highlight) main.querySelector('.pin.highlight')?.scrollIntoView({ block: 'center', inline: 'center' });

  plan?.addEventListener('click', async e => {
    const pin = e.target.closest('.pin');
    if (!editing) { if (pin) go('#/door/' + pin.dataset.door); return; }
    if (pin && !moving) {
      const door = await db.get('doors', pin.dataset.door);
      const r = await formDialog(`Door ${door.number}`, `
        <label>Door number<input name="number" required value="${h(door.number)}" autocapitalize="characters"></label>
        <label>Action<select name="action">
          <option value="save">Save number</option>
          <option value="move">Move it (tap the new spot next)</option>
          <option value="open">Open door page</option>
        </select></label>`, { submit: 'OK', danger: 'Remove from plan' });
      if (!r) return;
      if (r.__danger) { await db.put('doors', { ...door, x: null, y: null }); return route(); }
      if (r.action === 'open') return go('#/door/' + door.id);
      const number = normDoorNo(r.number);
      if (number !== door.number) {
        if ((await model.findDoors(number, door.buildingId)).length) return toast(`Door ${number} already exists.`);
        await db.put('doors', { ...door, number });
      }
      if (r.action === 'move') { moving = await db.get('doors', door.id); setBanner(); return; }
      return route();
    }
    const img = plan.querySelector('img');
    const rect = img.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    if (moving) {
      await db.put('doors', { ...moving, levelId: id, x, y });
      moving = null;
      return route();
    }
    const r = await formDialog('Add door here', `
      <label>Door number<input name="number" required value="${h(level.doorPrefix || '')}" autocapitalize="characters"></label>`, { submit: 'Add door' });
    if (!r) return;
    try {
      const existing = (await model.findDoors(r.number, level.buildingId))[0];
      if (existing) {
        if (!(await confirmDialog(`Door ${existing.number} already exists. Move it to this spot?`, 'Move'))) return;
        await db.put('doors', { ...existing, levelId: id, x, y });
      } else {
        await model.createDoor({ buildingId: level.buildingId, number: r.number, levelId: id, x, y });
      }
      route();
    } catch (err) { toast(err.message); }
  });
  cleanup = () => { editing = false; };
}

// ---------------------------------------------------------------- Door page

async function doorView(id) {
  const door = await db.get('doors', id);
  if (!door) return show('Not found', '<p>Door not found. It may have been deleted on another device.</p>');
  const { building, project, level } = await model.doorContext(door);
  const services = (await db.byIndex('services', 'doorId', id)).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const issues = (await db.byIndex('issues', 'doorId', id)).sort((a, b) => b.createdAt - a.createdAt);
  const open = issues.filter(i => i.status === 'open'), closed = issues.filter(i => i.status !== 'open');
  const status = model.dueStatus(door.nextServiceDue);
  const wp = model.warrantyStatus(door.warrantyPartsExpiry), wl = model.warrantyStatus(door.warrantyLabourExpiry);
  const wChip = s => s === 'expired' ? '<span class="chip overdue">Expired</span>' : s === 'soon' ? '<span class="chip soon">Expires soon</span>' : '';
  const last = services[0];

  const issueItem = async i => `
    <li><a href="#/issue/${i.id}" class="block">
      <span class="row between"><strong>${h(i.description.split('\n')[0] || 'Issue')}</strong>
        <span class="chip ${i.status === 'open' ? 'issue' : 'ok'}">${i.status === 'open' ? 'Open' : 'Closed'}</span></span>
      <small class="muted">Reported ${fmtDate(i.reportedDate)}${i.reportedBy ? ' by ' + h(i.reportedBy) : ''}${i.closedDate ? ' · Closed ' + fmtDate(i.closedDate) : ''}</small>
    </a>${await thumbsHtml(i.photoIds)}</li>`;

  show(door.number, `
    <p class="crumbs">${h(project?.name || '')} › <a href="#/building/${building?.id}">${h(building?.name || '')}</a>${level ? ` › <a href="#/level/${level.id}?door=${door.id}">${h(level.name)}</a>` : ''}</p>
    <div class="door-head">
      <h1>${h(door.number)}</h1>
      <div>${statusChip(status)} ${issueChip(open.length)}</div>
    </div>
    <div class="row gap">
      <a class="btn primary grow" href="#/service/new/${id}">+ Service visit</a>
      <a class="btn grow" href="#/issue/new/${id}">⚠ Report issue</a>
    </div>
    <div class="card">
      <div class="row between"><h2>Details</h2><button class="btn small" id="editDetails">Edit</button></div>
      <dl class="details">
        <dt>Last service</dt><dd>${last ? `${fmtDate(last.date)}${last.technician ? ' · ' + h(last.technician) : ''}` : '—'}</dd>
        <dt>Next service due</dt><dd>${fmtDate(door.nextServiceDue) || '—'} ${door.nextServiceDue ? statusChip(status) : ''}</dd>
        <dt>Warranty – parts</dt><dd>${fmtDate(door.warrantyPartsExpiry) || '—'} ${wChip(wp)}</dd>
        <dt>Warranty – labour</dt><dd>${fmtDate(door.warrantyLabourExpiry) || '—'} ${wChip(wl)}</dd>
        <dt>Notes</dt><dd class="pre">${h(door.notes) || '—'}</dd>
      </dl>
    </div>
    ${open.length ? `<h2>Open issues</h2><ul class="list cards">${(await Promise.all(open.map(issueItem))).join('')}</ul>` : ''}
    <h2>Service history</h2>
    ${services.length ? `<ul class="list cards">${(await Promise.all(services.map(async s => `
      <li><a href="#/service/${s.id}" class="block">
        <span class="row between"><strong>${fmtDate(s.date)}</strong><small class="muted">${h(s.technician || '')}</small></span>
        ${s.notes ? `<span class="pre">${h(s.notes)}</span>` : ''}
        ${s.nextServiceDue ? `<small class="muted">Next due set to ${fmtDate(s.nextServiceDue)}</small>` : ''}
        ${s.closedIssueIds?.length ? `<small class="muted">Closed ${s.closedIssueIds.length} issue(s)</small>` : ''}
      </a>${await thumbsHtml(s.photoIds)}</li>`))).join('')}</ul>` : '<p class="muted">No service visits recorded.</p>'}
    ${closed.length ? `<details><summary>Closed issues (${closed.length})</summary><ul class="list cards">${(await Promise.all(closed.map(issueItem))).join('')}</ul></details>` : ''}
    <div class="row gap top wrap">
      ${level && door.x != null ? `<a class="btn" href="#/level/${level.id}?door=${door.id}">🗺 Show on plan</a>` : ''}
      <a class="btn" href="#/stickers/door/${id}">🖨 Sticker</a>
      <button class="btn danger" id="delDoor">Delete door</button>
    </div>
  `);

  main.querySelector('#editDetails').onclick = async () => {
    const r = await formDialog(`Door ${door.number}`, `
      <label>Door number<input name="number" required value="${h(door.number)}" autocapitalize="characters"></label>
      <label>Next service due<input type="date" name="nextServiceDue" value="${h(door.nextServiceDue)}"></label>
      <label>Warranty – parts expiry<input type="date" name="warrantyPartsExpiry" value="${h(door.warrantyPartsExpiry)}"></label>
      <label>Warranty – labour expiry<input type="date" name="warrantyLabourExpiry" value="${h(door.warrantyLabourExpiry)}"></label>
      <label>Notes<textarea name="notes" rows="4">${h(door.notes)}</textarea></label>`);
    if (!r) return;
    const number = normDoorNo(r.number);
    if (number !== door.number && (await model.findDoors(number, door.buildingId)).length) return toast(`Door ${number} already exists.`);
    let levelId = door.levelId;
    if (number !== door.number && !levelId) levelId = (await model.findLevelForNumber(door.buildingId, number))?.id || null;
    await db.put('doors', { ...door, ...r, number, levelId });
    route();
  };
  main.querySelector('#delDoor').onclick = async () => {
    if (await confirmDialog(`Delete door ${door.number} and its whole service and issue history?`)) {
      await model.deleteDoor(id);
      go(level ? '#/level/' + level.id : '#/building/' + door.buildingId);
    }
  };
}

// ---------------------------------------------------------------- Service visit form

async function serviceForm(serviceId, doorIdForNew) {
  const svc = serviceId ? await db.get('services', serviceId) : null;
  if (serviceId && !svc) return show('Not found', '<p>Service record not found.</p>');
  const door = await db.get('doors', svc ? svc.doorId : doorIdForNew);
  if (!door) return show('Not found', '<p>Door not found.</p>');
  const building = await db.get('buildings', door.buildingId);
  const interval = building?.serviceIntervalMonths || 6;
  const tech = svc?.technician || await technician() || '';
  const date = svc?.date || todayISO();
  const openIssues = (await db.byIndex('issues', 'doorId', door.id)).filter(i => i.status === 'open' || svc?.closedIssueIds?.includes(i.id));

  show(`${svc ? 'Service' : 'New service'} · ${door.number}`, `
    <form id="f" class="card">
      <label>Service date<input type="date" name="date" required value="${h(date)}"></label>
      <label>Technician<input name="technician" value="${h(tech)}"></label>
      <label>Notes<textarea name="notes" rows="5" placeholder="Work done, parts replaced, adjustments…">${h(svc?.notes || '')}</textarea></label>
      <div class="field"><span class="label">Photos</span>${photoField(svc?.photoIds || [])}</div>
      <label>Next service due<input type="date" name="nextServiceDue" value="${h(svc?.nextServiceDue || addMonths(date, interval))}"></label>
      <p class="muted small">Suggested ${interval} months after the service date. Saving updates the door's next due date.</p>
      ${openIssues.length ? `<fieldset><legend>Issues fixed on this visit</legend>${openIssues.map(i => `
        <label class="check"><input type="checkbox" name="close_${i.id}" ${svc?.closedIssueIds?.includes(i.id) ? 'checked' : ''}> ${h(i.description.split('\n')[0])} <small class="muted">(${fmtDate(i.reportedDate)})</small></label>`).join('')}</fieldset>` : ''}
      <div class="row gap">
        <button class="btn primary grow" type="submit">Save service</button>
        ${svc ? '<button class="btn danger" type="button" id="del">Delete</button>' : ''}
      </div>
    </form>
  `);
  bindPhotoFields(main);
  const f = main.querySelector('#f');
  let nextTouched = !!svc;
  f.nextServiceDue.addEventListener('input', () => { nextTouched = true; });
  f.date.addEventListener('change', () => { if (!nextTouched && f.date.value) f.nextServiceDue.value = addMonths(f.date.value, interval); });

  f.onsubmit = async e => {
    e.preventDefault();
    const closedIssueIds = openIssues.filter(i => f['close_' + i.id]?.checked).map(i => i.id);
    const rec = await db.put('services', {
      ...(svc || { id: crypto.randomUUID(), doorId: door.id }),
      date: f.date.value, technician: f.technician.value.trim(), notes: f.notes.value.trim(),
      photoIds: photoFieldValue(main), nextServiceDue: f.nextServiceDue.value, closedIssueIds,
    });
    if (rec.technician) await db.setMeta('technician', rec.technician);
    // Only the latest visit sets the door's next due date.
    const all = await db.byIndex('services', 'doorId', door.id);
    const latest = all.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt)[0];
    if (latest.id === rec.id && rec.nextServiceDue) {
      await db.put('doors', { ...(await db.get('doors', door.id)), nextServiceDue: rec.nextServiceDue });
    }
    for (const i of openIssues) {
      const shouldClose = closedIssueIds.includes(i.id);
      if (shouldClose && i.status === 'open') {
        await db.put('issues', { ...i, status: 'closed', closedDate: rec.date, closedBy: rec.technician, closedByServiceId: rec.id });
      } else if (!shouldClose && i.closedByServiceId === rec.id) {
        await db.put('issues', { ...i, status: 'open', closedDate: '', closedBy: '', closedByServiceId: '' });
      }
    }
    toast('Service saved');
    go('#/door/' + door.id);
  };
  main.querySelector('#del')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Delete this service record?'))) return;
    await db.remove('services', svc.id);
    go('#/door/' + door.id);
  });
}

// ---------------------------------------------------------------- Issue form

async function issueForm(issueId, doorIdForNew) {
  const issue = issueId ? await db.get('issues', issueId) : null;
  if (issueId && !issue) return show('Not found', '<p>Issue not found.</p>');
  const door = await db.get('doors', issue ? issue.doorId : doorIdForNew);
  if (!door) return show('Not found', '<p>Door not found.</p>');
  const tech = issue?.reportedBy ?? (await technician() || '');

  show(`${issue ? 'Issue' : 'Report issue'} · ${door.number}`, `
    <form id="f" class="card">
      <label>What is wrong?<textarea name="description" rows="4" required placeholder="e.g. Door closer leaking, door not latching">${h(issue?.description || '')}</textarea></label>
      <div class="field"><span class="label">Photos</span>${photoField(issue?.photoIds || [])}</div>
      <label>Reported date<input type="date" name="reportedDate" required value="${h(issue?.reportedDate || todayISO())}"></label>
      <label>Reported by<input name="reportedBy" value="${h(tech)}"></label>
      <label>Status<select name="status">
        <option value="open" ${issue?.status !== 'closed' ? 'selected' : ''}>Open</option>
        <option value="closed" ${issue?.status === 'closed' ? 'selected' : ''}>Closed</option>
      </select></label>
      <label>Resolution notes<textarea name="resolution" rows="3">${h(issue?.resolution || '')}</textarea></label>
      ${issue?.closedDate ? `<p class="muted small">Closed ${fmtDate(issue.closedDate)}${issue.closedBy ? ' by ' + h(issue.closedBy) : ''}.</p>` : ''}
      <div class="row gap">
        <button class="btn primary grow" type="submit">Save issue</button>
        ${issue ? '<button class="btn danger" type="button" id="del">Delete</button>' : ''}
      </div>
    </form>
  `);
  bindPhotoFields(main);
  const f = main.querySelector('#f');
  f.onsubmit = async e => {
    e.preventDefault();
    const status = f.status.value;
    const wasOpen = !issue || issue.status === 'open';
    const me = await db.getMeta('technician', '');
    await db.put('issues', {
      ...(issue || { id: crypto.randomUUID(), doorId: door.id }),
      description: f.description.value.trim(), photoIds: photoFieldValue(main),
      reportedDate: f.reportedDate.value, reportedBy: f.reportedBy.value.trim(),
      status, resolution: f.resolution.value.trim(),
      ...(status === 'closed' && wasOpen ? { closedDate: todayISO(), closedBy: me } : {}),
      ...(status === 'open' ? { closedDate: '', closedBy: '', closedByServiceId: '' } : {}),
    });
    toast('Issue saved');
    go('#/door/' + door.id);
  };
  main.querySelector('#del')?.addEventListener('click', async () => {
    if (!(await confirmDialog('Delete this issue?'))) return;
    await db.remove('issues', issue.id);
    go('#/door/' + door.id);
  });
}

// ---------------------------------------------------------------- Sticker links and search

async function stickerResolve(buildingId, number) {
  const n = normDoorNo(number);
  const building = await db.get('buildings', buildingId);
  if (!building) {
    return show(n, `<div class="card"><p>Door <strong>${h(n)}</strong> belongs to a building that is not on this device yet.</p>
      <p>Sync with Dropbox to fetch it, then scan again.</p><a class="btn primary" href="#/settings">Go to sync</a></div>`);
  }
  const door = (await model.findDoors(n, buildingId))[0];
  if (door) { location.replace('#/door/' + door.id); return; }
  offerCreate(n, [building]);
}

async function findDoor(number) {
  const n = normDoorNo(number);
  if (!n) return go('#/');
  const doors = await model.findDoors(n);
  if (doors.length === 1) { location.replace('#/door/' + doors[0].id); return; }
  if (doors.length > 1) {
    const where = await whereLookup();
    return show(n, `<p>Door ${h(n)} exists in more than one building. Choose one:</p>${doorListHtml(await model.doorSummaries(doors), { showWhere: where })}`);
  }
  offerCreate(n, await db.all('buildings'));
}

async function offerCreate(n, buildings) {
  const projects = new Map((await db.all('projects')).map(p => [p.id, p]));
  show(n, `<div class="card"><p>Door <strong>${h(n)}</strong> is not set up yet.</p>
    ${buildings.length ? `<p>Create it in:</p><div class="row wrap gap">${buildings.map(b =>
      `<button class="btn primary" data-b="${b.id}">${h(projects.get(b.projectId)?.name || '')} › ${h(b.name)}</button>`).join('')}</div>`
      : '<p>Add a project and building first.</p><a class="btn" href="#/">Home</a>'}</div>`);
  main.querySelector('.card').addEventListener('click', async e => {
    const btn = e.target.closest('[data-b]');
    if (!btn) return;
    try { const d = await model.createDoor({ buildingId: btn.dataset.b, number: n }); location.replace('#/door/' + d.id); }
    catch (err) { toast(err.message); }
  });
}

// ---------------------------------------------------------------- Scanner

async function scanView() {
  show('Scan sticker', `
    <div class="scanner"><video id="video" muted playsinline></video><div class="frame"></div></div>
    <p id="scanMsg" class="muted center">Point the camera at the door's QR sticker.</p>
    <form id="manual" class="row gap">
      <input name="n" placeholder="Or type the door number" autocapitalize="characters" class="grow">
      <button class="btn">Open</button>
    </form>
    <p class="muted small">Tip: the phone's own camera app also opens the door page straight from a sticker.</p>
  `);
  main.querySelector('#manual').onsubmit = e => {
    e.preventDefault();
    const n = normDoorNo(e.target.n.value);
    if (n) go('#/find/' + encodeURIComponent(n));
  };
  try {
    const stop = await startScanner(main.querySelector('#video'), text => {
      navigator.vibrate?.(80);
      location.hash = routeFromScan(text);
    });
    cleanup = stop;
  } catch (e) {
    main.querySelector('#scanMsg').textContent = location.protocol === 'https:' || location.hostname === 'localhost'
      ? 'Camera not available. Allow camera access for this site, or type the door number below.'
      : 'The camera needs the app to be opened over https.';
  }
}

// ---------------------------------------------------------------- Due list and exports

async function dueView() {
  const projects = (await db.all('projects')).sort((a, b) => a.name.localeCompare(b.name));
  const buildings = await db.all('buildings');
  const projectId = query().get('project') || '';
  const inProject = d => !projectId || buildings.find(b => b.id === d.buildingId)?.projectId === projectId;
  const doors = model.sortDoors((await db.all('doors')).filter(inProject));
  const sums = await model.doorSummaries(doors);
  const where = await whereLookup();
  const today = todayISO();
  const thisMonth = today.slice(0, 7);
  const nextMonth = addMonths(thisMonth + '-01', 1).slice(0, 7);
  const byDue = (a, b) => a.door.nextServiceDue.localeCompare(b.door.nextServiceDue);

  const overdue = sums.filter(s => s.status === 'overdue').sort(byDue);
  const dueThis = sums.filter(s => s.door.nextServiceDue?.startsWith(thisMonth) && s.status !== 'overdue').sort(byDue);
  const dueNext = sums.filter(s => s.door.nextServiceDue?.startsWith(nextMonth)).sort(byDue);
  const noDate = sums.filter(s => s.status === 'none');
  const withIssues = sums.filter(s => s.openIssues);
  const warranty = sums.filter(s => ['soon'].includes(model.warrantyStatus(s.door.warrantyPartsExpiry, today))
    || ['soon'].includes(model.warrantyStatus(s.door.warrantyLabourExpiry, today)));
  const monthName = iso => new Intl.DateTimeFormat('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + '-01T00:00:00Z'));

  const section = (title, list, open = true) => `
    <details ${open && list.length ? 'open' : ''}><summary><strong>${title}</strong> <span class="chip">${list.length}</span></summary>
    ${doorListHtml(list, { showWhere: where })}</details>`;

  show('Due & reports', `
    <label>Project<select id="proj"><option value="">All projects</option>
      ${projects.map(p => `<option value="${p.id}" ${p.id === projectId ? 'selected' : ''}>${h(p.name)}</option>`).join('')}</select></label>
    <p class="muted small">Today is ${fmtDate(today)} (Sydney).</p>
    ${section('Overdue', overdue)}
    ${section(`Due in ${monthName(thisMonth)}`, dueThis)}
    ${section(`Due in ${monthName(nextMonth)}`, dueNext, false)}
    ${section('Doors with open issues', withIssues)}
    ${section(`Warranty expiring in the next ${model.WARRANTY_SOON_DAYS} days`, warranty, false)}
    ${section('No next service date set', noDate, false)}
    <h2>Issues report</h2>
    <a class="btn primary" href="#/export${projectId ? '?project=' + projectId : ''}">📤 Export issues (PDF or Excel)</a>
    <h2>Export to Excel (CSV)</h2>
    <div class="row wrap gap">
      <button class="btn" data-exp="doors">Doors</button>
      <button class="btn" data-exp="services">Service log</button>
      <button class="btn" data-exp="issues">Issues</button>
    </div>
  `);
  main.querySelector('#proj').onchange = e => go('#/due' + (e.target.value ? '?project=' + e.target.value : ''));
  main.querySelector('[data-exp=doors]').onclick = async () => {
    const rows = [['Project › Building › Level', 'Door', 'Last service', 'Last technician', 'Next service due', 'Status',
      'Open issues', 'Warranty parts expiry', 'Warranty labour expiry', 'Notes']];
    for (const s of sums) rows.push([where(s.door), s.door.number, fmtDate(s.last?.date), s.last?.technician || '',
      fmtDate(s.door.nextServiceDue), model.STATUS_LABEL[s.status], s.openIssues,
      fmtDate(s.door.warrantyPartsExpiry), fmtDate(s.door.warrantyLabourExpiry), s.door.notes]);
    download(`doors-${today}.csv`, csv(rows), 'text/csv');
  };
  main.querySelector('[data-exp=services]').onclick = async () => {
    const D = new Map(doors.map(d => [d.id, d]));
    const list = (await db.all('services')).filter(s => D.has(s.doorId)).sort((a, b) => a.date.localeCompare(b.date));
    const rows = [['Project › Building › Level', 'Door', 'Service date', 'Technician', 'Notes', 'Next service due', 'Photos']];
    for (const s of list) rows.push([where(D.get(s.doorId)), D.get(s.doorId).number, fmtDate(s.date), s.technician, s.notes, fmtDate(s.nextServiceDue), (s.photoIds || []).length]);
    download(`service-log-${today}.csv`, csv(rows), 'text/csv');
  };
  main.querySelector('[data-exp=issues]').onclick = async () => {
    const D = new Map(doors.map(d => [d.id, d]));
    const list = (await db.all('issues')).filter(i => D.has(i.doorId)).sort((a, b) => a.reportedDate.localeCompare(b.reportedDate));
    const rows = [['Project › Building › Level', 'Door', 'Reported', 'Reported by', 'Description', 'Status', 'Closed', 'Closed by', 'Resolution']];
    for (const i of list) rows.push([where(D.get(i.doorId)), D.get(i.doorId).number, fmtDate(i.reportedDate), i.reportedBy, i.description,
      i.status === 'open' ? 'Open' : 'Closed', fmtDate(i.closedDate), i.closedBy || '', i.resolution || '']);
    download(`issues-${today}.csv`, csv(rows), 'text/csv');
  };
}

// ---------------------------------------------------------------- Issues export

async function exportView() {
  const q = query();
  const [projects, buildings, levels] = await Promise.all(['projects', 'buildings', 'levels'].map(s => db.all(s)));
  let levelId = q.get('level') || '';
  let buildingId = q.get('building') || levels.find(l => l.id === levelId)?.buildingId || '';
  let projectId = q.get('project') || buildings.find(b => b.id === buildingId)?.projectId || '';
  const byName = (a, b) => a.name.localeCompare(b.name);
  projects.sort(byName); buildings.sort(byName); levels.sort((a, b) => Number(a.levelNo) - Number(b.levelNo));

  show('Export issues', `
    <form id="ex" class="card">
      <label>Project<select name="project"></select></label>
      <label>Building<select name="building"></select></label>
      <label>Level<select name="level"></select></label>
      <fieldset><legend>Issues</legend>
        <label class="check"><input type="radio" name="mode" value="open" checked> Current (open) issues only</label>
        <label class="check"><input type="radio" name="mode" value="all"> All issues, current and closed</label>
      </fieldset>
      <fieldset><legend>File</legend>
        <label class="check"><input type="radio" name="format" value="pdf" checked> PDF report (best for sending)</label>
        <label class="check"><input type="radio" name="format" value="xlsx"> Excel (.xlsx)</label>
      </fieldset>
      <button class="btn primary" type="submit">Create report</button>
    </form>
    <div id="out"></div>
  `);
  const f = main.querySelector('#ex');
  const fill = () => {
    f.project.innerHTML = `<option value="">All projects</option>` + projects.map(p => `<option value="${p.id}" ${p.id === projectId ? 'selected' : ''}>${h(p.name)}</option>`).join('');
    const bs = buildings.filter(b => !projectId || b.projectId === projectId);
    f.building.innerHTML = `<option value="">All buildings</option>` + bs.map(b => `<option value="${b.id}" ${b.id === buildingId ? 'selected' : ''}>${h(b.name)}</option>`).join('');
    const ls = levels.filter(l => buildingId && l.buildingId === buildingId);
    f.level.innerHTML = `<option value="">All levels</option>` + ls.map(l => `<option value="${l.id}" ${l.id === levelId ? 'selected' : ''}>${h(l.name)}</option>`).join('');
    f.level.disabled = !buildingId;
    main.querySelector('#out').innerHTML = '';
  };
  f.project.onchange = () => { projectId = f.project.value; buildingId = ''; levelId = ''; fill(); };
  f.building.onchange = () => { buildingId = f.building.value; levelId = ''; fill(); };
  f.level.onchange = () => { levelId = f.level.value; main.querySelector('#out').innerHTML = ''; };
  for (const r of f.querySelectorAll('input[type=radio]')) r.onchange = () => { main.querySelector('#out').innerHTML = ''; };
  fill();

  f.onsubmit = async e => {
    e.preventDefault();
    const out = main.querySelector('#out');
    out.innerHTML = '<p class="muted">Creating report…</p>';
    try {
      const report = await collectReport({ projectId, buildingId, levelId, mode: f.mode.value });
      const file = f.format.value === 'pdf' ? await makePdf(report) : await makeXlsx(report);
      const share = canShareFile(file);
      out.innerHTML = `<div class="card">
        <p><strong>${h(file.name)}</strong><br><span class="muted small">${report.doorCount} door${report.doorCount === 1 ? '' : 's'} · ${report.openCount} open${report.mode === 'all' ? ` · ${report.closedCount} closed` : ''} issue${report.openCount + report.closedCount === 1 ? '' : 's'} · ${(file.size / 1024).toFixed(0)} KB</span></p>
        <div class="row gap wrap">
          ${share ? '<button class="btn primary" id="share">📤 Share (email, WhatsApp, Messages…)</button>' : ''}
          <button class="btn ${share ? '' : 'primary'}" id="save">💾 Save to device</button>
        </div></div>`;
      out.querySelector('#save').onclick = () => saveFile(file);
      out.querySelector('#share')?.addEventListener('click', async () => {
        try { await shareFile(file, report.title); } catch (err) { toast('Could not open the Share menu. Use Save to device instead.', 4000); }
      });
    } catch (err) {
      console.error(err);
      out.innerHTML = `<p class="error">${h(err.message)}</p>`;
    }
  };
}

// ---------------------------------------------------------------- Stickers

async function stickersView(kind, id) {
  let doors = [], title = '';
  if (kind === 'door') { const d = await db.get('doors', id); doors = d ? [d] : []; title = d?.number || ''; }
  if (kind === 'level') { const l = await db.get('levels', id); doors = await db.byIndex('doors', 'levelId', id); title = l?.name || ''; }
  if (kind === 'building') { const b = await db.get('buildings', id); doors = await db.byIndex('doors', 'buildingId', id); title = b?.name || ''; }
  model.sortDoors(doors);
  const B = new Map((await db.all('buildings')).map(b => [b.id, b]));
  const size = Number(sessionStorage.getItem('stickerSize')) || 50;

  const labels = await Promise.all(doors.map(async d => `
    <div class="sticker" style="--size:${size}mm">
      ${qrSvg(await doorUrl(d.buildingId, d.number))}
      <strong>${h(d.number)}</strong><small>${h(B.get(d.buildingId)?.name || '')}</small>
    </div>`));

  show(`Stickers · ${title}`, `
    <div class="no-print card">
      <p>${doors.length} sticker${doors.length === 1 ? '' : 's'}. QR codes open <code>${h(await appBaseUrl())}</code>.</p>
      <div class="row gap wrap">
        <label class="inline">Sticker width <select id="size">
          ${[40, 50, 60, 70].map(s => `<option value="${s}" ${s === size ? 'selected' : ''}>${s} mm</option>`).join('')}</select></label>
        <button class="btn primary" id="print">🖨 Print</button>
      </div>
      <p class="muted small">Print on A4 at 100% scale ("Actual size"). Use durable label stock for doors.</p>
    </div>
    <div class="sheet">${labels.join('') || '<p>No doors.</p>'}</div>
  `);
  main.querySelector('#size').onchange = e => { sessionStorage.setItem('stickerSize', e.target.value); route(); };
  main.querySelector('#print').onclick = () => window.print();
}

// ---------------------------------------------------------------- Settings and sync

async function settingsView() {
  const connected = await sync.isConnected();
  const lastSync = await db.getMeta('lastSync');
  const est = await navigator.storage?.estimate?.().catch(() => null);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);

  show('Settings', `
    <form id="me" class="card">
      <h2>You</h2>
      <label>Technician name<input name="technician" value="${h(await db.getMeta('technician', ''))}"></label>
      <button class="btn">Save name</button>
    </form>
    <div class="card">
      <h2>Sync with Dropbox</h2>
      <p class="muted small">Each phone and laptop syncs through one Dropbox folder (Apps › your app name). Everything also works offline; sync runs when you are back online.</p>
      ${connected ? `
        <p>Connected. Last sync: <strong>${lastSync ? fmtDateTime(lastSync) : 'never'}</strong></p>
        <p id="syncMsg" class="muted small"></p>
        <div class="row gap"><button class="btn primary" id="syncNow">⟳ Sync now</button><button class="btn" id="disc">Disconnect</button></div>
      ` : `
        <form id="dbx">
          ${sync.builtInAppKey ? '' : `<label>Dropbox app key<input name="key" value="${h(await db.getMeta('dropboxAppKey', ''))}" placeholder="From dropbox.com/developers"></label>`}
          <button class="btn primary">Connect Dropbox</button>
        </form>`}
    </div>
    <div class="card">
      <h2>Backup</h2>
      <p class="muted small">A backup file holds every record and photo. Use it to move data without Dropbox, or to keep a copy.</p>
      <div class="row gap wrap">
        <button class="btn" id="exp">Download backup</button>
        <label class="btn">Restore / merge backup<input type="file" id="imp" accept="application/json,.json" hidden></label>
      </div>
    </div>
    <form id="adv" class="card">
      <h2>Stickers</h2>
      <label>Sticker link address<input name="base" value="${h(await db.getMeta('stickerBaseUrl', ''))}" placeholder="${h(location.origin + location.pathname)}"></label>
      <p class="muted small">Leave blank to use this app's address. Only change it if the app moves to a new web address.</p>
      <button class="btn">Save</button>
    </form>
    <div class="card">
      <h2>This device</h2>
      <p class="small">Storage used: ${est ? (est.usage / 1048576).toFixed(1) + ' MB' : 'unknown'}${persisted ? ' · protected from clean-up' : ''}</p>
      <p class="small muted">App version ${APP_VERSION}. Dates in DD/MM/YYYY, Sydney time.</p>
    </div>
  `);

  main.querySelector('#me').onsubmit = async e => { e.preventDefault(); await db.setMeta('technician', e.target.technician.value.trim()); toast('Saved'); };
  main.querySelector('#adv').onsubmit = async e => { e.preventDefault(); await db.setMeta('stickerBaseUrl', e.target.base.value.trim()); toast('Saved'); };
  main.querySelector('#dbx')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (e.target.key?.value.trim()) await db.setMeta('dropboxAppKey', e.target.key.value.trim());
    try { await sync.connect(); } catch (err) { toast(err.message, 4000); }
  });
  main.querySelector('#syncNow')?.addEventListener('click', () => runSync(true));
  main.querySelector('#disc')?.addEventListener('click', async () => { await sync.disconnect(); route(); });
  main.querySelector('#exp').onclick = () => sync.exportBackup().catch(e => toast(e.message));
  main.querySelector('#imp').onchange = async e => {
    try { const n = await sync.importBackup(e.target.files[0]); toast(`Backup merged: ${n} records updated`); }
    catch (err) { toast(err.message, 4000); }
  };
}

const syncBtn = document.getElementById('syncBtn');
async function runSync(manual = false) {
  if (!(await sync.isConnected())) { if (manual) go('#/settings'); return; }
  if (!navigator.onLine) { if (manual) toast('Offline. Sync will run when you are back online.'); return; }
  syncBtn.classList.add('spin');
  const msg = document.getElementById('syncMsg');
  try {
    const r = await sync.sync(t => { if (msg) msg.textContent = t; });
    if (manual || r.pulled || r.downloadedFiles) toast(`Synced${r.pulled ? `: ${r.pulled} updates received` : ''}`);
    if (r.pulled || r.downloadedFiles) route();
    else if (location.hash === '#/settings') route();
  } catch (e) {
    console.error(e);
    if (manual) toast(e.message, 5000);
    syncBtn.classList.add('error');
  } finally {
    syncBtn.classList.remove('spin');
  }
}

let syncTimer;
db.onChange(() => { clearTimeout(syncTimer); syncTimer = setTimeout(() => runSync(), 15000); });
window.addEventListener('online', () => runSync());
syncBtn.onclick = () => { syncBtn.classList.remove('error'); runSync(true); };

// ---------------------------------------------------------------- Start

document.getElementById('back').onclick = () => (history.length > 1 ? history.back() : go('#/'));
window.addEventListener('hashchange', route);

(async () => {
  navigator.storage?.persist?.().catch(() => {});
  try {
    if (await sync.handleRedirect()) toast('Dropbox connected');
  } catch (e) { toast(e.message, 5000); }
  await route();
  runSync();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker not registered', e));
  }
})();
