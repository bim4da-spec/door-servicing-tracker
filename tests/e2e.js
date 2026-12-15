// End-to-end check of the door app in headless Chromium.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const BASE = 'http://localhost:8765/';
const T = __dirname;
const shots = path.join(require('os').tmpdir(), 'door-app-shots');
fs.mkdirSync(shots, { recursive: true });

const log = (...a) => console.log('✔', ...a);
function assert(c, m) { if (!c) throw new Error('FAIL: ' + m); }

(async () => {
  const browser = await chromium.launch();

  // Icons from SVG
  const ip = await browser.newPage();
  for (const s of [192, 512]) {
    await ip.setViewportSize({ width: s, height: s });
    await ip.goto(BASE + 'icons/icon.svg');
    await ip.screenshot({ path: path.join(T, `../icons/icon-${s}.png`), omitBackground: true });
  }
  await ip.close();

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true, timezoneId: 'Australia/Sydney' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

  const dialogSubmit = async (fields, submit = 'button[type=submit]') => {
    const d = page.locator('dialog[open]');
    await d.waitFor();
    for (const [sel, val] of Object.entries(fields)) {
      const el = d.locator(sel);
      if ((await el.getAttribute('type')) === 'file') await el.setInputFiles(val);
      else if ((await el.evaluate(e => e.tagName)) === 'SELECT') await el.selectOption(val);
      else await el.fill(String(val));
    }
    await d.locator(submit).click();
    await d.waitFor({ state: 'detached' });
    await page.waitForTimeout(400);
  };

  await page.goto(BASE);
  await page.waitForSelector('#addProject');
  log('home loads');

  await page.click('#addProject');
  await dialogSubmit({ 'input[name=name]': 'Barangaroo Fitout' });
  await page.waitForSelector('#addB');
  await page.click('#addB');
  await dialogSubmit({ 'input[name=name]': 'Tower 1' });
  await page.waitForSelector('#addL');
  const buildingId = page.url().split('/').pop();
  log('project + building created', buildingId);

  // Level 38 from page 2 of the PDF
  await page.click('#addL');
  const d = page.locator('dialog[open]');
  await d.locator('#lvNo').fill('38');
  assert(await d.locator('#lvName').inputValue() === 'Level 38', 'level name autofill');
  assert(await d.locator('#lvPrefix').inputValue() === 'T38-D', 'prefix autofill');
  await d.locator('#lvPlan').setInputFiles(path.join(T, 'plan.pdf'));
  await page.waitForFunction(() => document.getElementById('pageInfo')?.textContent.includes('2 pages'));
  await d.locator('#lvPage').fill('2');
  await d.locator('button[type=submit]').click();
  await page.waitForSelector('#plan img', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#plan img').naturalWidth > 0);
  const nat = await page.$eval('#plan img', i => [i.naturalWidth, i.naturalHeight]);
  assert(nat[0] === 3000, 'plan rendered at 3000px, got ' + nat);
  log('PDF page 2 imported as plan', nat.join('x'));

  // Add two doors on the plan
  await page.click('#editToggle');
  const box = await page.locator('#plan img').boundingBox();
  await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await dialogSubmit({ 'input[name=number]': 'T38-D27' });
  await page.waitForSelector('.pin');
  await page.click('#editToggle');
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await dialogSubmit({ 'input[name=number]': 't38-d28' });
  await page.waitForFunction(() => document.querySelectorAll('.pin').length === 2);
  const pins = await page.$$eval('.pin', ps => ps.map(p => p.textContent));
  assert(pins.includes('27') && pins.includes('28'), 'pins labelled ' + pins);
  await page.screenshot({ path: path.join(shots, '1-plan.png'), fullPage: true });
  log('doors placed on plan', pins);

  // Door created without plan auto-assigns the level
  await page.goto(BASE + '#/building/' + buildingId);
  await page.click('#addD');
  await dialogSubmit({ 'input[name=number]': 'T38-D30' });
  await page.waitForSelector('.door-head');
  assert((await page.textContent('.crumbs')).includes('Level 38'), 'level from number');
  log('door number sets level');

  // Open door via plan pin
  await page.goto(BASE + '#/level/' + (await page.getAttribute('.crumbs a[href*=level]', 'href')).split('/')[2].split('?')[0]);
  await page.waitForSelector('.pin');
  await page.locator('.pin', { hasText: '27' }).click();
  await page.waitForSelector('.door-head');
  assert((await page.textContent('.door-head h1')) === 'T38-D27', 'door page');
  const doorHash = new URL(page.url()).hash;
  log('tap pin opens door page');

  // Report issue with photo (first use asks for technician name)
  await page.click('a[href^="#/issue/new"]');
  await dialogSubmit({ 'input[name=name]': 'Gavin' });
  await page.waitForSelector('#f');
  await page.fill('textarea[name=description]', 'Closer leaking oil');
  await page.setInputFiles('[data-photo-field] input[type=file]', path.join(T, 'photo.jpg'));
  await page.waitForSelector('.photo-field .thumb img');
  await page.click('button[type=submit]');
  await page.waitForSelector('.door-head');
  assert((await page.textContent('main')).includes('1 open issue'), 'issue chip');
  log('issue reported with photo');

  // Service visit closes the issue and sets next due (6 months)
  await page.click('a[href^="#/service/new"]');
  await page.waitForSelector('#f');
  await page.fill('input[name=date]', '2026-12-24');
  await page.dispatchEvent('input[name=date]', 'change');
  assert(await page.inputValue('input[name=nextServiceDue]') === '2027-06-24', 'next due +6 months');
  assert(await page.inputValue('input[name=technician]') === 'Gavin', 'technician default');
  await page.fill('textarea[name=notes]', 'Replaced closer');
  await page.setInputFiles('[data-photo-field] input[type=file]', path.join(T, 'photo.jpg'));
  await page.waitForSelector('.photo-field .thumb img');
  await page.check('fieldset input[type=checkbox]');
  await page.click('button[type=submit]');
  await page.waitForSelector('.door-head');
  const main = await page.textContent('main');
  assert(main.includes('24/12/2026'), 'service date DD/MM/YYYY');
  assert(main.includes('24/06/2027'), 'next due shown');
  assert(!main.includes('open issue'), 'issue closed');
  assert(main.includes('Closed issues (1)'), 'closed issues listed');
  log('service saved, issue closed, next due 24/06/2027');

  // Details edit: warranties, one in the past
  await page.click('#editDetails');
  await dialogSubmit({ 'input[name=warrantyPartsExpiry]': '2026-01-31', 'input[name=warrantyLabourExpiry]': '2027-01-15', 'textarea[name=notes]': 'Pair door, active leaf' });
  await page.waitForSelector('.door-head');
  const det = await page.textContent('dl.details');
  assert(det.includes('31/01/2026') && det.includes('Expired') && det.includes('Expires soon'), 'warranty status');
  await page.screenshot({ path: path.join(shots, '2-door.png'), fullPage: true });
  log('warranty fields and status');

  // Overdue door
  await page.goto(BASE + '#/find/T38-D28');
  await page.waitForSelector('.door-head');
  await page.click('#editDetails');
  await dialogSubmit({ 'input[name=nextServiceDue]': '2026-11-01' });
  await page.waitForSelector('.door-head');
  assert((await page.textContent('.door-head')).includes('Overdue'), 'overdue chip');
  log('overdue status');

  // Due page and CSV export
  await page.goto(BASE + '#/due');
  await page.waitForSelector('[data-exp=doors]');
  const due = await page.textContent('main');
  assert(/Overdue\s*1/.test(due), 'overdue section count');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-exp=doors]')]);
  const csvText = fs.readFileSync(await dl.path(), 'utf8');
  assert(csvText.includes('T38-D27') && csvText.includes('24/06/2027'), 'csv content');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('[data-exp=services]')]);
  assert(fs.readFileSync(await dl2.path(), 'utf8').includes('Replaced closer'), 'service csv');
  await page.screenshot({ path: path.join(shots, '3-due.png'), fullPage: true });
  log('due list + CSV exports', dl.suggestedFilename());

  // Stickers: decode QR and follow it
  await page.goto(BASE + '#/stickers/building/' + buildingId);
  await page.waitForSelector('.sticker svg');
  const n = await page.locator('.sticker').count();
  assert(n === 3, 'three stickers, got ' + n);
  const decoded = await page.evaluate(async () => {
    const svg = document.querySelector('.sticker svg');
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + btoa(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 400;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, 400, 400);
    const data = g.getImageData(0, 0, 400, 400);
    return jsQR(data.data, 400, 400)?.data;
  });
  assert(decoded && decoded.includes('#/b/' + buildingId + '/d/T38-D27'), 'QR decodes to door url: ' + decoded);
  await page.screenshot({ path: path.join(shots, '4-stickers.png'), fullPage: true });
  await page.goto(decoded);
  await page.waitForSelector('.door-head');
  assert((await page.textContent('.door-head h1')) === 'T38-D27', 'sticker url opens door');
  log('QR sticker decodes and opens the door', decoded);

  // Unknown sticker number offers create
  await page.goto(BASE + `#/b/${buildingId}/d/T38-D99`);
  await page.waitForSelector('[data-b]');
  await page.click('[data-b]');
  await page.waitForSelector('.door-head');
  assert((await page.textContent('.door-head h1')) === 'T38-D99', 'create from sticker');
  log('unknown sticker creates door');

  // Scan screen renders (no camera in headless)
  await page.goto(BASE + '#/scan');
  await page.waitForSelector('#manual');
  await page.fill('#manual input', 't38-d27');
  await page.click('#manual button');
  await page.waitForSelector('.door-head');
  log('scan page manual entry');

  // Import door list from Excel
  await page.goto(BASE + '#/building/' + buildingId);
  await page.waitForSelector('#importD');
  await page.click('#importD');
  let dlg = page.locator('dialog[open]');
  const [tpl] = await Promise.all([page.waitForEvent('download'), dlg.locator('#tpl').click()]);
  assert(tpl.suggestedFilename() === 'door-import-template.csv', 'template download');
  await dlg.locator('input[name=file]').setInputFiles(path.join(T, 'doors.xlsx'));
  await dlg.locator('button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('dialog[open] h2')?.textContent === 'Check the import', null, { timeout: 15000 });
  dlg = page.locator('dialog[open]');
  const preview = (await dlg.textContent()).replace(/\s+/g, ' ');
  assert(preview.includes('3 new doors') && preview.includes('T38-D40') && preview.includes('T39-D01') && preview.includes('T38-D41'), 'preview new: ' + preview);
  assert(preview.includes('1 already exist') && preview.includes('level 39') && preview.includes('Riser cupboard') && preview.includes('1 repeated'), 'preview details: ' + preview);
  assert(preview.includes('next service due, warranty parts, warranty labour, notes'), 'columns: ' + preview);
  await dlg.locator('input[name=update]').check();
  await dlg.locator('button[type=submit]').click();
  await page.waitForTimeout(800);
  assert((await page.textContent('#doorList')).includes('T38-D41'), 'imported doors listed');
  await page.goto(BASE + '#/find/T38-D40');
  await page.waitForSelector('.door-head');
  let t = await page.textContent('main');
  assert(t.includes('01/03/2027') && t.includes('Plant room') && t.includes('Level 38'), 'imported fields + level: ' + t.replace(/\s+/g, ' ').slice(0, 300));
  await page.goto(BASE + '#/find/T38-D27');
  await page.waitForSelector('.door-head');
  t = await page.textContent('dl.details');
  assert(t.includes('01/05/2027') && t.includes('31/12/2027') && t.includes('Already exists'), 'existing updated: ' + t.replace(/\s+/g, ' '));
  log('Excel import with preview, levels, dates and update');

  await page.goto(BASE + '#/building/' + buildingId);
  await page.waitForSelector('#importD');
  await page.click('#importD');
  dlg = page.locator('dialog[open]');
  await dlg.locator('input[name=file]').setInputFiles(path.join(T, 'doors.csv'));
  await dlg.locator('button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('dialog[open] h2')?.textContent === 'Check the import');
  dlg = page.locator('dialog[open]');
  assert((await dlg.textContent()).includes('2 new doors'), 'csv preview');
  await dlg.locator('button[type=submit]').click();
  await page.waitForTimeout(800);
  assert((await page.textContent('#doorList')).includes('T40-D02'), 'csv imported');
  await page.screenshot({ path: path.join(shots, '6-imported.png'), fullPage: true });
  log('CSV import without header');

  // Open issues on two more doors, then the open-issues switch and the issues export
  for (const [num, text] of [['T39-D01', 'Hinge loose'], ['T38-D28', 'Door drags on floor']]) {
    await page.goto(BASE + '#/find/' + num);
    await page.waitForSelector('.door-head');
    await page.click('a[href^="#/issue/new"]');
    await page.waitForSelector('#f');
    await page.fill('textarea[name=description]', text);
    await page.click('button[type=submit]');
    await page.waitForSelector('.door-head');
  }
  await page.goto(BASE + '#/');
  await page.waitForSelector('#homeIssues');
  await page.check('#homeIssues');
  let order = await page.$$eval('#results li strong', els => els.map(e => e.textContent));
  assert(JSON.stringify(order) === JSON.stringify(['T38-D28', 'T39-D01']), 'home open-issues order ' + order);
  await page.goto(BASE + '#/building/' + buildingId);
  await page.waitForSelector('#bIssues');
  assert(await page.isChecked('#bIssues') === false, 'building switch starts off');
  await page.check('#bIssues');
  order = await page.$$eval('#doorList li strong', els => els.map(e => e.textContent));
  assert(JSON.stringify(order) === JSON.stringify(['T38-D28', 'T39-D01']), 'building open-issues order ' + order);
  await page.uncheck('#bIssues');
  assert((await page.$$('#doorList li')).length > 5, 'switch off shows all');
  log('open issues switch filters and sorts by level, door');

  await page.click('a[href^="#/export?building="]');
  await page.waitForSelector('#ex');
  assert(await page.inputValue('select[name=building]') === buildingId, 'export prefilled with building');
  await page.click('#ex button[type=submit]');
  await page.waitForSelector('#save', { timeout: 20000 });
  assert((await page.textContent('#out')).includes('2 doors · 2 open issues'), 'open report counts: ' + await page.textContent('#out'));
  const [pdfDl] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  const pdfPath = path.join(require('os').tmpdir(), 'issues.pdf');
  await pdfDl.saveAs(pdfPath);
  assert(fs.readFileSync(pdfPath).slice(0, 4).toString() === '%PDF', 'pdf file');
  assert(/^door-issues-current-.*\.pdf$/.test(pdfDl.suggestedFilename()), 'pdf name ' + pdfDl.suggestedFilename());
  await page.check('input[name=mode][value=all]');
  await page.check('input[name=format][value=xlsx]');
  await page.click('#ex button[type=submit]');
  await page.waitForSelector('#save', { timeout: 20000 });
  assert((await page.textContent('#out')).includes('3 doors · 2 open · 1 closed issues'), 'all report counts: ' + await page.textContent('#out'));
  const [xDl] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
  await xDl.saveAs(path.join(require('os').tmpdir(), 'issues.xlsx'));
  await page.screenshot({ path: path.join(shots, '7-export.png'), fullPage: true });
  log('issues export: PDF current, Excel all', pdfDl.suggestedFilename(), xDl.suggestedFilename());

  // Backup export, then import into a fresh browser profile
  await page.goto(BASE + '#/settings');
  await page.waitForSelector('#exp');
  const [bk] = await Promise.all([page.waitForEvent('download'), page.click('#exp')]);
  const bkPath = path.join(T, 'backup.json');
  await bk.saveAs(bkPath);
  const bkData = JSON.parse(fs.readFileSync(bkPath, 'utf8'));
  assert(Object.keys(bkData.blobs).length === 3, 'backup has plan + 2 photos, got ' + Object.keys(bkData.blobs).length);

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: 'Australia/Sydney' });
  const p2 = await ctx2.newPage();
  p2.on('pageerror', e => errors.push('ctx2: ' + e.message));
  await p2.goto(BASE + '#/settings');
  await p2.waitForSelector('#exp');
  await p2.setInputFiles('#imp', bkPath);
  await p2.waitForSelector('.toast');
  await p2.goto(BASE + '#/find/T38-D27');
  await p2.waitForSelector('.door-head');
  await p2.waitForSelector('.thumb img');
  assert((await p2.textContent('main')).includes('Replaced closer'), 'imported service');
  await p2.goto(BASE + '#/due');
  await p2.waitForSelector('[data-exp=doors]');
  await p2.screenshot({ path: path.join(shots, '5-laptop-due.png'), fullPage: true });
  log('backup restored on second device with photos');

  // Delete door syncs as tombstone through backup merge
  await page.goto(BASE + '#/find/T38-D99');
  await page.waitForSelector('#delDoor');
  await page.click('#delDoor');
  await dialogSubmit({});
  await page.waitForSelector('#plan, .card');
  await page.goto(BASE + '#/settings');
  const [bk2] = await Promise.all([page.waitForEvent('download'), page.click('#exp')]);
  await bk2.saveAs(bkPath);
  await p2.goto(BASE + '#/settings');
  await p2.setInputFiles('#imp', bkPath);
  await p2.waitForSelector('.toast');
  await p2.goto(BASE + '#/find/T38-D99');
  await p2.waitForSelector('[data-b]');
  log('delete carried over by merge');

  // Service worker registered (offline)
  const sw = await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration()));
  assert(sw, 'service worker registered');
  await page.goto(BASE + doorHash);
  await page.waitForSelector('.door-head');
  await page.waitForTimeout(1500);
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForSelector('.door-head', { timeout: 10000 });
  log('works offline after first load');

  assert(!errors.length, 'console errors: ' + errors.join(' | '));
  log('no console errors');
  await browser.close();
  console.log('ALL PASSED');
})().catch(async e => { console.error(e); process.exit(1); });
