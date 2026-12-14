// Import a list of doors from Excel (.xlsx) or CSV into a building.
// Finds the door number column by its header ("Door", "Door No", …) or, with no header,
// by the column whose values look like T38-D27. Optional columns, matched by header:
// next service due, warranty parts, warranty labour, notes.
/* global readXlsxFile */
import * as db from './db.js';
import { normDoorNo, parseDoorNo } from './util.js';
import { findLevelForNumber } from './model.js';

let loading;
function loadXlsxReader() {
  if (window.readXlsxFile) return Promise.resolve();
  loading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/read-excel-file.min.js';
    s.onload = res;
    s.onerror = () => rej(new Error('Could not load the Excel reader. Open the app once while online.'));
    document.head.appendChild(s);
  });
  return loading;
}

export function isExcel(file) { return /\.xlsx$/i.test(file.name); }

export async function readRows(file) {
  if (/\.xls$/i.test(file.name)) throw new Error('Old .xls files are not supported. In Excel, use File › Save As › Excel Workbook (.xlsx) or CSV.');
  if (isExcel(file)) {
    await loadXlsxReader();
    const out = await readXlsxFile(file);
    // read-excel-file returns either rows, or [{ sheet, data }] for every sheet.
    if (out.length && out[0] && !Array.isArray(out[0]) && 'data' in out[0]) {
      return (out.find(s => s.data.some(r => r.some(c => c !== null && c !== ''))) || out[0]).data;
    }
    return out;
  }
  return parseCsv(await file.text());
}

export function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const pad = n => String(n).padStart(2, '0');

// Excel dates, DD/MM/YYYY, D/M/YY, YYYY-MM-DD → YYYY-MM-DD. Unknown → ''.
export function toISODate(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !isNaN(v)) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial day number
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
    return toISODate(d);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const d = Number(m[1]), mo = Number(m[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad(mo)}-${pad(d)}`;
  }
  return '';
}

const HEADERS = {
  number: /^(door\s*(no\.?|number|num|#|id|ref)?|door)$/i,
  nextServiceDue: /(next|due)/i,
  warrantyPartsExpiry: /parts/i,
  warrantyLabourExpiry: /labou?r/i,
  notes: /(note|comment|remark|description)/i,
};

const cellText = v => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v)).trim();

// Works out which column holds what. Returns { headerRow, cols: { number, nextServiceDue, … } }.
export function detectColumns(rows) {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const cells = rows[r].map(cellText);
    const number = cells.findIndex(c => HEADERS.number.test(c) || /^door/i.test(c) && !/(type|hardware|leaf|size|width|height)/i.test(c));
    if (number >= 0) {
      const cols = { number };
      cells.forEach((c, i) => {
        if (i === number || !c) return;
        for (const key of ['warrantyPartsExpiry', 'warrantyLabourExpiry', 'nextServiceDue', 'notes']) {
          if (cols[key] == null && HEADERS[key].test(c)) { cols[key] = i; break; }
        }
      });
      return { headerRow: r, cols };
    }
  }
  // No header: pick the column with the most door-number-looking values.
  const counts = [];
  for (const row of rows) row.forEach((c, i) => { if (parseDoorNo(cellText(c))) counts[i] = (counts[i] || 0) + 1; });
  let best = -1;
  counts.forEach((n, i) => { if (n && (best < 0 || n > counts[best])) best = i; });
  return { headerRow: -1, cols: best >= 0 ? { number: best } : {} };
}

// Builds the import plan for a building without changing anything.
export async function planImport(rows, buildingId) {
  const { headerRow, cols } = detectColumns(rows);
  if (cols.number == null) throw new Error('No door number column found. Put the door numbers in a column headed "Door", e.g. T38-D27.');
  const existing = new Map((await db.byIndex('doors', 'buildingId', buildingId)).map(d => [d.number, d]));
  const levels = await db.byIndex('levels', 'buildingId', buildingId);
  const items = [], invalid = [], seen = new Set();
  let duplicates = 0;
  for (let r = headerRow + 1; r < rows.length; r++) {
    const row = rows[r];
    const raw = cellText(row[cols.number]);
    if (!raw) continue;
    const number = normDoorNo(raw);
    const parsed = parseDoorNo(number);
    if (!parsed) {
      if (headerRow < 0) continue; // without a header, ignore cells that aren't door numbers
      invalid.push({ row: r + 1, value: raw });
      continue;
    }
    if (seen.has(number)) { duplicates++; continue; }
    seen.add(number);
    const fields = {};
    for (const key of ['nextServiceDue', 'warrantyPartsExpiry', 'warrantyLabourExpiry']) {
      if (cols[key] != null) { const d = toISODate(row[cols[key]]); if (d) fields[key] = d; }
    }
    if (cols.notes != null && cellText(row[cols.notes])) fields.notes = cellText(row[cols.notes]);
    items.push({ number, level: parsed.level, fields, existing: existing.get(number) || null });
  }
  const levelNos = new Set(levels.map(l => Number(l.levelNo)));
  const missingLevels = [...new Set(items.filter(i => !levelNos.has(i.level)).map(i => i.level))].sort((a, b) => a - b);
  const found = Object.keys(cols).filter(k => k !== 'number');
  return { items, invalid, duplicates, missingLevels, columns: found, headerRow };
}

// Applies the plan. New doors are created; existing doors get the file's values only if updateExisting.
export async function runImport(plan, buildingId, { updateExisting }) {
  let created = 0, updated = 0;
  for (const item of plan.items) {
    if (item.existing) {
      if (!updateExisting || !Object.keys(item.fields).length) continue;
      await db.put('doors', { ...item.existing, ...item.fields });
      updated++;
    } else {
      const levelId = (await findLevelForNumber(buildingId, item.number))?.id || null;
      await db.put('doors', {
        id: crypto.randomUUID(), buildingId, levelId, number: item.number, x: null, y: null,
        notes: '', nextServiceDue: '', warrantyPartsExpiry: '', warrantyLabourExpiry: '', ...item.fields,
      });
      created++;
    }
  }
  return { created, updated };
}

export const TEMPLATE_CSV = '﻿Door,Next service due,Warranty parts expiry,Warranty labour expiry,Notes\r\n'
  + 'T38-D27,24/06/2027,31/12/2027,31/12/2026,Pair door - active leaf\r\nT38-D28,,,,\r\n';
