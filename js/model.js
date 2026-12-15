// Domain logic on top of the store.
import * as db from './db.js';
import { normDoorNo, parseDoorNo, todayISO, daysBetween, doorSortKey } from './util.js';

export const DUE_SOON_DAYS = 30;
export const WARRANTY_SOON_DAYS = 60;

export function dueStatus(nextDue, today = todayISO()) {
  if (!nextDue) return 'none';
  const d = daysBetween(today, nextDue);
  if (d < 0) return 'overdue';
  if (d <= DUE_SOON_DAYS) return 'soon';
  return 'ok';
}

export function warrantyStatus(expiry, today = todayISO()) {
  if (!expiry) return 'none';
  const d = daysBetween(today, expiry);
  if (d < 0) return 'expired';
  if (d <= WARRANTY_SOON_DAYS) return 'soon';
  return 'ok';
}

export const STATUS_LABEL = { overdue: 'Overdue', soon: 'Due soon', ok: 'In date', none: 'No due date' };

export async function findLevelForNumber(buildingId, number) {
  const p = parseDoorNo(number);
  if (!p) return undefined;
  const levels = await db.byIndex('levels', 'buildingId', buildingId);
  return levels.find(l => Number(l.levelNo) === p.level);
}

export async function findDoors(number, buildingId) {
  const n = normDoorNo(number);
  const doors = buildingId ? await db.byIndex('doors', 'buildingId', buildingId) : await db.all('doors');
  return doors.filter(d => d.number === n);
}

export async function createDoor({ buildingId, number, levelId, x = null, y = null }) {
  const n = normDoorNo(number);
  if (!n) throw new Error('Enter a door number.');
  const existing = await findDoors(n, buildingId);
  if (existing.length) throw new Error(`Door ${n} already exists in this building.`);
  if (!levelId) levelId = (await findLevelForNumber(buildingId, n))?.id || null;
  return db.put('doors', {
    id: crypto.randomUUID(), buildingId, levelId, number: n, x, y,
    notes: '', nextServiceDue: '', warrantyPartsExpiry: '', warrantyLabourExpiry: '',
  });
}

// Level, then door number (T38-D02 before T38-D10 before T39-D01).
export function byLevelThenDoor(levelNoOf = () => null) {
  const key = d => {
    const p = parseDoorNo(d.number);
    const level = p ? p.level : Number(levelNoOf(d) ?? 99999);
    return [level, p ? p.door : 99999, d.number];
  };
  return (a, b) => {
    const ka = key(a), kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
  };
}

export function sortDoors(doors) {
  return doors.sort((a, b) => doorSortKey(a.number).localeCompare(doorSortKey(b.number)));
}

// Summary for each door: last service, open issues, due status.
export async function doorSummaries(doors) {
  const [services, issues] = await Promise.all([db.all('services'), db.all('issues')]);
  const lastService = new Map();
  for (const s of services) {
    const cur = lastService.get(s.doorId);
    if (!cur || s.date > cur.date) lastService.set(s.doorId, s);
  }
  const openIssues = new Map();
  for (const i of issues) if (i.status === 'open') openIssues.set(i.doorId, (openIssues.get(i.doorId) || 0) + 1);
  const today = todayISO();
  return doors.map(d => ({
    door: d,
    last: lastService.get(d.id),
    openIssues: openIssues.get(d.id) || 0,
    status: dueStatus(d.nextServiceDue, today),
  }));
}

export async function doorContext(door) {
  const building = await db.get('buildings', door.buildingId);
  const project = building && await db.get('projects', building.projectId);
  const level = await db.get('levels', door.levelId);
  return { building, project, level };
}

// Deleting a parent tombstones its children so sync carries the delete.
export async function deleteDoor(id) {
  for (const s of await db.byIndex('services', 'doorId', id)) await db.remove('services', s.id);
  for (const i of await db.byIndex('issues', 'doorId', id)) await db.remove('issues', i.id);
  await db.remove('doors', id);
}

export async function deleteLevel(id) {
  for (const d of await db.byIndex('doors', 'levelId', id)) await db.put('doors', { ...d, levelId: null, x: null, y: null });
  await db.remove('levels', id);
}

export async function deleteBuilding(id) {
  for (const d of await db.byIndex('doors', 'buildingId', id)) await deleteDoor(d.id);
  for (const l of await db.byIndex('levels', 'buildingId', id)) await db.remove('levels', l.id);
  await db.remove('buildings', id);
}

export async function deleteProject(id) {
  for (const b of await db.byIndex('buildings', 'projectId', id)) await deleteBuilding(b.id);
  await db.remove('projects', id);
}
