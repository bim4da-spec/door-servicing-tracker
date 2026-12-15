// Issues report: PDF or Excel, for a project, building or level. Shared through the
// phone's Share menu (email, WhatsApp, Messages…) or saved to the device.
/* global writeXlsxFile */
import * as db from './db.js';
import { doorSortKey, fmtDate, todayISO, fmtDateTime, download, parseDoorNo } from './util.js';

const loaded = new Map();
function loadScript(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = res;
      s.onerror = () => { loaded.delete(src); rej(new Error('Could not load the export tools. Open the app once while online.')); };
      document.head.appendChild(s);
    }));
  }
  return loaded.get(src);
}

// mode: 'open' = current (open) issues only, 'all' = current and closed.
export async function collectReport({ projectId = '', buildingId = '', levelId = '', mode = 'open' }) {
  const [projects, buildings, levels, doors, issues] = await Promise.all(
    ['projects', 'buildings', 'levels', 'doors', 'issues'].map(s => db.all(s)));
  const P = new Map(projects.map(p => [p.id, p]));
  const B = new Map(buildings.map(b => [b.id, b]));
  const L = new Map(levels.map(l => [l.id, l]));
  const inScope = d => {
    if (levelId) return d.levelId === levelId;
    if (buildingId) return d.buildingId === buildingId;
    if (projectId) return B.get(d.buildingId)?.projectId === projectId;
    return true;
  };
  const D = new Map(doors.filter(inScope).map(d => [d.id, d]));
  const list = issues.filter(i => D.has(i.doorId) && (mode === 'all' || i.status === 'open'));

  const rows = list.map(i => {
    const door = D.get(i.doorId), b = B.get(door.buildingId), l = L.get(door.levelId);
    return { door, building: b, project: b && P.get(b.projectId), level: l, issue: i };
  }).sort((a, b) =>
    (a.building?.name || '').localeCompare(b.building?.name || '')
    || doorSortKey(a.door.number).localeCompare(doorSortKey(b.door.number))
    || (a.issue.status === b.issue.status ? 0 : a.issue.status === 'open' ? -1 : 1)
    || (a.issue.reportedDate || '').localeCompare(b.issue.reportedDate || ''));

  const scope = levelId ? [P.get(B.get(L.get(levelId)?.buildingId)?.projectId)?.name, B.get(L.get(levelId)?.buildingId)?.name, L.get(levelId)?.name]
    : buildingId ? [P.get(B.get(buildingId)?.projectId)?.name, B.get(buildingId)?.name]
    : projectId ? [P.get(projectId)?.name] : ['All projects'];
  return {
    mode,
    title: mode === 'open' ? 'Door issues – current' : 'Door issues – current and closed',
    scope: scope.filter(Boolean).join(' › '),
    multiBuilding: new Set(rows.map(r => r.building?.id)).size > 1,
    rows,
    doorCount: new Set(rows.map(r => r.door.id)).size,
    openCount: rows.filter(r => r.issue.status === 'open').length,
    closedCount: rows.filter(r => r.issue.status !== 'open').length,
    created: Date.now(),
  };
}

function fileBase(report) {
  const slug = report.scope.replace(/›/g, '-').replace(/[^\w-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return `door-issues-${report.mode === 'open' ? 'current' : 'all'}-${slug}-${todayISO()}`;
}

function columns(report) {
  const cols = [
    ['door', 'Door'], ['level', 'Level'], ['description', 'Issue'], ['reported', 'Reported'], ['by', 'Reported by'],
    ['status', 'Status'],
  ];
  if (report.mode === 'all') cols.push(['closed', 'Closed'], ['resolution', 'Resolution']);
  cols.push(['photos', 'Photos']);
  if (report.multiBuilding) cols.unshift(['building', 'Building']);
  return cols;
}

function rowValues(r) {
  return {
    building: r.building?.name || '',
    door: r.door.number,
    level: r.level?.name || (parseDoorNo(r.door.number) ? `Level ${parseDoorNo(r.door.number).level}` : ''),
    description: r.issue.description || '',
    reported: r.issue.reportedDate || '',
    by: r.issue.reportedBy || '',
    status: r.issue.status === 'open' ? 'Open' : 'Closed',
    closed: r.issue.closedDate || '',
    resolution: r.issue.resolution || '',
    photos: (r.issue.photoIds || []).length,
  };
}

export async function makePdf(report) {
  await loadScript('vendor/jspdf.umd.min.js');
  await loadScript('vendor/jspdf.plugin.autotable.min.js');
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const cols = columns(report);
  doc.setFontSize(16);
  doc.text(report.title, 14, 15);
  doc.setFontSize(10);
  doc.text(report.scope, 14, 22);
  doc.setTextColor(100);
  doc.text(`Created ${fmtDateTime(report.created)} (Sydney) · ${report.doorCount} door${report.doorCount === 1 ? '' : 's'} · `
    + `${report.openCount} open${report.mode === 'all' ? ` · ${report.closedCount} closed` : ''} issue${report.openCount + report.closedCount === 1 ? '' : 's'}`, 14, 28);
  doc.setTextColor(0);

  let lastDoor = null;
  const body = report.rows.map(r => {
    const v = rowValues(r);
    const first = r.door.id !== lastDoor;
    lastDoor = r.door.id;
    return cols.map(([k]) => {
      if (!first && ['building', 'door', 'level'].includes(k)) return '';
      if (k === 'reported' || k === 'closed') return fmtDate(v[k]);
      if (k === 'photos') return v.photos || '';
      return v[k];
    });
  });
  const widths = { building: 24, door: 22, level: 20, description: 'auto', reported: 21, by: 24, status: 15, closed: 21, resolution: 50, photos: 14 };
  doc.autoTable({
    startY: 33,
    head: [cols.map(c => c[1])],
    body: body.length ? body : [[{ content: 'No issues found.', colSpan: cols.length }]],
    styles: { fontSize: 9, cellPadding: 1.8, valign: 'top', overflow: 'linebreak' },
    headStyles: { fillColor: [31, 58, 95] },
    columnStyles: Object.fromEntries(cols.map(([k], i) => [i, { cellWidth: widths[k], ...(k === 'door' ? { fontStyle: 'bold' } : {}) }])),
    didParseCell: d => {
      if (d.section === 'body' && cols[d.column.index]?.[0] === 'status') {
        d.cell.styles.textColor = d.cell.raw === 'Open' ? [198, 40, 40] : [46, 125, 50];
      }
    },
    didDrawPage: () => {
      doc.setFontSize(8);
      doc.setTextColor(120);
      doc.text(`Page ${doc.internal.getNumberOfPages()}`, 283, 205, { align: 'right' });
      doc.setTextColor(0);
    },
    margin: { left: 14, right: 14 },
  });
  return new File([doc.output('blob')], fileBase(report) + '.pdf', { type: 'application/pdf' });
}

export async function makeXlsx(report) {
  await loadScript('vendor/write-excel-file.min.js');
  const cols = columns(report);
  const isoToDate = s => (s ? new Date(s + 'T00:00:00Z') : null);
  const header = cols.map(([, label]) => ({ value: label, fontWeight: 'bold', backgroundColor: '#DDE4F0' }));
  const data = [header, ...report.rows.map(r => {
    const v = rowValues(r);
    return cols.map(([k]) => {
      if (k === 'reported' || k === 'closed') {
        const d = isoToDate(v[k]);
        return d ? { type: Date, value: d, format: 'dd/mm/yyyy' } : null;
      }
      if (k === 'photos') return { type: Number, value: v.photos };
      return v[k] ? { type: String, value: String(v[k]), wrap: k === 'description' || k === 'resolution' } : null;
    });
  })];
  const widths = { building: 18, door: 12, level: 12, description: 50, reported: 12, by: 16, status: 9, closed: 12, resolution: 40, photos: 8 };
  const out = writeXlsxFile(data, { columns: cols.map(([k]) => ({ width: widths[k] })), stickyRowsCount: 1, sheet: 'Issues', worker: false });
  const blob = typeof out.toBlob === 'function' ? await out.toBlob() : await out;
  return new File([blob], fileBase(report) + '.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function canShareFile(file) {
  try { return !!navigator.canShare?.({ files: [file] }); } catch { return false; }
}

export async function shareFile(file, title) {
  try {
    await navigator.share({ files: [file], title });
    return true;
  } catch (e) {
    if (e.name === 'AbortError') return false; // user closed the Share menu
    throw e;
  }
}

export function saveFile(file) { download(file.name, file); }
