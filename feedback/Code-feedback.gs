/**
 * Formular feedback training – Inter Cargo Grup (backend Google Apps Script)
 * Copie în repo. Codul activ e în proiectul Apps Script al lui Florin.
 *
 * Instalare (o singură dată):
 *  1. script.google.com → Proiect nou → lipește tot fișierul acesta.
 *  2. Rulează funcția setup() și acceptă permisiunile.
 *     Se creează Google Sheet-ul „Feedback training ICG” în Drive și primești pe e-mail
 *     linkul spre Sheet și cheia de administrator (pentru fila „Arhivă” din formular).
 *  3. Deploy → New deployment → Web app: Execute as „Me”, Who has access „Anyone”.
 *     Copiază URL-ul care se termină în /exec.
 * La orice modificare a codului: Deploy → Manage deployments → editează → Version: New version.
 */

const NOTIFY_EMAIL = 'florin.loghin@fotonromania.com';
const SHEET_NAME = 'Răspunsuri';
const SUMMARY_NAME = 'Pe cursuri';
const HEAD = ['ID', 'Primit la', 'Actualizat la', 'Nume participant', 'Funcție / departament', 'Curs', 'Tip curs',
  'Modele', 'Organizator', 'Locație', 'Perioada', 'Trainer(i)', 'Limba', 'Scor general (din 5)', 'Procent',
  'Calificativ', 'Evaluare generală', 'Trainer', 'Conținut', 'Partea practică', 'Organizare',
  'Criterii notate', 'Cel mai util', 'De îmbunătățit', 'Răspunsuri (JSON)', 'Traduceri EN (JSON)'];
const COL = {}; HEAD.forEach((h, i) => COL[h] = i + 1);

function setup() {
  const p = PropertiesService.getScriptProperties();
  let id = p.getProperty('SHEET_ID');
  let ss;
  if (id) { ss = SpreadsheetApp.openById(id); }
  else {
    ss = SpreadsheetApp.create('Feedback training ICG');
    id = ss.getId(); p.setProperty('SHEET_ID', id);
    const sh = ss.getSheets()[0]; sh.setName(SHEET_NAME);
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]).setFontWeight('bold')
      .setBackground('#558ED5').setFontColor('#ffffff').setWrap(true);
    sh.setFrozenRows(1); sh.setFrozenColumns(4);
    sh.getRange('B:C').setNumberFormat('dd.mm.yyyy hh:mm');
    sh.getRange('N:N').setNumberFormat('0.00'); sh.getRange('Q:U').setNumberFormat('0.00');
    sh.hideColumns(COL['Răspunsuri (JSON)'], 2);
    const sum = ss.insertSheet(SUMMARY_NAME);
    sum.getRange('A1').setFormula("=QUERY('" + SHEET_NAME + "'!A:U,\"select F, I, count(A), avg(N), avg(Q), avg(R), avg(S), avg(T), avg(U) where A is not null group by F, I order by F label F 'Curs', I 'Organizator', count(A) 'Participanți', avg(N) 'Scor general', avg(Q) 'Evaluare generală', avg(R) 'Trainer', avg(S) 'Conținut', avg(T) 'Partea practică', avg(U) 'Organizare'\",1)");
    sum.getRange('A1:I1').setFontWeight('bold');
    sum.getRange('D:I').setNumberFormat('0.00');
  }
  let key = p.getProperty('ADMIN_KEY');
  if (!key) { key = Utilities.getUuid().replace(/-/g, '').slice(0, 16); p.setProperty('ADMIN_KEY', key); }
  const msg = 'Google Sheet: ' + ss.getUrl() + '\nCheie administrator (fila „Arhivă” din formular): ' + key;
  Logger.log(msg);
  MailApp.sendEmail(NOTIFY_EMAIL, 'Feedback training – configurare', msg);
}

function sheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('Rulează întâi setup() în Apps Script.');
  return SpreadsheetApp.openById(id).getSheetByName(SHEET_NAME);
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function isAdmin_(k) { const key = PropertiesService.getScriptProperties().getProperty('ADMIN_KEY'); return !!key && k === key; }
function rowOf_(sh, id) {
  const n = sh.getLastRow(); if (n < 2) return 0;
  const ids = sh.getRange(2, 1, n - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 2;
  return 0;
}
function num_(v) { return (v === null || v === undefined || v === '') ? '' : Number(v); }

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents);
    if (req.action === 'submit') return out_(submit_(req));
    if (req.action === 'saveEn') {
      if (!isAdmin_(req.key)) return out_({ ok: false, error: 'Cheie de administrator greșită.' });
      const sh = sheet_(); const r = rowOf_(sh, String(req.id || ''));
      if (!r) return out_({ ok: false, error: 'Răspunsul nu există în arhivă.' });
      sh.getRange(r, COL['Traduceri EN (JSON)']).setValue(JSON.stringify(req.en || {}));
      return out_({ ok: true });
    }
    return out_({ ok: false, error: 'Acțiune necunoscută.' });
  } catch (err) { return out_({ ok: false, error: String(err && err.message || err) }); }
}

function submit_(req) {
  const d = req.data || {}, f = d.f || {}, o = d.o || {}, sc = req.score || {};
  const id = String(d.id || '').replace(/[^\w-]/g, '').slice(0, 64);
  if (!id) return { ok: false, error: 'Lipsește ID-ul răspunsului.' };
  if (!String(f.name || '').trim()) return { ok: false, error: 'Lipsește numele participantului.' };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = sheet_(); const now = new Date(); let r = rowOf_(sh, id); const isNew = !r;
    const secs = sc.secs || [];
    const data = Object.assign({}, d); delete data.en;
    const row = [id, isNew ? now : sh.getRange(r, 2).getValue(), now, f.name || '', f.position || '', f.title || '',
      f.type || '', f.models || '', f.organizer || '', f.location || '', f.dates || '', f.trainer || '', f.lang || '',
      num_(sc.overall), sc.pct || '', sc.verdict || '', num_(secs[0]), num_(secs[1]), num_(secs[2]), num_(secs[3]),
      num_(secs[4]), (sc.rated || 0) + ' / ' + (sc.total || 0), o.valuable || '', o.improve || '', JSON.stringify(data)];
    if (isNew) { sh.appendRow(row.concat([''])); r = sh.getLastRow(); }
    else sh.getRange(r, 1, 1, row.length).setValues([row]);
    try {
      const ssUrl = sh.getParent().getUrl();
      MailApp.sendEmail(NOTIFY_EMAIL, (isNew ? 'Feedback training nou: ' : 'Feedback training actualizat: ') + (f.name || '') + ' – ' + (f.title || ''),
        'Participant: ' + (f.name || '') + '\nCurs: ' + (f.title || '') + '\nOrganizator: ' + (f.organizer || '') +
        '\nPerioada: ' + (f.dates || '') + '\nScor general: ' + (sc.overall === null || sc.overall === undefined ? '—' : Number(sc.overall).toFixed(2)) +
        ' din 5 (' + (sc.verdict || '—') + ')\n\nArhiva: ' + ssUrl);
    } catch (mailErr) { /* e-mailul nu blochează salvarea */ }
    return { ok: true, id: id, updated: !isNew };
  } finally { lock.releaseLock(); }
}

function doGet(e) {
  try {
    const p = e.parameter || {};
    if (p.action === 'ping') return out_({ ok: true });
    if (!isAdmin_(p.key)) return out_({ ok: false, error: 'Cheie de administrator greșită.' });
    const sh = sheet_(); const n = sh.getLastRow();
    if (p.action === 'list') {
      if (n < 2) return out_({ ok: true, items: [] });
      const v = sh.getRange(2, 1, n - 1, COL['Criterii notate']).getValues();
      const items = v.map(x => ({ id: x[0], primit: x[1] ? new Date(x[1]).toISOString() : '', actualizat: x[2] ? new Date(x[2]).toISOString() : '',
        nume: x[3], curs: x[5], organizator: x[8], perioada: x[10], scor: x[13], calificativ: x[15], secs: [x[16], x[17], x[18], x[19], x[20]] }));
      return out_({ ok: true, items: items, sheetUrl: sh.getParent().getUrl() });
    }
    if (p.action === 'get') {
      const r = rowOf_(sh, String(p.id || '')); if (!r) return out_({ ok: false, error: 'Răspunsul nu există.' });
      const data = JSON.parse(sh.getRange(r, COL['Răspunsuri (JSON)']).getValue() || '{}');
      const enRaw = sh.getRange(r, COL['Traduceri EN (JSON)']).getValue();
      data.en = enRaw ? JSON.parse(enRaw) : {};
      return out_({ ok: true, data: data });
    }
    return out_({ ok: false, error: 'Acțiune necunoscută.' });
  } catch (err) { return out_({ ok: false, error: String(err && err.message || err) }); }
}
