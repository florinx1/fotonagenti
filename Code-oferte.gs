/**
 * Arhivă oferte FOTON – Inter Cargo · backend Google Apps Script (Foton by Inter Cargo – Ofertare)
 *
 * Instalare: script.google.com → proiect → lipește fișierul → rulează setup (o dată) →
 * Implementare → Aplicație web · Executare ca: Eu · Acces: Oricine.
 *
 * Roluri:  admin    – vede tot, alocă serii, etapele de livrare, comisioane, utilizatori, rapoarte complete
 *          operator – etapele de după încasarea avansului (încărcat, acte cu factura finală, PDI, livrat)
 *          vanzator – doar ofertele proprii; emite proforma și trece avansul încasat
 * Flux: ofertă → proformă (din aplicație, seria ICG-PF) → avans încasat → alocare serie → pe fiecare vehicul: încărcat → PDI → livrat (factura finală, oricând după alocare)
 */
const TOKEN = 'icgoferte2026';
const APP_URL = 'https://florinx1.github.io/fotonagenti/ofertare.html';
const SENDER = 'FOTON ROMANIA OFERTARE';
const ADMIN_EMAILS = '';  // opțional: copie la alertele de expirare
const SHEET = 'Oferte', USERS = 'Utilizatori', HIST = 'Istoric';

// Administratori ficși. Parolele sunt stocate doar ca hash SHA-256 cu sare.
const ADMIN_SALT = '7610e3cae4411dd9';
const ADMINS = {
  florin: { nume: 'Florin Loghin',      email: 'florin.loghin@fotonromania.com',      hash: '36f9863c2ae40a45b475639818c023081208cd6e6c734cd7ed98d84c73c5cce2' },
  alex:   { nume: 'Alexandru Păunescu', email: 'alexandru.paunescu@fotonromania.com', hash: '5c6e830f17b912e8d0ca9d7b9df30ce26169e78de19050b9c36b66223f161616' }
};
const OFERTA_NOUA_CATRE = Object.keys(ADMINS).map(k => ADMINS[k].email).join(',');
// Încasările raportate de vânzători: contabilitatea (Adina) emite factura fiscală din GITS și o confirmă din link-ul din e-mail
const FACTURARE_CATRE = 'adina@intercargo.ro,alex@intercargo.ro';
const FACTURARE_CC = ADMINS.florin.email;
const OP_FOLDER = 'Dovezi plată (OP)';

const COLS = ['nr','data','valabilaPana','vanzator','client','cui','telefon','email','model','culoare',
  'emailVanzator','pretLista','pretDiscount','pretSuport','pretFinal','totalFaraTVA','totalCuTVA','avansPct','termen',
  'status','motiv','actualizat','modelId','alocare','vin','alocatDe','alocatLa','notificat','feedback',
  'vanzatorUser','etapa','etapaLa','proformaNr','proformaData','facturaAvansNr','dataIncasare',
  'comision','comisionNota','comisionPlatit','livratLa','pdfLink','emailOferta','payload',
  'pretMinim','pretAprobat','aprobare','sumaAvans','monedaAvans',
  'facturaAvansData','tipPlata','facturaFinalaNr','facturaFinalaData','proformaTip','proformaAmanata','proformaAlerta',
  'vinSursa','proformaAprobare','proformaAprobataLa','incasari','unitati','vinuri'];
// Facturi proforme (fila „Proforme”): numerotare continuă în seria ICG-PF, datele complete ale fiecărei proforme în payload
const PROF = 'Proforme', PF_SERIE = 'ICG-PF';
const PFCOLS = ['numar','serie','nr','data','ofertaNr','stare','tip','cumparator','cui','utilizator','vanzator','emitent',
  'moneda','totalFaraTVA','totalCuTVA','avansPct','avans','pdfLink','creat','payload'];
// Firme de leasing (fila „Leasing”): lista din care alege vânzătorul la proforma pentru leasing
const LEASING = 'Leasing', LCOLS = ['nume','cui','regCom','adresa'];
const PF_ZILE = 3;
const PF_MOD_ADMIN = ['avans','alocata','incarcat','acte','pdi']; // etapele în care administratorul mai poate modifica proforma // zile lucrătoare după care vânzătorul primește alertă de avans neîncasat
const UCOLS = ['user','nume','email','telefon','rol','activ','hash','creat'];
const HCOLS = ['data','nr','etapa','eticheta','de','detalii'];
// Prețuri (fila „Prețuri” din Sheet – le pot modifica administratorii; aplicația le citește la fiecare deschidere)
const PRICES = 'Preturi';
const PCOLS = ['modelId','model','pretLista','discountMaximPct','pretMinim'];
const PRICES_DEF = [
  ['g7','Tunland G7',30900,10,27810],
  ['v9','Tunland V9',41700,14,35862],
  ['cavan','CAVAN (C1 / C1 PLUS / C1 MAX)',34900,18,28618],
  ['etoano','eToano Pro',43900,16,36876],
  ['emiler','eMiler 4,25t',37900,10,34110],
  ['eaumark','eAumark 7,5t',49900,10,44910],
  ['aumark','Aumark 7,5t',38900,10,35010]];

// Etapele ofertei. who: v = vânzătorul ofertei, o = operator/administrator, a = doar administrator
// Flux: ofertată → proformă emisă → avans încasat → serie alocată → încărcat → PDI → livrată; de la alocare, etapele și factura finală sunt pe fiecare vehicul (vehs_()).
// „cerere” și „alocata” fără avans rămân pentru ofertele vechi, făcute înainte de proforma din aplicație.
const ET = {
  ofertata:   { l: 'Ofertată',                         who: 'v', next: ['negociere','proforma','pierduta'] },
  negociere:  { l: 'În negociere',                     who: 'v', next: ['proforma','pierduta'] },
  cerere:     { l: 'Cerere alocare serie',             who: 'v', next: ['proforma','pierduta'] },
  alocata:    { l: 'Serie alocată',                    who: 'a', next: ['proforma','incarcat','pierduta'] },
  proforma:   { l: 'Proformă emisă – așteaptă avansul', who: 'v', next: ['avans','pierduta'] },
  avans:      { l: 'Avans încasat – de alocat serie',  who: 'v', next: [], req: ['dataIncasare','sumaAvans'] },
  incarcat:   { l: 'Vehicul încărcat spre livrare ICG', who: 'o', next: ['pdi'] },
  acte:       { l: 'Întocmire acte',                   who: 'o', next: ['pdi'] }, // doar comenzi vechi: factura finală e acum pe fiecare vehicul, în paralel cu livrarea
  pdi:        { l: 'În pregătire PDI / fișă livrare',  who: 'o', next: ['finalizata'] },
  finalizata: { l: 'Livrată – finalizată',             who: 'o', next: [] },
  pierduta:   { l: 'Pierdută',                         who: 'v', next: [], req: ['motiv'] },
  aprobare:   { l: 'Așteaptă aprobare preț',           who: 'a', next: ['pierduta'] },
  respinsa:   { l: 'Preț respins – de modificat',      who: 'a', next: ['pierduta'] },
  anulata:    { l: 'Anulată',                          who: 'a', next: [], req: ['motiv'] }
};
const LEGACY = { 'Trimisă': 'ofertata', 'În negociere': 'negociere', 'Câștigată': 'avans', 'Pierdută': 'pierduta' };
// etapele în care poate trece oferta; „Serie alocată” merge spre proformă (oferte vechi, fără avans) sau spre încărcare (cu avans)
// avansul e încasat (raportat de vânzător); factura fiscală de avans poate veni mai târziu, de la contabilitate
function avOk_(r) { return !!(r.facturaAvansNr || r.dataIncasare); }
function nextOf_(r) {
  const n = (ET[r.etapa] || {}).next || [];
  if (r.etapa !== 'alocata') return n;
  const av = avOk_(r); return n.filter(t => t === 'incarcat' ? av : !av);
}

const PROPS = PropertiesService.getScriptProperties();

/* ---------------- infrastructură ---------------- */
function ss_() {
  let ss = null;
  try { ss = SpreadsheetApp.getActive(); } catch (e) {}
  if (ss) return ss;
  const id = PROPS.getProperty('SHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  ss = SpreadsheetApp.create('Arhivă oferte FOTON');
  PROPS.setProperty('SHEET_ID', ss.getId());
  return ss;
}
function folder_() {
  const id = PROPS.getProperty('FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = DriveApp.createFolder('Oferte FOTON – PDF');
  PROPS.setProperty('FOLDER_ID', f.getId());
  return f;
}
function tab_(name, cols, hideCol) {
  const ss = ss_(); let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getMaxColumns() < cols.length) sh.insertColumnsAfter(sh.getMaxColumns(), cols.length - sh.getMaxColumns());
  const head = sh.getRange(1, 1, 1, cols.length).getValues()[0];
  if (head.join('|') !== cols.join('|')) {
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold'); sh.setFrozenRows(1);
    if (hideCol) { sh.showColumns(1, sh.getMaxColumns()); sh.hideColumns(cols.indexOf(typeof hideCol === 'string' ? hideCol : cols[cols.length - 1]) + 1); }
  }
  return sh;
}
function setup() {
  const ss = ss_();
  tab_(SHEET, COLS, 'payload'); tab_(USERS, UCOLS, false); tab_(HIST, HCOLS, false); prices_();
  tab_(PROF, PFCOLS, 'payload'); tab_(LEASING, LCOLS, false);
  const us = ss.getSheetByName(USERS); us.hideColumns(UCOLS.indexOf('hash') + 1);
  const def = ss.getSheetByName('Sheet1') || ss.getSheetByName('Foaie1');
  if (def && def.getLastRow() === 0) ss.deleteSheet(def);
  folder_(); secret_();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'verificaExpirate').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('verificaExpirate').timeBased().everyDays(1).atHour(8).inTimezone('Europe/Bucharest').create();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'mementoFacturi').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('mementoFacturi').timeBased().everyDays(1).atHour(9).nearMinute(0).inTimezone('Europe/Bucharest').create();
  clientiTab_();
  Logger.log('Sheet: ' + ss.getUrl()); Logger.log('Folder PDF: ' + folder_().getUrl());
}
function sheet() { return tab_(SHEET, COLS, 'payload'); }
function prices_() {
  const sh = tab_(PRICES, PCOLS, false);
  if (sh.getLastRow() < 2) { sh.getRange(2, 1, PRICES_DEF.length, PCOLS.length).setValues(PRICES_DEF); }
  const v = sh.getRange(2, 1, sh.getLastRow() - 1, PCOLS.length).getValues(); const o = {};
  v.forEach(r => { const id = String(r[0] || '').trim(); if (id) o[id] = { model: r[1], lista: Number(r[2]) || 0, pct: Number(r[3]) || 0, min: Number(r[4]) || 0 }; });
  return o;
}
function minFor_(modelId) { const p = prices_()[String(modelId || '')]; return p && p.min ? p.min : 0; }
function azi() { return Utilities.formatDate(new Date(), 'Europe/Bucharest', 'yyyy-MM-dd'); }
function nowIso() { return new Date().toISOString(); }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fdt_(s) { s = String(s || ''); return /^\d{4}-\d\d-\d\d/.test(s) ? s.slice(0, 10).split('-').reverse().join('.') : s; }
function eur_(x) { const n = Number(x); return isNaN(n) || x === '' ? '' : n.toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'; }
const lei_ = eur_;
function bani_(x, m) { return m === 'RON' ? (Number(x) || 0).toLocaleString('ro-RO', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' lei' : eur_(x); }
// cum se plătește o proformă în euro (vânzătorul bifează una; textul apare pe proformă)
const PF_PLATA_EUR = { bnr05: 'BNR + 0,5%', bnr1: 'BNR + 1%', bcr: 'curs BCR vânzare' };

/* ---------------- conturi și sesiuni ---------------- */
function hashParola(u, p) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, ADMIN_SALT + ':' + u + ':' + p, Utilities.Charset.UTF_8).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join(''); }
function secret_() { let s = PROPS.getProperty('SESS_SECRET'); if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); PROPS.setProperty('SESS_SECRET', s); } return s; }
function sign_(x) { return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(x, secret_())).replace(/=+$/, ''); }
function mkSess_(u) { const p = u + '.' + (Date.now() + 30 * 864e5); return p + '.' + sign_(p); }
function lc_(u) { return String(u || '').trim().toLowerCase(); }
function genPass_() { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 8; i++) s += a.charAt(Math.floor(Math.random() * a.length)); return 'Foton-' + s.slice(0, 4) + '-' + s.slice(4); }
function usersAll_() {
  const sh = tab_(USERS, UCOLS, false); const n = sh.getLastRow(); if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, UCOLS.length).getValues().map((r, i) => {
    const o = { _row: i + 2 }; UCOLS.forEach((c, j) => o[c] = r[j]); o.user = lc_(o.user); o.activ = o.activ === true || String(o.activ).toUpperCase() === 'TRUE' || o.activ === 'da'; return o;
  }).filter(o => o.user);
}
function user_(u) {
  u = lc_(u);
  if (ADMINS[u]) return { user: u, nume: ADMINS[u].nume, email: ADMINS[u].email, telefon: PROPS.getProperty('TEL_' + u) || '', rol: 'admin', activ: true, fix: true };
  const r = usersAll_().find(x => x.user === u); return r && r.activ ? r : null;
}
function pub_(u) { return u ? { user: u.user, nume: u.nume, email: u.email, telefon: String(u.telefon || ''), rol: u.rol, activ: u.activ, fix: !!u.fix } : null; }
function me_(sess) {
  const p = String(sess || '').split('.'); if (p.length !== 3) return null;
  if (p[2] !== sign_(p[0] + '.' + p[1]) || +p[1] < Date.now()) return null;
  return user_(p[0]);
}
function checkPass_(u, p) {
  if (!u || !p) return false; const h = hashParola(u, String(p));
  const ov = PROPS.getProperty('PW_' + u); if (ov) return ov === h;
  if (ADMINS[u]) return ADMINS[u].hash === h;
  const r = usersAll_().find(x => x.user === u); return !!(r && r.activ && r.hash === h);
}

/* ---------------- API ---------------- */
function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || '{}');
    if (req.token !== TOKEN) return out({ ok: false, error: 'Token greșit' });
    if (req.action === 'login') {
      const u = lc_(req.user);
      if (!/^[a-z0-9_-]{2,30}$/.test(u) || !checkPass_(u, req.pass)) return out({ ok: false, error: 'Utilizator sau parolă greșită' });
      const me = user_(u); if (!me) return out({ ok: false, error: 'Cont inactiv' });
      return out({ ok: true, sess: mkSess_(u), me: pub_(me) });
    }
    const me = me_(req.sess);
    if (!me) return out({ ok: false, auth: true, error: 'Sesiunea a expirat – autentifică-te din nou' });
    if (req.action === 'me') return out({ ok: true, me: pub_(me) });
    if (req.action === 'anaf') return out(anaf(req.cui));
    if (req.action === 'curs') return out(cursBnr_());
    const lock = LockService.getScriptLock(); lock.waitLock(25000);
    try {
      if (req.action === 'list')      return out(Object.assign({ ok: true }, list_(me)));
      if (req.action === 'preturi')   return out({ ok: true, preturi: prices_() });
      if (req.action === 'aprobare')  return out(Object.assign({ ok: true }, aprobare_(me, req.nr, req.decizie, req.motiv)));
      if (req.action === 'verificaClient') return out({ ok: true, alte: alteOferteClient_(me, req.c || {}) });
      if (req.action === 'save')      return out(Object.assign({ ok: true }, save_(me, req.rec, req)));
      if (req.action === 'etapa')     return out(Object.assign({ ok: true }, etapa_(me, req.nr, req.etapa, req.date || {})));
      if (req.action === 'aloc')      return out(Object.assign({ ok: true }, aloc_(me, req.nr, req.vin, req.manual, req.nota, req.scoate, req.unitati)));
      if (req.action === 'proforma')  return out(Object.assign({ ok: true }, proforma_(me, req.nr, req.d || {}, req.modifica)));
      if (req.action === 'proformaPdf') return out(Object.assign({ ok: true }, proformaPdf_(me, req.numar, req.pdf, req.pdfName, req.modificat)));
      if (req.action === 'cerereSerie') return out(Object.assign({ ok: true }, cerereSerie_(me, req.nr)));
      if (req.action === 'pfAprobare') return out(Object.assign({ ok: true }, pfAprobare_(me, req.nr, req.decizie, req.motiv)));
      if (req.action === 'proformaStinge') return out(Object.assign({ ok: true }, proformaStinge_(me, req.nr, req.motiv, req.nota)));
      if (req.action === 'incasare')  return out(Object.assign({ ok: true }, incasare_(me, req.nr, req.d || {})));
      if (req.action === 'incasareAnuleaza') return out(Object.assign({ ok: true }, incAnuleaza_(me, req.nr, req.id, req.motiv)));
      if (req.action === 'vehicul')   return out(Object.assign({ ok: true }, vehPas_(me, req.nr, req.vins, req.pas, req.d || {})));
      if (req.action === 'vehInapoi') return out(Object.assign({ ok: true }, vehInapoi_(me, req.nr, req.vins)));
      if (req.action === 'vehFactura') return out(Object.assign({ ok: true }, vehFactura_(me, req.nr, req.vin, req.d || {})));
      if (req.action === 'clienti')   return out({ ok: true, clienti: clienti_(me) });
      if (req.action === 'clientCui') return out({ ok: true, client: clientCui_(req.cui) });
      if (req.action === 'agenti')    return out({ ok: true, agenti: agenti_(me) });
      if (req.action === 'transfer')  return out(Object.assign({ ok: true }, transfer_(me, req.nr, req.catre, req.motiv)));
      if (req.action === 'comision')  return out(Object.assign({ ok: true }, comision_(me, req.nr, req.date || {})));
      if (req.action === 'parola')    return out(Object.assign({ ok: true }, parola_(me, req.vechi, req.noua)));
      if (req.action === 'telefon')   return out(Object.assign({ ok: true }, telefon_(me, req.telefon)));
      if (me.rol !== 'admin') return out({ ok: false, error: 'Doar administratorii au acces' });
      if (req.action === 'sterge')    return out(Object.assign({ ok: true }, sterge_(me, req.nrs || [])));
      if (req.action === 'proformaSterge') return out(Object.assign({ ok: true }, proformaSterge_(me, req.numar, req.motiv)));
      if (req.action === 'users')     return out({ ok: true, users: usersPub_() });
      if (req.action === 'userSave')  return out(Object.assign({ ok: true }, userSave_(me, req.u || {}, req.trimite)));
      if (req.action === 'userReset') return out(Object.assign({ ok: true }, userReset_(me, req.user, req.trimite)));
      return out({ ok: false, error: 'Acțiune necunoscută' });
    } finally { lock.releaseLock(); }
  } catch (err) { return out({ ok: false, error: String(err && err.message || err) }); }
}

/* ---------------- oferte ---------------- */
function rowsAll_() {
  const sh = sheet(); const n = sh.getLastRow(); if (n < 2) return { sh, rows: [] };
  const v = sh.getRange(2, 1, n - 1, COLS.length).getValues();
  const rows = [];
  v.forEach((r, i) => {
    if (!r[0]) return;
    const o = { _row: i + 2 };
    COLS.forEach((c, j) => { let x = r[j]; if (x instanceof Date) x = Utilities.formatDate(x, 'Europe/Bucharest', 'yyyy-MM-dd'); o[c] = x; });
    if (!o.etapa) o.etapa = LEGACY[o.status] || 'ofertata';
    rows.push(o);
  });
  return { sh, rows };
}
function writeRow_(sh, o) {
  const vals = [COLS.map(c => o[c] === undefined || o[c] === null ? '' : o[c])];
  sh.getRange(o._row || sh.getLastRow() + 1, 1, 1, COLS.length).setNumberFormat('@').setValues(vals);
}
function owner_(me, r) { return r.vanzatorUser ? r.vanzatorUser === me.user : (!!r.emailVanzator && String(r.emailVanzator).toLowerCase() === String(me.email).toLowerCase()); }
function visible_(me, r) {
  if (me.rol === 'admin') return true;
  if (owner_(me, r)) return true;
  if (me.rol === 'operator') return ['avans','incarcat','acte','pdi'].indexOf(r.etapa) >= 0 || (r.etapa === 'alocata' && avOk_(r));
  return false;
}
function hist_(nr, et, de, det) { tab_(HIST, HCOLS, false).appendRow([nowIso(), nr, et, (ET[et] || {}).l || ({ transfer: 'Schimbare agent', incasare: 'Încasare raportată', factura: 'Factură fiscală emisă', alocare: 'Alocare serii', vehicul: 'Etapă vehicul' }[et]) || et, de, det || '']); }
function list_(me) {
  const rows = rowsAll_().rows.filter(r => visible_(me, r));
  const nrs = {}; rows.forEach(r => nrs[r.nr] = true);
  const hs = tab_(HIST, HCOLS, false); const n = hs.getLastRow(); const ist = {};
  if (n > 1) hs.getRange(2, 1, n - 1, HCOLS.length).getValues().forEach(h => {
    if (!nrs[h[1]]) return; (ist[h[1]] = ist[h[1]] || []).push({ data: h[0] instanceof Date ? h[0].toISOString() : String(h[0]), etapa: h[2], eticheta: h[3], de: h[4], detalii: h[5] });
  });
  rows.forEach(r => { r.ist = ist[r.nr] || []; delete r._row; r.incasari = JSON.stringify(incList_(r).map(x => { const y = Object.assign({}, x); delete y.tok; return y; })); });
  const proforme = proformeAll_().filter(p => nrs[p.ofertaNr]).map(p => { delete p._row; return p; });
  return { rows, me: pub_(me), preturi: prices_(), proforme, leasing: leasing_() };
}
function getRow_(nr) { const a = rowsAll_(); const r = a.rows.find(x => String(x.nr) === String(nr)); if (!r) throw new Error('Oferta ' + nr + ' nu există'); return { sh: a.sh, r, all: a.rows }; }

const KEEP = ['vanzator','emailVanzator','vanzatorUser','status','etapa','etapaLa','motiv','alocare','vin','alocatDe','alocatLa','notificat','feedback','pretAprobat','aprobare',
  'proformaNr','proformaData','facturaAvansNr','dataIncasare','comision','comisionNota','comisionPlatit','livratLa','pdfLink','emailOferta','data','valabilaPana',
  'sumaAvans','monedaAvans','facturaAvansData','tipPlata','facturaFinalaNr','facturaFinalaData','proformaTip','proformaAmanata','proformaAlerta',
  'vinSursa','proformaAprobare','proformaAprobataLa','incasari','unitati','vinuri'];
function save_(me, rec, req) {
  const a = rowsAll_(); const cur = a.rows.find(x => String(x.nr) === String(rec.nr));
  const o = {};
  COLS.forEach(c => o[c] = rec[c]);
  if (cur) {
    if (!(me.rol === 'admin' || owner_(me, cur))) throw new Error('Poți modifica doar ofertele tale');
    if (['ofertata','negociere','cerere','aprobare','respinsa'].indexOf(cur.etapa) < 0 && me.rol !== 'admin') throw new Error('Oferta a trecut în etapa „' + ET[cur.etapa].l + '” și nu mai poate fi modificată');
    KEEP.forEach(c => o[c] = cur[c]); o._row = cur._row;
    if (rec.valabilaPana && ['ofertata','negociere'].indexOf(cur.etapa) >= 0) o.valabilaPana = rec.valabilaPana;
  } else {
    KEEP.forEach(c => { if (c !== 'data' && c !== 'valabilaPana') o[c] = ''; });
    o.vanzator = me.nume; o.emailVanzator = me.email; o.vanzatorUser = me.user;
    o.etapa = 'ofertata'; o.status = ET.ofertata.l; o.etapaLa = nowIso(); o.alocare = ''; o.vin = '';
  }
  o.actualizat = nowIso();
  const res = {};
  // control preț minim agent: sub minim → aprobare administrator
  const min = minFor_(o.modelId); o.pretMinim = min || '';
  const pf = Number(o.pretFinal) || 0, aprob = Number(o.pretAprobat) || 0;
  let cerereAprobare = false;
  if (me.rol !== 'admin' && ['ofertata','negociere','aprobare','respinsa'].indexOf(o.etapa) >= 0) {
    const sub = !!min && pf > 0 && pf < min && !(aprob && pf >= aprob);
    if (sub && o.etapa !== 'aprobare') { o.etapa = 'aprobare'; o.status = ET.aprobare.l; o.etapaLa = nowIso(); o.aprobare = ''; cerereAprobare = true; }
    else if (!sub && (o.etapa === 'aprobare' || o.etapa === 'respinsa')) { o.etapa = 'ofertata'; o.status = ET.ofertata.l; o.etapaLa = nowIso(); res.inLimita = true; }
    else if (sub && o.etapa === 'aprobare') cerereAprobare = true; // preț schimbat, dar tot sub minim: retrimitem cererea
  }
  if (req.pdf) {
    try {
      const name = (req.pdfName || ('Oferta ' + rec.nr + '.pdf')).replace(/[\\/:*?"<>|]/g, '-');
      const blob = Utilities.newBlob(Utilities.base64Decode(req.pdf), 'application/pdf', name);
      const file = folder_().createFile(blob);
      o.pdfLink = file.getUrl(); res.pdfLink = o.pdfLink;
      if (cerereAprobare) { trimiteCerereAprobare_(o, blob); o.emailOferta = o.emailOferta || nowIso(); res.emailTrimis = true; res.cerereAprobare = true; }
      else if (!o.emailOferta) { trimiteOfertaNoua_(o, blob); o.emailOferta = nowIso(); res.emailTrimis = true; }
    } catch (err) { res.emailEroare = String(err); }
  }
  writeRow_(a.sh, o);
  try { clientUpsert_(o); } catch (err) { Logger.log('client: ' + err); }
  if (!cur) hist_(o.nr, 'ofertata', me.nume, 'Ofertă emisă · ' + (o.model || '') + ' · ' + eur_(o.totalCuTVA) + ' cu TVA');
  if (cerereAprobare) hist_(o.nr, 'aprobare', me.nume, 'Preț vehicul ' + eur_(pf) + ' sub minimul de agent ' + eur_(min) + ' – cerere aprobare');
  if (res.inLimita) hist_(o.nr, 'ofertata', me.nume, 'Preț vehicul ' + eur_(pf) + ' în limita de agent');
  if (cerereAprobare && !req.pdf) trimiteCerereAprobare_(o, null);
  res.etapa = o.etapa; res.pretMinim = min; res.pretAprobat = o.pretAprobat || '';
  return res;
}

/* Clientul a mai primit ofertă de la alt vânzător? (aceeași firmă după CUI, același nume sau același telefon)
   Vânzătorul nu vede ofertele altora, deci verificarea se face aici și întoarce doar cine a ofertat și cum îl contactezi. */
function normNume_(s) {
  const t = ' ' + String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[.\-]/g, '').replace(/[^A-Z0-9]+/g, ' ') + ' ';
  return t.replace(/ (SRL|SRLD|SA|SC|PFA|II|IF|SOCIETATEA) /g, ' ').replace(/ (SRL|SRLD|SA|SC|PFA|II|IF) /g, ' ').replace(/ /g, '');
}
function alteOferteClient_(me, c) {
  const cui = String(c.cui || '').replace(/\D/g, ''), nume = normNume_(c.client), tel = String(c.telefon || '').replace(/\D/g, '').slice(-9);
  if (cui.length < 4 && nume.length < 4 && tel.length < 9) return [];
  const limita = Utilities.formatDate(new Date(Date.now() - 365 * 864e5), 'Europe/Bucharest', 'yyyy-MM-dd');
  const useri = {}; const tels = {};
  const gasite = rowsAll_().rows.filter(r => {
    if (String(r.nr) === String(c.nr || '') || owner_(me, r)) return false;
    if (['pierduta', 'anulata'].indexOf(r.etapa) >= 0 || String(r.data || '') < limita) return false;
    const rc = String(r.cui || '').replace(/\D/g, ''), rt = String(r.telefon || '').replace(/\D/g, '').slice(-9);
    return (cui.length >= 4 && rc === cui) || (nume.length >= 4 && normNume_(r.client) === nume) || (tel.length === 9 && rt === tel);
  });
  gasite.sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const vazut = {};
  return gasite.filter(r => { const k = r.vanzatorUser || r.emailVanzator || r.vanzator; if (vazut[k]) return false; vazut[k] = true; return true; }).slice(0, 5).map(r => {
    const k = r.vanzatorUser || ''; if (k && !(k in useri)) useri[k] = user_(k) || usersAll_().find(x => x.user === k) || null;
    const u = useri[k];
    return { nr: r.nr, data: r.data, client: r.client, model: r.model, etapa: (ET[r.etapa] || {}).l || r.etapa,
      vanzator: (u && u.nume) || r.vanzator, telefon: String((u && u.telefon) || ''), email: (u && u.email) || r.emailVanzator || '' };
  });
}

function validDate_(s) { return /^\d{4}-\d\d-\d\d$/.test(String(s || '')); }
function etapa_(me, nr, t, d) {
  const g = getRow_(nr); const r = g.r; const cur = r.etapa; const T = ET[t];
  if (!T) throw new Error('Etapă necunoscută');
  if (t === 'alocata') throw new Error('Seria se alocă din ecranul de alocare');
  if (t === 'proforma') throw new Error('Proforma se emite din butonul „Emite factură proformă”');
  const PV = { incarcat: 'inc', pdi: 'pdi', finalizata: 'liv' }[t];
  if (PV) return vehPas_(me, nr, null, PV, d); // toate vehiculele comenzii, odată
  const isAdm = me.rol === 'admin', isOwn = owner_(me, r), isOp = me.rol === 'operator';
  const inFlow = nextOf_(r).indexOf(t) >= 0;
  const canCancel = t === 'anulata' && isAdm && ['finalizata','anulata','pierduta'].indexOf(cur) < 0;
  if (!inFlow && !canCancel) throw new Error('Din etapa „' + ET[cur].l + '” nu se poate trece în „' + T.l + '”');
  if (T.who === 'v' && !(isOwn || isAdm)) throw new Error('Această etapă o validează vânzătorul ofertei');
  if (T.who === 'o' && !(isOp || isAdm)) throw new Error('Această etapă o validează administratorul');
  if (T.who === 'a' && !isAdm) throw new Error('Doar administratorii pot face asta');
  (T.req || []).forEach(f => { if (!String(d[f] || '').trim()) throw new Error('Completează câmpul obligatoriu: ' + ({ facturaAvansNr: 'numărul facturii de avans', facturaAvansData: 'data facturii de avans', dataIncasare: 'data încasării', sumaAvans: 'suma încasată', facturaFinalaNr: 'numărul facturii finale', facturaFinalaData: 'data facturii finale', motiv: 'motivul' }[f] || f)); });
  ['dataIncasare','facturaAvansData','facturaFinalaData'].forEach(f => { if (d[f] && !validDate_(d[f])) throw new Error('Dată invalidă'); if (d[f] && d[f] > azi()) throw new Error('Data nu poate fi în viitor'); });
  let det = String(d.nota || '').trim();
  let final = t; // etapa în care rămâne oferta
  let incNou = null; // încasarea raportată acum (etapa „avans”)
  if (t === 'avans') {
    if (r.etapa === 'proforma' && r.proformaAprobare && !isAdm) throw new Error('Proforma ' + r.proformaNr + ' nu este aprobată încă de administrator, deci nu a ajuns la client');
    const s = Number(String(d.sumaAvans).replace(/\s/g, '').replace(',', '.')), mon = d.monedaAvans === 'EUR' ? 'EUR' : 'RON';
    if (!(s > 0)) throw new Error('Suma încasată trebuie să fie un număr mai mare ca zero');
    if (r.proformaData && d.dataIncasare < String(r.proformaData).slice(0, 10)) throw new Error('Data încasării nu poate fi înaintea datei proformei (' + fdt_(r.proformaData) + ')');
    // factura fiscală nu o mai trece vânzătorul: o emite contabilitatea din GITS și o confirmă din e-mail (administratorul o poate trece direct)
    if (String(d.facturaAvansNr || '').trim()) { r.facturaAvansNr = String(d.facturaAvansNr).trim(); r.facturaAvansData = validDate_(d.facturaAvansData) ? d.facturaAvansData : azi(); }
    r.dataIncasare = d.dataIncasare;
    r.sumaAvans = Math.round(s * 100) / 100; r.monedaAvans = mon; r.tipPlata = ['integral','rezervare'].indexOf(d.tipPlata) >= 0 ? d.tipPlata : 'avans';
    incNou = incAdd_(r, me, { tip: r.tipPlata, suma: r.sumaAvans, moneda: mon, data: r.dataIncasare, platitor: d.platitor, nota: d.nota, op: d.op });
    det = ({ integral: 'Plată integrală încasată', rezervare: 'Rezervare încasată' }[r.tipPlata] || 'Avans încasat') + ' ' + fdt_(r.dataIncasare) + ', suma ' + r.sumaAvans.toLocaleString('ro-RO', { minimumFractionDigits: 2 }) + ' ' + mon +
      (incNou.platitor ? ', plătit de ' + incNou.platitor : '') + (incNou.opLink ? ' · cu copie OP' : '') + (r.facturaAvansNr ? ' · factură ' + r.facturaAvansNr : ' · factura fiscală: la contabilitate') + (det ? ' · ' + det : '');
    pfStare_(r.nr, 'Încasată');
    const na = vinsOf_(r).length; if (na && na >= unitati_(r)) final = 'alocata'; // seriile sunt deja alocate pentru toate unitățile (ex. leasing): comanda merge direct spre livrare
  }
  if (t === 'cerere') r.alocare = 'Cerută';
  if (t === 'negociere' && String(r.valabilaPana) < azi()) { const x = new Date(); x.setDate(x.getDate() + 7); r.valabilaPana = Utilities.formatDate(x, 'Europe/Bucharest', 'yyyy-MM-dd'); r.notificat = ''; }
  if (t === 'pierduta' || t === 'anulata') {
    const V = vehs_(r), nl = V.filter(v => v.liv).length, nf = V.filter(v => v.fact);
    if (nl) throw new Error('Comanda are deja ' + nl + (nl === 1 ? ' vehicul livrat' : ' vehicule livrate') + ' și nu mai poate fi anulată');
    if (nf.length) d.nota = [d.nota, 'facturi finale emise: ' + nf.map(v => v.fact.nr).join(', ')].filter(Boolean).join(' · ');
    r.motiv = String(d.motiv).trim(); det = r.motiv + (d.nota ? ' · ' + String(d.nota).trim() : '');
    if (r.vin) { det += ' · ' + (vinsOf_(r).length > 1 ? 'seriile ' : 'seria ') + r.vin + ' eliberat' + (vinsOf_(r).length > 1 ? 'e' : 'ă'); setVins_(r, []); }
    if (pfStare_(r.nr, 'Anulată – ' + r.motiv)) det += ' · proforma ' + r.proformaNr + ' anulată';
  }
  r.etapa = final; r.status = ET[final].l; r.etapaLa = nowIso(); r.actualizat = nowIso();
  writeRow_(g.sh, r); hist_(r.nr, t, me.nume, det);
  if (final !== t) hist_(r.nr, final, me.nume, (vinsOf_(r).length > 1 ? 'Seriile ' + r.vin + ' erau deja alocate' : 'Seria ' + r.vin + ' era deja alocată') + ' – comanda trece spre livrare');
  if (incNou) incMail_(r, incNou, me, final); else notify_(t, r, me, det);
  return { etapa: final };
}
/* ---------------- serii (VIN) ---------------- */
// O ofertă poate avea mai multe serii (ex. proformă / avans pentru 4 unități, deși oferta e pentru una).
// „vinuri” = JSON [{vin, sursa, de, la}]; „vin” = seriile despărțite prin virgulă (pentru afișare și căutare).
// „unitati” = câte serii trebuie alocate (implicit numărul de unități de pe proforma curentă, altfel 1); îl poate schimba administratorul.
const ALOC_ET = ['ofertata','negociere','cerere','alocata','proforma','avans','incarcat','acte','pdi'];
function vinsOf_(r) {
  try { const a = JSON.parse(r.vinuri || '[]'); if (Array.isArray(a) && a.length) return a; } catch (e) {}
  return r.vin && r.alocare === 'Alocată' ? String(r.vin).split(/[\s,;]+/).filter(Boolean).map(v => ({ vin: v, sursa: r.vinSursa || '', de: r.alocatDe || '', la: r.alocatLa || '' })) : [];
}
function setVins_(r, a) {
  r.vinuri = a.length ? JSON.stringify(a) : ''; r.vin = a.map(x => x.vin).join(', ');
  r.vinSursa = a.filter((x, i) => a.findIndex(y => y.sursa === x.sursa) === i).map(x => x.sursa).join(' / ');
  r.alocare = a.length ? 'Alocată' : ''; const l = a[a.length - 1] || {}; r.alocatDe = l.de || ''; r.alocatLa = l.la || '';
}
function pfCant_(r) {
  if (!r.proformaNr) return 1;
  const p = proformeAll_().find(x => x.numar === r.proformaNr);
  try { return Math.max(1, parseInt(JSON.parse(p.payload || '{}').cant, 10) || 1); } catch (e) { return 1; }
}
function unitati_(r) { return Math.max(1, parseInt(r.unitati, 10) || pfCant_(r)); }
// vin: seria de adăugat; scoate: seria de eliberat; fără vin/scoate/unitati: se eliberează toate seriile; unitati: câte serii trebuie alocate
function aloc_(me, nr, vin, manual, nota, scoate, unitati) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii pot aloca serii');
  const g = getRow_(nr); const r = g.r;
  if (ALOC_ET.indexOf(r.etapa) < 0) throw new Error('Oferta este în etapa „' + ET[r.etapa].l + '” – seriile nu mai pot fi schimbate');
  let a = vehs_(r); const dets = []; // etapele și facturile rămân pe fiecare serie
  const fix = x => { if (x.liv) throw new Error('Vehiculul ' + x.vin + ' este deja livrat – seria nu mai poate fi schimbată'); if (x.fact) throw new Error('Pentru seria ' + x.vin + ' este emisă factura finală ' + x.fact.nr + ' – seria nu mai poate fi schimbată'); }; let adaugat = false;
  const areU = unitati != null && String(unitati) !== '';
  if (areU) {
    const u = parseInt(unitati, 10);
    if (!(u >= 1 && u <= 50)) throw new Error('Numărul de unități trebuie să fie între 1 și 50');
    if (u < a.length) throw new Error('Sunt deja ' + a.length + ' serii alocate. Eliberează întâi seriile în plus.');
    if (u !== unitati_(r)) { r.unitati = u; dets.push('Unități de alocat: ' + u); }
  }
  vin = String(vin || '').replace(/\s/g, '').toUpperCase(); scoate = String(scoate || '').replace(/\s/g, '').toUpperCase();
  if (vin) {
    // serie introdusă manual (din afara Stoc DBK): VIN de 17 caractere, fără I, O, Q
    if (manual && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) throw new Error('Seria (VIN) trebuie să aibă 17 caractere: litere și cifre, fără I, O și Q');
    if (a.some(x => x.vin === vin)) throw new Error('Seria ' + vin + ' este deja alocată pe această ofertă');
    const other = g.all.find(x => String(x.nr) !== String(nr) && ['pierduta','anulata'].indexOf(x.etapa) < 0 && vinsOf_(x).some(y => y.vin === vin));
    if (other) throw new Error('Seria ' + vin + ' este deja alocată pe oferta ' + other.nr);
    const U = unitati_(r); let inloc = '';
    if (a.length >= U) {
      if (U === 1) { fix(a[0]); inloc = a[0].vin; a = []; }
      else throw new Error('Toate cele ' + U + ' unități au deja serie. Eliberează o serie sau mărește numărul de unități.');
    }
    const n = str_(nota, 200);
    a.push({ vin: vin, sursa: manual ? 'Manual' + (n ? ' – ' + n : '') : 'Stoc DBK', de: me.nume, la: nowIso() });
    dets.push('Seria ' + vin + (manual ? ' (introdusă manual' + (n ? ': ' + n : '') + ')' : '') + (inloc ? ' – înlocuiește ' + inloc : '') + (U > 1 ? ' · ' + a.length + '/' + U + ' unități cu serie' : ''));
    adaugat = true;
  } else if (scoate) {
    if (!a.some(x => x.vin === scoate)) throw new Error('Seria ' + scoate + ' nu este alocată pe această ofertă');
    fix(a.find(x => x.vin === scoate)); a = a.filter(x => x.vin !== scoate); dets.push('Seria ' + scoate + ' eliberată');
  } else if (!areU) {
    if (!a.length) throw new Error('Oferta nu are serie alocată');
    a.forEach(fix);
    dets.push('Alocare anulată (' + (a.length > 1 ? 'seriile ' : 'seria ') + a.map(x => x.vin).join(', ') + ' eliberat' + (a.length > 1 ? 'e' : 'ă') + ')'); a = [];
  }
  if (!dets.length) return { etapa: r.etapa, alocate: a.length, unitati: unitati_(r) };
  setVins_(r, a);
  const U = unitati_(r), n = a.length, prev = r.etapa;
  let nou = prev;
  if (avOk_(r)) nou = etapaVeh_(r, a); // avans încasat: etapa comenzii = etapa celui mai rămas în urmă vehicul
  else if (['ofertata','negociere','cerere'].indexOf(prev) >= 0 && n) nou = 'alocata';
  else if (prev === 'alocata' && !avOk_(r) && !n) { nou = 'cerere'; r.alocare = 'Cerută'; }
  // în etapa proformă (ex. leasing) seriile se rezervă, iar oferta rămâne în așteptarea avansului
  if (nou !== prev) { r.etapa = nou; r.status = ET[nou].l; r.etapaLa = nowIso(); }
  r.actualizat = nowIso();
  const det = dets.join(' · ') + (U > 1 && !adaugat ? ' · ' + n + '/' + U + ' unități cu serie' : '');
  writeRow_(g.sh, r); hist_(nr, adaugat ? 'alocata' : areU && !scoate ? 'alocare' : r.etapa, me.nume, det);
  if (adaugat && n >= U) notify_('alocata', r, me, det); // vânzătorul primește e-mail când toate unitățile au serie
  return { etapa: r.etapa, alocate: n, unitati: U };
}

/* ---------------- etape și facturi pe fiecare vehicul ----------------
 * De la alocarea seriei, fiecare vehicul are evidența lui, în coloana „vinuri” (JSON), lângă serie:
 *   inc = încărcat spre ICG, pdi = în pregătire PDI, liv = livrat ({data}), fact = factura finală ({nr, data, pdf}).
 * Factura finală nu condiționează livrarea (condiția e avansul încasat) și se poate trece oricând după alocare.
 * Etapa comenzii se calculează (etapaVeh_): cea a vehiculului rămas cel mai în urmă; „Livrată” când sunt livrate toate.
 */
const PASI = ['inc','pdi','liv'], PAS_ET = { inc: 'incarcat', pdi: 'pdi', liv: 'finalizata' };
// vehiculele comenzii; la comenzile de dinainte de evidența pe vehicul, pașii se deduc din etapa comenzii
function vehs_(r) {
  const lvl = { incarcat: 1, acte: 1, pdi: 2, finalizata: 3 }[r.etapa] || 0, A = vinsOf_(r);
  return A.map(x => {
    const v = Object.assign({}, x);
    PASI.forEach((p, k) => { if (k < lvl && !v[p]) v[p] = p === 'liv' ? { data: String(r.livratLa || '').slice(0, 10) } : {}; });
    if (!v.fact && A.length === 1 && r.facturaFinalaNr) v.fact = { nr: String(r.facturaFinalaNr), data: String(r.facturaFinalaData || '').slice(0, 10) };
    return v;
  });
}
function etapaVeh_(r, V) {
  if (V.length < unitati_(r)) return 'avans';
  const m = Math.min.apply(null, V.map(v => v.liv ? 3 : v.pdi ? 2 : v.inc ? 1 : 0));
  return ['alocata','incarcat','pdi','finalizata'][m];
}
// scrie vehiculele în rând și recalculează etapa comenzii și facturile finale; întoarce true dacă etapa s-a schimbat
function vehPune_(r, V) {
  setVins_(r, V);
  const F = V.filter(v => v.fact);
  if (V.length) { r.facturaFinalaNr = F.map(v => v.fact.nr).filter((x, i, a) => a.indexOf(x) === i).join(', '); r.facturaFinalaData = F.map(v => v.fact.data).sort().slice(-1)[0] || ''; }
  const prev = r.etapa; r.actualizat = nowIso();
  if (!avOk_(r)) return false;
  const nou = etapaVeh_(r, V); r.livratLa = nou === 'finalizata' ? V.map(v => v.liv.data || '').sort().slice(-1)[0] : '';
  if (nou === prev) return false;
  r.etapa = nou; r.status = ET[nou].l; r.etapaLa = nowIso(); return true;
}
function vehVin_(x) { return String(x || '').replace(/\s/g, '').toUpperCase(); }
function vehPas_(me, nr, vins, pas, d) {
  if (me.rol !== 'admin' && me.rol !== 'operator') throw new Error('Această etapă o validează administratorul');
  const k = PASI.indexOf(pas); if (k < 0) throw new Error('Etapă necunoscută');
  const g = getRow_(nr), r = g.r;
  if (['pierduta','anulata'].indexOf(r.etapa) >= 0) throw new Error('Oferta este închisă');
  if (!avOk_(r)) throw new Error('Avansul nu este încasat – vehiculul nu poate pleca spre livrare');
  const V = vehs_(r), L = PAS_ET[pas]; if (!V.length) throw new Error('Oferta nu are serie alocată');
  if (!vins && V.length < unitati_(r)) throw new Error('Nu toate unitățile au serie alocată – alege vehiculele din listă');
  const cer = (vins || V.map(v => v.vin)).map(vehVin_), sel = V.filter(v => cer.indexOf(v.vin) >= 0);
  if (!sel.length || sel.length !== cer.filter((x, i, a) => a.indexOf(x) === i).length) throw new Error('Seria aleasă nu este pe această ofertă. Reîncarcă pagina.');
  sel.forEach(v => {
    if (v[pas]) throw new Error('Vehiculul ' + v.vin + ' este deja în etapa „' + ET[L].l + '”');
    if (k && !v[PASI[k - 1]]) throw new Error('Vehiculul ' + v.vin + ' nu a trecut încă prin etapa „' + ET[PAS_ET[PASI[k - 1]]].l + '”');
  });
  const data = pas === 'liv' ? (d.data || azi()) : '';
  if (data && (!validDate_(data) || data > azi())) throw new Error('Data livrării este invalidă');
  const nota = str_(d.nota, 300);
  sel.forEach(v => { v[pas] = { de: me.nume, la: nowIso() }; if (data) v[pas].data = data; });
  const sch = vehPune_(r, V); writeRow_(g.sh, r);
  const multi = V.length > 1 || unitati_(r) > 1, U = unitati_(r), n = V.filter(v => v[pas]).length;
  const det = (multi ? ET[L].l.replace('Livrată – finalizată', 'Livrat') + ': ' + sel.map(v => v.vin).join(', ') + ' · ' + n + '/' + U : '') + (data ? (multi ? ' · ' : 'Livrat ') + 'la ' + fdt_(data) : '') + (nota ? (multi || data ? ' · ' : '') + nota : '');
  hist_(nr, sch && r.etapa === L ? L : 'vehicul', me.nume, det);
  if (sch && r.etapa !== L) hist_(nr, r.etapa, me.nume, 'Toate vehiculele au ajuns cel puțin în această etapă');
  if (!multi) notify_(L, r, me, det);
  else mail_(r.emailVanzator, (pas === 'liv' ? 'Livrat' : ET[L].l) + ' ' + n + '/' + U + ' – ' + (r.client || '') + ' (' + r.nr + ')', '<p>' + esc_(det) + '.</p>' + vehTabel_(V) + rez_(r));
  // livrat fără factură finală: contabilitatea află imediat (dacă nu are deja o încasare de facturat pentru seria respectivă)
  if (pas === 'liv') { const f = vehDeFacturat_(r, V).filter(v => sel.indexOf(v) >= 0); if (f.length) { vehMail_(r, V, f, 0); } }
  return { etapa: r.etapa };
}
// administrator: corectează o bifă greșită (șterge ultima etapă a vehiculelor alese)
function vehInapoi_(me, nr, vins) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii pot corecta etapele');
  const g = getRow_(nr), r = g.r, V = vehs_(r), cer = (vins || []).map(vehVin_), out_ = [];
  if (['pierduta','anulata'].indexOf(r.etapa) >= 0) throw new Error('Oferta este închisă');
  V.filter(v => cer.indexOf(v.vin) >= 0).forEach(v => { const p = PASI.slice().reverse().find(x => v[x]); if (p) { delete v[p]; out_.push(v.vin + ' (nu mai e „' + ET[PAS_ET[p]].l.replace('Livrată – finalizată', 'Livrat') + '”)'); } });
  if (!out_.length) throw new Error('Vehiculele alese nu au nicio etapă de anulat');
  vehPune_(r, V); writeRow_(g.sh, r); hist_(nr, 'vehicul', me.nume, 'Corectare: ' + out_.join(', '));
  return { etapa: r.etapa };
}
// administrator: trece sau corectează manual factura finală a unui vehicul (fără PDF); nr gol = o șterge
function vehFactura_(me, nr, vin, d) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii pot trece manual factura');
  const g = getRow_(nr), r = g.r, V = vehs_(r), v = V.find(x => x.vin === vehVin_(vin)); if (!v) throw new Error('Seria nu este pe această ofertă');
  const numar = factNr_(d.nr), vechi = v.fact ? v.fact.nr : '';
  if (!numar) { if (!vechi) throw new Error('Completează numărul facturii'); delete v.fact; if (V.length === 1) r.facturaFinalaNr = ''; }
  else {
    if (!validDate_(d.data) || d.data > azi()) throw new Error('Data facturii este invalidă');
    factLibera_(V, v, numar);
    v.fact = Object.assign(vechi === numar ? v.fact : {}, { nr: numar, data: d.data, de: me.nume, la: nowIso() });
  }
  vehPune_(r, V); const I = incList_(r); incInchide_(r, V, I, me.nume); r.incasari = JSON.stringify(I); writeRow_(g.sh, r);
  hist_(nr, 'factura', me.nume, numar ? 'Factură finală ' + numar + ' din ' + fdt_(d.data) + ' pentru ' + v.vin + ' (trecută manual' + (vechi && vechi !== numar ? ', în loc de ' + vechi : '') + ')' : 'Factura finală ' + vechi + ' ștearsă de pe ' + v.vin);
  return { etapa: r.etapa };
}
function factNr_(x) { return str_(x, 60).replace(/\s+/g, ' ').trim(); }
function factLibera_(V, v, numar) { // fiecare vehicul are factura lui
  const c = x => String(x).replace(/\s/g, '').toUpperCase(), a = V.find(x => x !== v && x.fact && c(x.fact.nr) === c(numar));
  if (a) throw new Error('Factura ' + numar + ' este deja trecută la seria ' + a.vin + '. Fiecare vehicul are factura lui.');
}
// vehiculele acoperite de o încasare: cele alese de vânzător sau, dacă nu a ales, toate
function incVeh_(V, e) { return e.vins && e.vins.length ? V.filter(v => e.vins.indexOf(v.vin) >= 0) : V; }
function incGata_(r, V, e) { const A = incVeh_(V, e); return A.length > 0 && (e.vins && e.vins.length || A.length >= unitati_(r)) && A.every(v => v.fact); }
// închide raportările care așteptau facturi finale și au acum factură pentru fiecare serie
function incInchide_(r, V, L, de) {
  L.forEach(e => { if (!e.anulat && !e.fact && e.factTip === 'finala' && incGata_(r, V, e)) e.fact = incFact_(incVeh_(V, e), de); });
}
function incFact_(A, de) {
  const pdf = A.map(v => v.fact.pdf).filter((x, i, a) => x && a.indexOf(x) === i);
  return { tip: 'finala', nr: A.map(v => v.fact.nr).join(', '), data: A.map(v => v.fact.data).sort().slice(-1)[0], de: de, la: nowIso(), pdf: pdf.length === 1 ? pdf[0] : '' };
}
// livrate, fără factură finală și fără o încasare deja trimisă la facturat pentru ele
function vehDeFacturat_(r, V) {
  const P = incList_(r).filter(e => !e.anulat && !e.fact && e.factTip === 'finala');
  return V.filter(v => v.liv && !v.fact && !P.some(e => incVeh_(V, e).indexOf(v) >= 0));
}
function vehTabel_(V, doar) {
  const td = 'style="padding:4px 10px 4px 0;border-bottom:1px solid #ddd"', da = x => x ? '✓' : '–';
  return '<table style="border-collapse:collapse;margin:8px 0"><tr style="color:#666"><td ' + td + '>Serie (VIN)</td><td ' + td + '>Factură finală</td><td ' + td + '>Încărcat</td><td ' + td + '>PDI</td><td ' + td + '>Livrat</td></tr>' +
    (doar || V).map(v => '<tr><td ' + td + '><b>' + esc_(v.vin) + '</b></td><td ' + td + '>' + (v.fact ? esc_(v.fact.nr) : 'lipsește') + '</td><td ' + td + '>' + da(v.inc) + '</td><td ' + td + '>' + da(v.pdi) + '</td><td ' + td + '>' + (v.liv ? fdt_(v.liv.data) || '✓' : '–') + '</td></tr>').join('') + '</table>';
}
// link-ul comenzii pentru facturile finale care nu țin de o încasare raportată
function factLink_(r) {
  let u = ''; try { u = ScriptApp.getService().getUrl(); } catch (x) {}
  return u + '?action=factura&nr=' + encodeURIComponent(r.nr) + '&id=final&k=' + encodeURIComponent(sign_('factura-finala:' + r.nr));
}
function vehMail_(r, V, f, zile) {
  const pf = proformeAll_().find(q => q.numar === r.proformaNr) || {}, m = f.length > 1;
  mail_(FACTURARE_CATRE, (zile ? 'MEMENTO: ' : '') + '[Livrat fără factură finală] ' + (pf.tip === 'leasing' ? pf.cumparator : r.client) + ' – ' + r.proformaNr + ' – ' + f.length + (m ? ' vehicule' : ' vehicul'),
    '<p>' + (m ? 'Vehiculele de mai jos au fost livrate' : 'Vehiculul de mai jos a fost livrat') + ' cu avansul încasat, dar ' + (m ? 'nu au' : 'nu are') + ' încă factură finală în aplicație:</p>' + vehTabel_(V, f) +
    '<p style="background:#fff3d6;padding:8px 10px;border-radius:6px"><b>Acțiune contabilitate:</b> emiteți din GITS <b>câte o factură finală pentru fiecare serie de șasiu</b> și încărcați PDF-ul (unul cu toate facturile sau mai multe). Numărul, data și seria se citesc automat.</p>' +
    '<p><a href="' + factLink_(r) + '" style="background:#05C3DE;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Încarcă facturile finale (PDF din GITS)</a></p>' + rez_(r), [FACTURARE_CC, r.emailVanzator].filter(Boolean).join(','));
}

/* ---------------- facturi proforme ---------------- */
function proformeAll_() {
  const sh = tab_(PROF, PFCOLS, 'payload'); const n = sh.getLastRow(); if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, PFCOLS.length).getValues().map((v, i) => {
    const o = { _row: i + 2 }; PFCOLS.forEach((c, j) => { let x = v[j]; if (x instanceof Date) x = Utilities.formatDate(x, 'Europe/Bucharest', 'yyyy-MM-dd'); o[c] = x; });
    o.nr = String(o.nr).padStart(6, '0'); o.ofertaNr = String(o.ofertaNr); return o;
  }).filter(o => o.numar);
}
function pfWrite_(o) { tab_(PROF, PFCOLS, 'payload').getRange(o._row, 1, 1, PFCOLS.length).setNumberFormat('@').setValues([PFCOLS.map(c => o[c] == null ? '' : o[c])]); }
// schimbă starea proformei active („Emisă”) a ofertei; întoarce true dacă exista una
function pfStare_(nr, stare) {
  const a = proformeAll_().filter(p => p.ofertaNr === String(nr) && (p.stare === 'Emisă' || p.stare === 'De aprobat'));
  a.forEach(p => { p.stare = stare; pfWrite_(p); }); return a.length > 0;
}
function leasing_() {
  const sh = tab_(LEASING, LCOLS, false); const n = sh.getLastRow(); if (n < 2) return [];
  return sh.getRange(2, 1, n - 1, LCOLS.length).getValues().map(v => ({ nume: String(v[0]).trim(), cui: String(v[1]).trim(), regCom: String(v[2]).trim(), adresa: String(v[3]).trim() })).filter(x => x.nume);
}
const num_ = x => Math.round((Number(x) || 0) * 100) / 100;
const str_ = (x, n) => String(x == null ? '' : x).trim().slice(0, n || 300);
/**
 * Emite (sau reemite) proforma unei oferte. Datele vin din aplicație (client, vehicul, linii, totaluri), numărul îl dă serverul.
 * La reemitere proforma anterioară rămâne în arhivă cu starea „Înlocuită”.
 */
function proforma_(me, nr, d, modifica) {
  const g = getRow_(nr); const r = g.r;
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Proforma o emite vânzătorul ofertei sau un administrator');
  // modificare: aceeași proformă (același număr și aceeași dată), corectată; doar proforma curentă, înainte de încasarea avansului
  let mod = null;
  if (modifica) {
    // vânzătorul: doar cât proforma așteaptă avansul; administratorul: și după încasare, până la livrare
    const etOk = r.etapa === 'proforma' || (me.rol === 'admin' && PF_MOD_ADMIN.indexOf(r.etapa) >= 0);
    if (!etOk || r.proformaNr !== modifica) throw new Error(me.rol === 'admin' ? 'Se poate modifica doar proforma curentă a ofertei, până la livrare' : 'Proforma se poate modifica doar cât așteaptă avansul. După încasare, cere unui administrator să o modifice.');
    mod = proformeAll_().find(x => x.numar === modifica);
    if (!mod) throw new Error('Proforma ' + modifica + ' nu există');
    if (!/^(Emisă|De aprobat|Respinsă|Încasată)/.test(String(mod.stare))) throw new Error('Proforma ' + modifica + ' are starea „' + mod.stare + '” și nu se mai poate modifica');
  }
  const ok = ['ofertata','negociere','cerere','proforma'].indexOf(r.etapa) >= 0 || (r.etapa === 'alocata' && !avOk_(r));
  if (!ok && !mod) throw new Error('Din etapa „' + ET[r.etapa].l + '” nu se mai emite proformă');
  const p = d.pf || {}; const tip = ['leasing','rezervare'].indexOf(d.tip) >= 0 ? d.tip : 'direct';
  // moneda: rezervarea e doar în lei; celelalte în EUR sau lei (convertite la cursul ales de vânzător)
  const moneda = tip === 'rezervare' || d.moneda === 'RON' ? 'RON' : 'EUR';
  const plataEur = moneda === 'EUR' ? (PF_PLATA_EUR[d.plataEur] ? d.plataEur : '') : '';
  if (moneda === 'EUR' && !plataEur) throw new Error('Alege cursul la care se face plata proformei în euro');
  const curs = Math.round((Number(d.curs) || 0) * 10000) / 10000;
  if (moneda === 'RON' && tip !== 'rezervare' && !(curs > 3 && curs < 10)) throw new Error('Completează cursul EUR/RON (ex. 5,0912)');
  const c = p.cump || {};
  if (!str_(c.nume)) throw new Error('Completează numele clientului');
  if (!str_(c.adr)) throw new Error('Completează adresa clientului');
  if (!str_(c.cui)) throw new Error('Completează CUI-ul / CNP-ul clientului');
  let fin = null;
  if (tip === 'leasing') {
    fin = p.fin || {};
    if (!str_(fin.nume) || !str_(fin.cui) || !str_(fin.adr)) throw new Error('Completează firma de leasing: denumire, CUI și adresă');
  }
  let linii = (p.linii || []).slice(0, 30).map(l => ({ n: str_(l.n, 200), q: num_(l.q) || 1, p: num_(l.p), d: (l.d || []).slice(0, 20).map(x => [str_(x[0], 60), str_(x[1], 160)]) }));
  if (!linii.length || !(linii[0].p > 0)) throw new Error('Oferta nu are preț pentru vehicul');
  // număr de unități (ex. clientul ia 3 vehicule din aceeași ofertă): se aplică la vehicul și la opționale
  const cant = Math.max(1, Math.min(50, parseInt(d.cant, 10) || 1));
  let net, vat, gross, avPct = Number(r.avansPct) || 20, avans, avansMod = 'pct';
  if (tip === 'rezervare') {
    // o singură linie: rezervarea vehiculului; suma (cu TVA) o scrie vânzătorul, fără minim
    const suma = num_(String(d.suma || '').replace(/\s/g, '').replace(',', '.'));
    if (!(suma > 0)) throw new Error('Completează suma de rezervare (lei, cu TVA)');
    gross = suma; net = num_(suma / 1.21); vat = num_(gross - net);
    linii = [{ n: (cant > 1 ? 'Rezervare ' + cant + ' autovehicule ' : 'Rezervare autovehicul ') + linii[0].n, q: 1, p: net, d: linii[0].d }];
    avPct = ''; avans = gross;
  } else {
    if (moneda === 'RON') linii = linii.map(l => Object.assign(l, { p: num_(l.p * curs) }));
    linii.forEach(l => l.q = cant);
    net = num_(linii.reduce((s, l) => s + l.p * l.q, 0)); vat = num_(net * 0.21); gross = num_(net + vat);
    if (tip === 'leasing') avans = 0;
    else if (d.avansMod === 'suma') {
      // avansul îl alege vânzătorul ca sumă (cu TVA, în moneda proformei)
      avans = num_(String(d.avansVal || '').replace(/\s/g, '').replace(',', '.'));
      if (!(avans > 0)) throw new Error('Scrie suma avansului (cu TVA)');
      if (avans > gross) throw new Error('Avansul nu poate depăși totalul proformei (' + bani_(gross, moneda) + ')');
      avansMod = 'suma'; avPct = Math.round(avans / gross * 10000) / 100;
    } else {
      if (d.avansVal !== undefined && d.avansVal !== '') avPct = Number(String(d.avansVal).replace(',', '.'));
      if (!(avPct > 0 && avPct <= 100)) throw new Error('Procentul de avans trebuie să fie între 1 și 100');
      avPct = Math.round(avPct * 100) / 100; avans = num_(gross * avPct / 100);
    }
  }
  const all = proformeAll_();
  const next = all.reduce((m, x) => Math.max(m, Number(x.nr) || 0), 0) + 1;
  const nrS = mod ? mod.nr : String(next).padStart(6, '0'), numar = mod ? mod.numar : PF_SERIE + ' ' + nrS;
  const P = { numar, serie: PF_SERIE, nr: nrS, data: mod ? String(mod.data).slice(0, 10) : azi(), ofertaNr: String(nr), tip, brand: p.brand === 'cavan' ? 'cavan' : 'foton', moneda, plataEur,
    curs: moneda === 'RON' && tip !== 'rezervare' ? curs : '', cursInfo: moneda === 'RON' && tip !== 'rezervare' ? str_(d.cursInfo, 120) : '',
    cump: { nume: str_(c.nume, 160), cui: str_(c.cui, 40), rc: str_(c.rc, 40), adr: str_(c.adr), pers: str_(c.pers, 80), tel: str_(c.tel, 40), mail: str_(c.mail, 80), pf: !!c.pf },
    fin: fin && { nume: str_(fin.nume, 160), cui: str_(fin.cui, 40), rc: str_(fin.rc, 40), adr: str_(fin.adr) },
    linii, net, vat, gross, avansPct: avPct, avans, avansMod, cant,
    emitent: { nume: me.nume, email: me.email, telefon: String(me.telefon || '') } };
  const vechi = mod ? [] : all.filter(x => x.ofertaNr === String(nr) && (x.stare === 'Emisă' || x.stare === 'De aprobat'));
  // proforma emisă de vânzător pleacă la client doar după aprobarea unui administrator
  const deAprobat = me.rol !== 'admin';
  const incasata = !!mod && mod.stare === 'Încasată'; // după încasare proforma își păstrează starea
  vechi.forEach(x => { x.stare = 'Înlocuită de ' + numar; pfWrite_(x); });
  const sh = tab_(PROF, PFCOLS, 'payload');
  if (mod) { const m = String(mod.pdfLink || '').match(/[-\w]{25,}/); if (m) { try { DriveApp.getFileById(m[0]).setTrashed(true); } catch (e) {} } }
  const row = { _row: mod ? mod._row : sh.getLastRow() + 1, numar, serie: PF_SERIE, nr: nrS, data: P.data, ofertaNr: String(nr), stare: incasata ? 'Încasată' : deAprobat ? 'De aprobat' : 'Emisă', tip,
    cumparator: fin ? fin.nume : P.cump.nume, cui: fin ? fin.cui : P.cump.cui, utilizator: fin ? P.cump.nume : '', vanzator: r.vanzator, emitent: me.nume,
    moneda, totalFaraTVA: net, totalCuTVA: gross, avansPct: tip === 'direct' ? avPct : '', avans: tip === 'leasing' ? '' : avans, pdfLink: '', creat: mod ? mod.creat : nowIso(), payload: JSON.stringify(P) };
  pfWrite_(row);
  if (fin && !leasing_().some(x => x.cui.replace(/\D/g, '') === fin.cui.replace(/\D/g, ''))) tab_(LEASING, LCOLS, false).appendRow([P.fin.nume, P.fin.cui, P.fin.rc, P.fin.adr]);
  const reemis = r.etapa === 'proforma';
  r.proformaNr = numar; r.proformaData = P.data; r.proformaTip = tip; r.proformaAmanata = ''; r.proformaAlerta = '';
  if (!incasata) { r.proformaAprobare = deAprobat ? 'De aprobat' : ''; r.proformaAprobataLa = deAprobat ? '' : nowIso(); }
  if (!reemis && !mod) { r.etapa = 'proforma'; r.status = ET.proforma.l; r.etapaLa = nowIso(); }
  r.actualizat = nowIso(); writeRow_(g.sh, r);
  hist_(nr, mod ? r.etapa : 'proforma', me.nume, (mod ? 'Proformă modificată ' : reemis ? 'Proformă reemisă ' : 'Proformă emisă ') + numar + (vechi.length ? ' (înlocuiește ' + vechi.map(x => x.numar).join(', ') + ')' : '') +
    (fin ? ' · leasing ' + fin.nume : '') + (tip === 'rezervare' ? ' · rezervare ' + bani_(gross, moneda) + ' cu TVA' : ' · total ' + bani_(gross, moneda) + ' cu TVA' + (avans ? ' · avans ' + (avansMod === 'suma' ? '' : avPct + '% ') + bani_(avans, moneda) : '')) + (cant > 1 ? ' · ' + cant + ' unități' : '') + (P.curs ? ' · curs ' + P.curs : ''));
  return { proforma: P, etapa: r.etapa, stare: row.stare };
}
// PDF-ul proformei (generat în aplicație) se salvează în Drive și pleacă pe e-mail la conducere
function proformaPdf_(me, numar, b64, name, modificat) {
  const p = proformeAll_().find(x => x.numar === numar); if (!p) throw new Error('Proforma ' + numar + ' nu există');
  const r = getRow_(p.ofertaNr).r;
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Nu ai acces la această proformă');
  if (!b64) throw new Error('Lipsește PDF-ul');
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), 'application/pdf', String(name || ('Proforma ' + numar + '.pdf')).replace(/[\\/:*?"<>|]/g, '-'));
  const prima = !p.pdfLink || !!modificat;
  p.pdfLink = folder_().createFile(blob).getUrl(); pfWrite_(p);
  if (prima) {
    const P = JSON.parse(p.payload || '{}'); const deAp = p.stare === 'De aprobat';
    const html = (deAp ? '<p style="background:#fff3d6;padding:8px 10px;border-radius:6px"><b>Proforma așteaptă aprobarea ta.</b> Vânzătorul o poate trimite clientului doar după ce un administrator o aprobă: aplicație → Arhivă → oferta → Etape → „Aprobă proforma” sau „Respinge proforma”.</p>' : '') +
      '<p><b>' + esc_(me.nume) + '</b> a ' + (modificat ? 'modificat' : 'emis') + ' proforma <b>' + esc_(numar) + '</b> către <b>' + esc_(p.tip === 'leasing' ? p.cumparator : r.client) + '</b>' + (p.tip === 'leasing' ? ' pentru leasing (finanțator ' + esc_(p.cumparator) + ', utilizator ' + esc_(p.utilizator) + ')' : '') + '.</p>' +
      '<p>' + (p.tip === 'rezervare' ? 'Proformă de rezervare: <b>' + bani_(p.totalCuTVA, P.moneda) + '</b> cu TVA' : 'Total ' + bani_(p.totalCuTVA, P.moneda) + ' cu TVA' + (P.cant > 1 ? ' · <b>' + P.cant + ' unități</b>' : '') + (P.avans ? ' · avans ' + (P.avansMod === 'suma' ? '' : P.avansPct + '% ') + '= <b>' + bani_(P.avans, P.moneda) + '</b>' : '')) + '.</p>' + rez_(r) + '<p><a href="' + p.pdfLink + '">Vezi PDF-ul proformei în Drive</a></p>';
    const opt = { htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html + '</div>', name: SENDER }; // fără PDF atașat
    if (r.emailVanzator) opt.replyTo = r.emailVanzator;
    try { MailApp.sendEmail(OFERTA_NOUA_CATRE, (deAp ? 'De aprobat: proformă ' : modificat ? 'Proformă modificată ' : 'Proformă emisă ') + numar + ' – ' + r.vanzator + ' – ' + r.client, html.replace(/<[^>]+>/g, ' '), opt); } catch (e) { Logger.log(e); }
  }
  return { pdfLink: p.pdfLink, emailTrimis: prima };
}
/**
 * Șterge o proformă (doar administrator; ex. proformă de test sau greșită). Rândul dispare din „Proforme”, PDF-ul merge în coș.
 * Dacă era proforma curentă a ofertei: revine proforma pe care a înlocuit-o, iar dacă nu există, oferta revine la „Ofertată”.
 * O proformă cu avansul încasat nu se șterge. În Istoric rămâne o notă.
 */
function proformaSterge_(me, numar, motiv) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii pot șterge proforme');
  const all = proformeAll_(); const p = all.find(x => x.numar === numar);
  if (!p) throw new Error('Proforma ' + numar + ' nu există');
  if (p.stare === 'Încasată') throw new Error('Proforma ' + numar + ' are avansul încasat și nu se mai poate șterge');
  const g = getRow_(p.ofertaNr); const r = g.r;
  const curenta = r.proformaNr === numar;
  if (curenta && r.etapa !== 'proforma') throw new Error('Oferta a trecut în etapa „' + ET[r.etapa].l + '” – proforma nu se mai poate șterge');
  const m = String(p.pdfLink || '').match(/[-\w]{25,}/);
  if (m) { try { DriveApp.getFileById(m[0]).setTrashed(true); } catch (e) {} }
  tab_(PROF, PFCOLS, 'payload').deleteRow(p._row);
  let det = 'Proformă ' + numar + ' ștearsă' + (str_(motiv) ? ' · ' + str_(motiv, 300) : '');
  if (curenta) {
    const prev = all.filter(x => x.ofertaNr === p.ofertaNr && x.stare === 'Înlocuită de ' + numar).sort((a, b) => String(b.nr).localeCompare(String(a.nr)))[0];
    if (prev) {
      prev.stare = 'Emisă'; prev._row = prev._row > p._row ? prev._row - 1 : prev._row; pfWrite_(prev);
      r.proformaNr = prev.numar; r.proformaData = prev.data; r.proformaTip = prev.tip;
      r.proformaAprobare = prev.stare === 'De aprobat' ? 'De aprobat' : ''; r.proformaAprobataLa = prev.stare === 'De aprobat' ? '' : (r.proformaAprobataLa || nowIso()); det += ' · proforma curentă redevine ' + prev.numar;
    } else {
      r.proformaNr = ''; r.proformaData = ''; r.proformaTip = ''; r.proformaAmanata = ''; r.proformaAlerta = ''; r.proformaAprobare = ''; r.proformaAprobataLa = '';
      r.etapa = 'ofertata'; r.status = ET.ofertata.l; r.etapaLa = nowIso(); det += ' · oferta revine la „' + ET.ofertata.l + '”';
    }
    r.actualizat = nowIso(); writeRow_(g.sh, r);
  }
  hist_(p.ofertaNr, r.etapa, me.nume, det);
  return { etapa: r.etapa };
}
// Proformă neîncasată: vânzătorul spune ce s-a întâmplat. „timp” = alerta revine peste 3 zile lucrătoare.
function proformaStinge_(me, nr, motiv, nota) {
  const g = getRow_(nr); const r = g.r;
  if (r.etapa !== 'proforma') throw new Error('Oferta nu mai este în etapa „' + ET.proforma.l + '”');
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Doar vânzătorul ofertei sau un administrator');
  nota = str_(nota, 300);
  if (motiv === 'timp') {
    if (r.proformaAprobare && me.rol !== 'admin') throw new Error('Proforma nu este aprobată încă de administrator');
    r.proformaAmanata = nowIso(); r.proformaAlerta = ''; r.actualizat = nowIso(); writeRow_(g.sh, r);
    hist_(nr, 'proforma', me.nume, 'Clientul mai are nevoie de timp' + (nota ? ' · ' + nota : '') + ' – reamintire peste ' + PF_ZILE + ' zile lucrătoare');
    return { etapa: 'proforma' };
  }
  const M = { renuntat: 'Clientul a renunțat', nuraspunde: 'Fără răspuns' }[motiv];
  if (!M) throw new Error('Alege ce s-a întâmplat cu proforma');
  return etapa_(me, nr, 'pierduta', { motiv: M, nota: nota });
}
// Proformă de leasing cu serie: vânzătorul cere alocarea seriei; proforma se emite după ce administratorul o alocă
function cerereSerie_(me, nr) {
  const g = getRow_(nr); const r = g.r;
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Doar vânzătorul ofertei sau un administrator');
  if (['ofertata','negociere'].indexOf(r.etapa) < 0) throw new Error('Din etapa „' + ET[r.etapa].l + '” nu se mai cere alocare de serie');
  r.alocare = 'Cerută'; r.etapa = 'cerere'; r.status = ET.cerere.l; r.etapaLa = nowIso(); r.actualizat = nowIso();
  writeRow_(g.sh, r); hist_(nr, 'cerere', me.nume, 'Cerere alocare serie pentru proforma de leasing (proforma se emite cu serie)');
  notify_('cerere', r, me, 'Proforma de leasing trebuie emisă cu serie (VIN).');
  return { etapa: r.etapa };
}
// Aprobarea proformei emise de vânzător: abia după aprobare vânzătorul o poate descărca și trimite clientului
function pfAprobare_(me, nr, decizie, motiv) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii aprobă proformele');
  const g = getRow_(nr); const r = g.r;
  if (r.etapa !== 'proforma' || r.proformaAprobare !== 'De aprobat') throw new Error('Oferta nu are o proformă care așteaptă aprobare');
  const p = proformeAll_().find(x => x.numar === r.proformaNr);
  if (!p) throw new Error('Proforma ' + r.proformaNr + ' nu există');
  if (decizie === 'aproba') {
    p.stare = 'Emisă'; pfWrite_(p);
    r.proformaAprobare = 'Aprobată de ' + me.nume + ' la ' + fdt_(azi()); r.proformaAprobataLa = nowIso(); r.proformaAlerta = ''; r.actualizat = nowIso();
    writeRow_(g.sh, r); hist_(nr, 'proforma', me.nume, 'Proforma ' + p.numar + ' aprobată pentru trimitere la client');
    let blob = null; const m = String(p.pdfLink || '').match(/[-\w]{25,}/);
    if (m) { try { blob = DriveApp.getFileById(m[0]).getBlob(); } catch (e) {} }
    const html = '<p>' + esc_(me.nume) + ' a aprobat proforma <b>' + esc_(p.numar) + '</b>. O poți trimite clientului' + (blob ? ': PDF-ul este atașat' : '') + '; o găsești și în aplicație (Arhivă → oferta → Etape → Facturi proforme).</p><p>După încasare, apasă în aplicație „Avans încasat”.</p>' + rez_(r);
    if (r.emailVanzator) {
      const opt = { htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html + '<p style="margin-top:18px"><a href="' + APP_URL + '" style="background:#3A4759;color:#fff;padding:9px 14px;border-radius:6px;text-decoration:none">Deschide aplicația de ofertare</a></p></div>', name: SENDER };
      if (blob) opt.attachments = [blob];
      try { MailApp.sendEmail(r.emailVanzator, 'Proformă aprobată ' + p.numar + ' – ' + r.client + ': o poți trimite clientului', html.replace(/<[^>]+>/g, ' '), opt); } catch (e) { Logger.log(e); }
    }
  } else {
    motiv = str_(motiv, 300); if (!motiv) throw new Error('Scrie motivul respingerii');
    p.stare = 'Respinsă – ' + motiv; pfWrite_(p);
    r.proformaAprobare = 'Respinsă de ' + me.nume + ': ' + motiv; r.actualizat = nowIso();
    writeRow_(g.sh, r); hist_(nr, 'proforma', me.nume, 'Proforma ' + p.numar + ' respinsă: ' + motiv);
    mail_(r.emailVanzator, 'Proformă respinsă ' + p.numar + ' – ' + r.client, '<p>' + esc_(me.nume) + ' a respins proforma <b>' + esc_(p.numar) + '</b>. Nu o trimite clientului.</p><p>Motiv: ' + esc_(motiv) + '</p><p>Corectează și apasă în aplicație „Reemite proforma” (Arhivă → oferta → Etape).</p>' + rez_(r));
  }
  return { etapa: r.etapa };
}
function aprobare_(me, nr, decizie, motiv) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii aprobă prețuri');
  const g = getRow_(nr); const r = g.r;
  if (r.etapa !== 'aprobare') throw new Error('Oferta nu așteaptă aprobare de preț');
  const pf = Number(r.pretFinal) || 0;
  if (decizie === 'aproba') {
    r.pretAprobat = pf; r.aprobare = 'Aprobat de ' + me.nume + ' la ' + fdt_(azi());
    r.etapa = 'ofertata'; r.status = ET.ofertata.l; r.etapaLa = nowIso(); r.actualizat = nowIso();
    writeRow_(g.sh, r); hist_(nr, 'ofertata', me.nume, 'Preț aprobat: ' + eur_(pf) + ' (minim agent ' + eur_(r.pretMinim) + ')');
    mail_(r.emailVanzator, 'Preț aprobat – ' + r.client + ' (' + nr + ')', '<p>' + esc_(me.nume) + ' a aprobat prețul vehiculului de <b>' + eur_(pf) + '</b> fără TVA. Poți descărca și trimite oferta clientului din Arhivă → Ofertă.</p>' + rez_(r));
  } else {
    if (!String(motiv || '').trim()) throw new Error('Scrie motivul respingerii');
    r.aprobare = 'Respins de ' + me.nume + ': ' + String(motiv).trim();
    r.etapa = 'respinsa'; r.status = ET.respinsa.l; r.etapaLa = nowIso(); r.actualizat = nowIso();
    writeRow_(g.sh, r); hist_(nr, 'respinsa', me.nume, String(motiv).trim());
    mail_(r.emailVanzator, 'Preț respins – ' + r.client + ' (' + nr + ')', '<p>' + esc_(me.nume) + ' a respins prețul de <b>' + eur_(pf) + '</b> fără TVA (minim agent ' + eur_(r.pretMinim) + ').</p><p>Motiv: ' + esc_(motiv) + '</p><p>Deschide oferta din Arhivă (butonul Ofertă), modifică prețul și salvează din nou.</p>' + rez_(r));
  }
  return { etapa: r.etapa };
}
function trimiteCerereAprobare_(r, blob) {
  const pf = Number(r.pretFinal) || 0, min = Number(r.pretMinim) || 0;
  const html = '<p><b>' + esc_(r.vanzator) + '</b> a emis oferta <b>' + esc_(r.nr) + '</b> către <b>' + esc_(r.client) + '</b> (' + eur_(r.totalCuTVA) + ' cu TVA) și cere aprobarea unui preț sub minimul de agent.</p>' +
    '<table style="border-collapse:collapse"><tr><td style="padding:3px 12px 3px 0;color:#666">Preț vehicul ofertat</td><td><b>' + eur_(pf) + '</b> fără TVA</td></tr>' +
    '<tr><td style="padding:3px 12px 3px 0;color:#666">Preț minim agent</td><td>' + eur_(min) + '</td></tr>' +
    '<tr><td style="padding:3px 12px 3px 0;color:#666">Sub minim cu</td><td><b>' + eur_(min - pf) + '</b></td></tr></table><br>' + rez_(r) +
    (r.pdfLink ? '<p><a href="' + r.pdfLink + '">Vezi PDF-ul ofertei în Drive</a></p>' : '') +
    '<p>Aprobă sau respinge din aplicație: Arhivă → oferta → Etape.</p>';
  const opt = { htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html + '<p><a href="' + APP_URL + '" style="background:#3A4759;color:#fff;padding:9px 14px;border-radius:6px;text-decoration:none">Deschide aplicația</a></p></div>', name: SENDER };
  if (r.emailVanzator) opt.replyTo = r.emailVanzator; // fără PDF atașat
  try { MailApp.sendEmail(OFERTA_NOUA_CATRE, 'Cerere aprobare preț – ' + r.vanzator + ' – ' + r.client, 'Cerere aprobare preț ' + r.nr, opt); } catch (e) { Logger.log(e); }
}
function sterge_(me, nrs) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii pot șterge oferte');
  nrs = (nrs || []).map(String).filter(Boolean); if (!nrs.length) throw new Error('Nicio ofertă selectată');
  const set = {}; nrs.forEach(n => set[n] = true);
  const a = rowsAll_(); const del = a.rows.filter(r => set[String(r.nr)]).sort((x, y) => y._row - x._row);
  let pdf = 0;
  del.forEach(r => {
    const m = String(r.pdfLink || '').match(/[-\w]{25,}/);
    if (m) { try { DriveApp.getFileById(m[0]).setTrashed(true); pdf++; } catch (e) {} }
    a.sh.deleteRow(r._row);
  });
  const hs = tab_(HIST, HCOLS, false); const n = hs.getLastRow();
  if (n > 1) { const v = hs.getRange(2, 2, n - 1, 1).getValues(); for (let i = v.length - 1; i >= 0; i--) if (set[String(v[i][0])]) hs.deleteRow(i + 2); }
  Logger.log(me.nume + ' a șters ofertele: ' + del.map(r => r.nr).join(', '));
  return { sterse: del.length, pdf };
}
/* ---------------- schimbare agent (transfer client) ----------------
   Orice utilizator care vede oferta o mută la alt vânzător, de ex. la cel din zona clientului. Motivul e obligatoriu.
   Noul vânzător devine proprietarul ofertei (o vede, o continuă, primește alertele); fostul vânzător nu o mai vede. */
function agenti_(me) {
  const fixed = Object.keys(ADMINS).map(k => user_(k));
  return fixed.concat(usersAll_().filter(u => u.activ && u.rol !== 'operator')).map(u => ({ user: u.user, nume: u.nume, rol: u.rol }))
    .sort((a, b) => String(a.nume).localeCompare(String(b.nume), 'ro'));
}
function transfer_(me, nr, catre, motiv) {
  const g = getRow_(nr); const r = g.r;
  if (!visible_(me, r)) throw new Error('Nu ai acces la această ofertă');
  if (['finalizata','pierduta','anulata'].indexOf(r.etapa) >= 0) throw new Error('Oferta este închisă („' + ET[r.etapa].l + '”) și nu se mai transferă');
  motiv = str_(motiv, 400); if (motiv.length < 5) throw new Error('Scrie motivul schimbării agentului');
  const nou = user_(catre); if (!nou || nou.rol === 'operator') throw new Error('Alege vânzătorul către care se transferă oferta');
  if (nou.user === r.vanzatorUser) throw new Error('Oferta este deja la ' + nou.nume);
  const vechi = { nume: r.vanzator, email: r.emailVanzator };
  r.vanzator = nou.nume; r.emailVanzator = nou.email; r.vanzatorUser = nou.user; r.actualizat = nowIso();
  writeRow_(g.sh, r);
  proformeAll_().filter(p => p.ofertaNr === String(nr)).forEach(p => { p.vanzator = nou.nume; pfWrite_(p); });
  const det = 'Agent schimbat: ' + (vechi.nume || '–') + ' → ' + nou.nume + ' · motiv: ' + motiv;
  hist_(nr, 'transfer', me.nume, det);
  const cc = [vechi.email, OFERTA_NOUA_CATRE].filter(Boolean).join(',');
  mail_(nou.email, 'Ofertă transferată către tine – ' + r.client + ' (' + nr + ')',
    '<p>' + esc_(me.nume) + ' a transferat către tine oferta <b>' + esc_(nr) + '</b> pentru <b>' + esc_(r.client) + '</b>' + (vechi.nume ? ' (până acum la ' + esc_(vechi.nume) + ')' : '') + '.</p>' +
    '<p>Motiv: ' + esc_(motiv) + '</p><p>De acum oferta este a ta: o găsești în aplicație (Arhivă) și continui tu pașii următori.</p>' + rez_(r), cc);
  return { etapa: r.etapa, vanzator: nou.nume };
}
function comision_(me, nr, d) {
  if (me.rol !== 'admin') throw new Error('Doar administratorii setează comisioane');
  const g = getRow_(nr); const r = g.r;
  const v = String(d.comision == null ? '' : d.comision).replace(',', '.').trim();
  if (v && isNaN(Number(v))) throw new Error('Comision invalid');
  if (d.comisionPlatit && !validDate_(d.comisionPlatit)) throw new Error('Data plății invalidă');
  r.comision = v; r.comisionNota = String(d.comisionNota || '').trim(); r.comisionPlatit = d.comisionPlatit || ''; r.actualizat = nowIso();
  writeRow_(g.sh, r); hist_(nr, 'comision', me.nume, 'Comision ' + (v ? eur_(v) : 'șters') + (r.comisionPlatit ? ' · plătit ' + fdt_(r.comisionPlatit) : ''));
  return {};
}

/* ---------------- utilizatori ---------------- */
function usersPub_() {
  const fixed = Object.keys(ADMINS).map(k => pub_(user_(k)));
  return fixed.concat(usersAll_().map(pub_));
}
function credMail_(u, pass) {
  mail_(u.email, 'Cont Ofertare FOTON – ' + u.nume,
    '<p>Bună ziua, ' + esc_(u.nume) + ',</p><p>Ți-a fost creat contul în aplicația de ofertare <b>Foton by Inter Cargo</b>.</p>' +
    '<table><tr><td style="color:#666;padding-right:12px">Adresă</td><td><a href="' + APP_URL + '">' + APP_URL + '</a></td></tr>' +
    '<tr><td style="color:#666;padding-right:12px">Utilizator</td><td><b>' + esc_(u.user) + '</b></td></tr>' +
    '<tr><td style="color:#666;padding-right:12px">Parolă</td><td><b>' + esc_(pass) + '</b></td></tr></table>' +
    '<p>După prima autentificare îți poți schimba parola din ⚙ Setări.</p>');
}
function userSave_(me, u, trimite) {
  const user = lc_(u.user); const sh = tab_(USERS, UCOLS, false);
  if (!/^[a-z0-9_-]{2,30}$/.test(user)) throw new Error('Utilizator invalid (litere mici, cifre, - sau _)');
  if (ADMINS[user]) throw new Error('Acest utilizator este rezervat');
  if (!String(u.nume || '').trim()) throw new Error('Completează numele');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(u.email || ''))) throw new Error('E-mail invalid');
  const rol = ['vanzator','operator','admin'].indexOf(u.rol) >= 0 ? u.rol : 'vanzator';
  const ex = usersAll_().find(x => x.user === user);
  const res = {};
  if (ex) {
    sh.getRange(ex._row, 2, 1, 5).setValues([[String(u.nume).trim(), String(u.email).trim(), String(u.telefon || '').trim(), rol, u.activ === false ? false : true]]);
  } else {
    const pass = genPass_();
    sh.appendRow([user, String(u.nume).trim(), String(u.email).trim(), String(u.telefon || '').trim(), rol, true, hashParola(user, pass), nowIso()]);
    sh.getRange(sh.getLastRow(), 4).setNumberFormat('@').setValue(String(u.telefon || '').trim());
    res.parola = pass;
    if (trimite) { credMail_({ user, nume: u.nume, email: u.email }, pass); res.trimis = true; }
  }
  return res;
}
function userReset_(me, user, trimite) {
  user = lc_(user); if (ADMINS[user] && user !== me.user) throw new Error('Parola unui administrator fix o schimbă doar el');
  const pass = genPass_();
  if (ADMINS[user]) PROPS.setProperty('PW_' + user, hashParola(user, pass));
  else {
    const ex = usersAll_().find(x => x.user === user); if (!ex) throw new Error('Utilizator inexistent');
    tab_(USERS, UCOLS, false).getRange(ex._row, UCOLS.indexOf('hash') + 1).setValue(hashParola(user, pass));
    PROPS.deleteProperty('PW_' + user);
    if (trimite) credMail_(ex, pass);
  }
  return { parola: pass, trimis: !!trimite };
}
function parola_(me, vechi, noua) {
  if (!checkPass_(me.user, vechi)) throw new Error('Parola actuală este greșită');
  if (String(noua || '').length < 8) throw new Error('Parola nouă trebuie să aibă minim 8 caractere');
  PROPS.setProperty('PW_' + me.user, hashParola(me.user, String(noua)));
  return {};
}
function telefon_(me, tel) {
  tel = String(tel || '').trim();
  if (ADMINS[me.user]) PROPS.setProperty('TEL_' + me.user, tel);
  else { const ex = usersAll_().find(x => x.user === me.user); tab_(USERS, UCOLS, false).getRange(ex._row, UCOLS.indexOf('telefon') + 1).setNumberFormat('@').setValue(tel); }
  return {};
}

/* ---------------- e-mailuri ---------------- */
function mail_(to, subj, html, cc, att) {
  if (!to) return;
  const opt = { htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html +
    '<p style="margin-top:18px"><a href="' + APP_URL + '" style="background:#3A4759;color:#fff;padding:9px 14px;border-radius:6px;text-decoration:none">Deschide aplicația de ofertare</a></p>' +
    '<p style="color:#888;font-size:12px">Inter Cargo Grup · Foton by Inter Cargo</p></div>', name: SENDER };
  if (cc) opt.cc = cc;
  if (att && att.length) opt.attachments = att;
  try { MailApp.sendEmail(to, subj, html.replace(/<[^>]+>/g, ' '), opt); } catch (e) { Logger.log('mail: ' + e); }
}
function rez_(r) {
  const rand = (k, v) => v ? '<tr><td style="padding:3px 12px 3px 0;color:#666">' + k + '</td><td style="padding:3px 0"><b>' + esc_(v) + '</b></td></tr>' : '';
  return '<table style="border-collapse:collapse">' + rand('Nr. ofertă', r.nr) + rand('Vânzător', r.vanzator) + rand('Client', r.client) + rand('Model', r.model) +
    rand('Culoare', r.culoare) + rand(vinsOf_(r).length > 1 ? 'Serii (VIN)' : 'Serie (VIN)', r.vin) + rand('Total cu TVA', eur_(r.totalCuTVA)) + rand('Etapă', ET[r.etapa] ? ET[r.etapa].l : r.status) + '</table>';
}
function notify_(t, r, by, det) {
  const adm = OFERTA_NOUA_CATRE, vz = r.emailVanzator; const cl = r.client || '';
  const L = ET[t].l;
  if (t === 'cerere') mail_(adm, 'Cerere alocare serie – ' + r.vanzator + ' – ' + cl, '<p>Clientul a acceptat oferta. Vânzătorul cere alocarea unei serii din Stoc DBK.' + (det ? ' ' + esc_(det) : '') + '</p><p>Alocă seria: aplicație → Arhivă → oferta → Etape → „Alocă serie”. După alocare, vânzătorul primește e-mail să emită proforma.</p>' + rez_(r));
  else if (t === 'alocata') {
    const m = vinsOf_(r).length > 1, ser = m ? 'Seriile <b>' + esc_(r.vin) + '</b> au fost ' : 'Seria <b>' + esc_(r.vin) + '</b> a fost ', sub = (m ? 'Serii alocate (' + vinsOf_(r).length + ' unități) ' : 'Serie alocată ') + r.vin + ' – ' + cl;
    if (r.etapa === 'proforma') mail_(vz, sub, '<p>' + ser + (m ? 'rezervate' : 'rezervată') + ' pe oferta ta. Dacă finanțatorul sau clientul are nevoie de VIN pe proformă, apasă în aplicație „Reemite proforma”.</p>' + rez_(r));
    else if (avOk_(r)) mail_(vz, sub, '<p>' + ser + (m ? 'alocate' : 'alocată') + ' pe comanda clientului tău.' + (r.etapa === 'alocata' ? ' Comanda merge mai departe spre livrare.' : '') + '</p>' + rez_(r));
    else mail_(vz, sub + ': emite proforma', '<p>' + ser + (m ? 'alocate' : 'alocată') + ' pe oferta ta. Pasul următor: emite factura proformă din aplicație.</p>' + rez_(r));
  }
  // „avans”: e-mailul către contabilitate + administratori îl trimite incMail_()
  else if (['incarcat','acte','pdi','finalizata'].indexOf(t) >= 0) mail_(vz, L + ' – ' + cl + ' (' + r.nr + ')', '<p>Comanda clientului tău a trecut în etapa <b>' + esc_(L) + '</b>.' + (det ? ' ' + esc_(det) : '') + '</p>' + rez_(r));
  else if (t === 'pierduta' || t === 'anulata') {
    if (by.rol === 'admin' && by.user !== r.vanzatorUser) mail_(vz, 'Ofertă ' + L.toLowerCase() + ' – ' + cl + ' (' + r.nr + ')', '<p>' + esc_(det) + '</p>' + rez_(r));
    else mail_(adm, 'Ofertă ' + L.toLowerCase() + ' – ' + r.vanzator + ' – ' + cl, '<p>Motiv: ' + esc_(det) + '</p>' + rez_(r));
  }
}
function trimiteOfertaNoua_(r, blob, catre) { // fără PDF atașat: doar rezumat (PDF-ul rămâne în Drive și în aplicație)
  const subiect = 'Ofertă nouă – ' + (r.vanzator || 'vânzător') + ' – ' + (r.client || 'client') + (r.totalCuTVA ? ' – ' + eur_(r.totalCuTVA) : '');
  const rand = (k, v) => v ? '<tr><td style="padding:3px 12px 3px 0;color:#666">' + k + '</td><td style="padding:3px 0"><b>' + esc_(v) + '</b></td></tr>' : '';
  const html = '<p><b>' + esc_(r.vanzator || 'Un vânzător') + '</b> a emis oferta <b>' + esc_(r.nr) + '</b> către <b>' + esc_(r.client || '–') + '</b>' +
    (r.model ? ' pentru ' + esc_(r.model) : '') + ', în valoare de <b>' + eur_(r.totalCuTVA) + '</b> cu TVA' + (r.totalFaraTVA ? ' (' + eur_(r.totalFaraTVA) + ' fără TVA)' : '') + '.</p>' +
    '<table style="border-collapse:collapse">' + rand('Culoare', r.culoare) + rand('Termen livrare', r.termen) + rand('Valabilă până la', fdt_(r.valabilaPana)) + '</table>' +
    (r.pdfLink ? '<p><a href="' + r.pdfLink + '">Vezi PDF-ul ofertei în Drive</a></p>' : '');
  const opt = { htmlBody: '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' + html + '</div>', name: SENDER };
  if (r.emailVanzator) opt.replyTo = r.emailVanzator;
  MailApp.sendEmail(catre || OFERTA_NOUA_CATRE, subiect, html.replace(/<[^>]+>/g, ' '), opt);
}
/** Test manual: e-mail „Ofertă nouă” de probă doar către primul administrator. */
function testEmailOferta() {
  const blob = Utilities.newBlob('<h1>Ofertă de test</h1>', 'text/html', 'test.html').getAs('application/pdf').setName('Oferta TEST.pdf');
  trimiteOfertaNoua_({ nr: 'ICG-OF-TEST', vanzator: 'Vânzător Test', client: 'Client Test SRL', model: 'FOTON Tunland V9', totalCuTVA: 48400 }, blob, OFERTA_NOUA_CATRE.split(',')[0]);
}

/* ---------------- verificare zilnică (trigger ora 8) ---------------- */
function cheie(nr) { return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(String(nr), TOKEN)).slice(0, 16); }
function zileLucr_(iso) { // zile lucrătoare scurse de la iso până azi
  const a = new Date(iso); if (isNaN(a)) return 0; const b = new Date(); let n = 0; const d = new Date(a);
  d.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0);
  while (d < b) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}
function verificaExpirate() {
  const g = rowsAll_(); const url = ScriptApp.getService().getUrl(); const today = azi();
  const wd = new Date().getDay(); const lucru = wd !== 0 && wd !== 6;
  const cereri = [];
  g.rows.forEach(r => {
    // 1. ofertă expirată fără răspuns → feedback de la vânzător
    if (['ofertata','negociere'].indexOf(r.etapa) >= 0 && r.valabilaPana && String(r.valabilaPana) < today && !r.notificat && r.emailVanzator) {
      const link = url + '?action=feedback&nr=' + encodeURIComponent(r.nr) + '&k=' + cheie(r.nr);
      const html = '<p>Bună ziua, ' + esc_(r.vanzator) + ',</p><p>Oferta <b>' + esc_(r.nr) + '</b> pentru <b>' + esc_(r.client) + '</b> (' + esc_(r.model) + ', ' + eur_(r.totalCuTVA) + ' cu TVA) a expirat pe ' + fdt_(r.valabilaPana) + '.</p>' +
        '<p>Spune-ne ce a răspuns clientul: a acceptat (urmează proforma), a refuzat (și de ce) sau negocierea continuă.</p>' +
        '<p><a href="' + link + '" style="background:#05C3DE;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Trimite feedback</a></p>';
      mail_(r.emailVanzator, 'Ofertă expirată ' + r.nr + ' – ' + r.client + ': ce a răspuns clientul?', html, ADMIN_EMAILS || null);
      r.notificat = nowIso(); writeRow_(g.sh, r);
    }
    if (!lucru) return;
    const z = zileLucr_(r.etapaLa);
    // 2. ofertă veche: serie alocată, fără proformă după 2 zile lucrătoare
    if (r.etapa === 'alocata' && !avOk_(r) && z >= 2) mail_(r.emailVanzator, 'Reamintire: emite proforma – ' + r.client + ' (' + r.nr + ')',
      '<p>Seria <b>' + esc_(r.vin) + '</b> este alocată de ' + z + ' zile lucrătoare pe oferta ta, dar proforma nu este emisă.</p><p>Emite factura proformă din aplicație (Arhivă → oferta → Etape).</p>' + rez_(r), z >= 4 ? OFERTA_NOUA_CATRE : null);
    // 3. proformă emisă, avans neîncasat după 3 zile lucrătoare (sau 3 zile după „mai are nevoie de timp”). O alertă pe fiecare termen.
    if (r.etapa === 'proforma' && !r.proformaAprobare.toString().match(/^(De aprobat|Respinsă)/)) {
      const ref = String(r.proformaAmanata || r.proformaAprobataLa || r.proformaData || r.etapaLa || '');
      const zp = zileLucr_(ref);
      if (zp >= PF_ZILE && !(r.proformaAlerta && String(r.proformaAlerta) >= ref)) {
        mail_(r.emailVanzator, 'Avans neîncasat – proforma ' + r.proformaNr + ' – ' + r.client,
          '<p>Bună ziua, ' + esc_(r.vanzator) + ',</p><p>Proforma <b>' + esc_(r.proformaNr) + '</b> din ' + fdt_(r.proformaData) + ' pentru <b>' + esc_(r.client) + '</b> nu are avansul încasat de ' + zp + ' zile lucrătoare' + (r.proformaAmanata ? ' (de la ultima amânare, ' + fdt_(r.proformaAmanata) + ')' : '') + '.</p>' +
          '<p>Intră în aplicație (Raport → Proforme neîncasate) și alege ce s-a întâmplat:</p><ul><li><b>Avans încasat</b>: treci suma și data încasării (și, dacă ai, copia OP); contabilitatea primește e-mail să emită factura fiscală;</li><li><b>Clientul mai are nevoie de timp</b>: alerta revine peste ' + PF_ZILE + ' zile lucrătoare;</li><li><b>Clientul a renunțat</b> sau <b>Clientul nu mai răspunde</b>: proforma se anulează și oferta trece la pierdute.</li></ul>' + rez_(r));
        r.proformaAlerta = nowIso(); writeRow_(g.sh, r);
      }
    }
    // 4. de făcut de administrator: avans încasat fără serie, cereri de alocare (oferte vechi), aprobări de preț
    if ((r.etapa === 'cerere' || r.etapa === 'aprobare' || r.etapa === 'avans') && z >= 1) cereri.push(r);
    if (r.etapa === 'proforma' && r.proformaAprobare === 'De aprobat' && zileLucr_(r.proformaData) >= 1) cereri.push(Object.assign({}, r, { _et: 'Proformă de aprobat ' + r.proformaNr }));
  });
  if (cereri.length && lucru) mail_(OFERTA_NOUA_CATRE, 'Cereri în așteptare (alocare serie / aprobare preț / proforme): ' + cereri.length,
    '<p>Aceste oferte așteaptă o decizie de la administrator:</p><ul>' + cereri.map(r => '<li><b>' + esc_(r._et || ET[r.etapa].l) + '</b> · <b>' + esc_(r.nr) + '</b> – ' + esc_(r.vanzator) + ' – ' + esc_(r.client) + ' – ' + esc_(r.model) + ' (' + esc_(r.culoare) + ')</li>').join('') + '</ul>');
}

/* ---------------- agenda clienților (fila „Clienti”) ----------------
 * La fiecare ofertă salvată, datele clientului (firmă/persoană, CUI, Reg. Com., adresă, contact, telefon, e-mail) se salvează
 * sau se actualizează aici, ca la următoarea ofertă vânzătorul să le preia dintr-un click. Cheia: CUI (persoane juridice),
 * altfel numele + telefonul. Vânzătorul vede clienții pe care i-a ofertat el; administratorii pe toți. După CUI exact
 * (doar firme) datele se pot prelua indiferent cine a ofertat.
 */
const CLIENTI = 'Clienti';
const CCOLS = ['cheie','tip','nume','cui','regCom','adresa','persoana','telefon','email','useri','ultimaOferta','actualizat'];
function clientCheie_(c) {
  const cui = String(c.cui || '').replace(/\D/g, ''), tel = String(c.telefon || '').replace(/\D/g, '').slice(-9);
  if (c.tip !== 'pf' && cui.length >= 4) return 'CUI:' + cui;
  const n = normNume_(c.nume); return n.length >= 3 ? 'N:' + n + '|' + tel : '';
}
function clientiTab_() {
  const sh = tab_(CLIENTI, CCOLS, 'cheie');
  if (sh.getLastRow() < 2 && !PROPS.getProperty('CLIENTI_SEED')) { // prima dată: agenda se completează din ofertele existente
    PROPS.setProperty('CLIENTI_SEED', nowIso());
    const map = {}, ord = [];
    rowsAll_().rows.sort((a, b) => String(a.data).localeCompare(String(b.data))).forEach(o => {
      const c = clientDin_(o); if (!c) return;
      if (!map[c.cheie]) { map[c.cheie] = { cheie: c.cheie, useri: '' }; ord.push(c.cheie); } clientMerge_(map[c.cheie], c);
    });
    if (ord.length) sh.getRange(2, 1, ord.length, CCOLS.length).setNumberFormat('@').setValues(ord.map(k => CCOLS.map(x => map[k][x] == null ? '' : map[k][x])));
  }
  return sh;
}
function clientDin_(o) {
  let p = {}; try { p = JSON.parse(o.payload || '{}'); } catch (e) {}
  const f = p.f || {};
  const c = { tip: p.ctype === 'pf' ? 'pf' : 'pj', nume: str_(o.client, 200), cui: str_(o.cui, 40), regCom: str_(f.cReg, 60), adresa: str_(f.cAdr, 300),
    persoana: str_(f.cPers, 120), telefon: str_(o.telefon, 60), email: str_(o.email, 120), user: o.vanzatorUser || '', nr: o.nr, la: o.actualizat || nowIso() };
  if (!c.nume) return null; c.cheie = clientCheie_(c); return c.cheie ? c : null;
}
// datele noi completate le înlocuiesc pe cele vechi; câmpurile lăsate goale nu șterg ce era salvat
function clientMerge_(t, c) {
  ['tip','nume','cui','regCom','adresa','persoana','telefon','email'].forEach(k => { if (c[k]) t[k] = c[k]; });
  const u = String(t.useri || '').split(',').filter(Boolean); if (c.user && u.indexOf(c.user) < 0) u.push(c.user);
  t.useri = u.join(','); t.ultimaOferta = c.nr; t.actualizat = c.la;
}
function clientiAll_() {
  const sh = clientiTab_(); const n = sh.getLastRow(); if (n < 2) return { sh, rows: [] };
  return { sh, rows: sh.getRange(2, 1, n - 1, CCOLS.length).getValues().map((v, i) => { const o = { _row: i + 2 }; CCOLS.forEach((c, j) => o[c] = String(v[j] == null ? '' : v[j])); return o; }).filter(o => o.cheie) };
}
function clientUpsert_(o) {
  const c = clientDin_(o); if (!c) return;
  const a = clientiAll_(); let t = a.rows.find(x => x.cheie === c.cheie);
  if (!t) t = { cheie: c.cheie, useri: '', _row: a.sh.getLastRow() + 1 };
  clientMerge_(t, c);
  a.sh.getRange(t._row, 1, 1, CCOLS.length).setNumberFormat('@').setValues([CCOLS.map(x => t[x] == null ? '' : t[x])]);
}
const clientPub_ = t => ({ tip: t.tip, nume: t.nume, cui: t.cui, regCom: t.regCom, adresa: t.adresa, persoana: t.persoana, telefon: t.telefon, email: t.email, actualizat: t.actualizat });
function clienti_(me) {
  return clientiAll_().rows.filter(t => me.rol === 'admin' || String(t.useri).split(',').indexOf(me.user) >= 0)
    .sort((a, b) => String(b.actualizat).localeCompare(String(a.actualizat))).map(clientPub_);
}
function clientCui_(cui) {
  const k = String(cui || '').replace(/\D/g, ''); if (k.length < 4) return null;
  const t = clientiAll_().rows.find(x => x.cheie === 'CUI:' + k); return t ? clientPub_(t) : null;
}

/* ---------------- încasări raportate de vânzător → factura fiscală din GITS (contabilitate) ----------------
 * Vânzătorul raportează încasarea (avans / integral / rest), cu copia OP opțională. Contabilitatea (FACTURARE_CATRE)
 * primește e-mail cu link unic: emite factura fiscală din GITS și o confirmă pe pagina din link (paginaFactura_ → confirmaFactura).
 * Încasările stau în coloana „incasari” (JSON); tok = cheia link-ului, nu pleacă niciodată spre aplicație.
 */
const INC_TIP = { avans: 'Avans', rezervare: 'Rezervare', integral: 'Valoarea integrală', rest: 'Restul de plată' };
const FACT_TIP = { avans: 'factură de avans', finala: 'factură finală' };
function incList_(r) { try { const a = JSON.parse(r.incasari || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function opFolder_() {
  const id = PROPS.getProperty('OP_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = folder_().createFolder(OP_FOLDER); PROPS.setProperty('OP_FOLDER_ID', f.getId()); return f;
}
// copia OP (poză sau PDF, trimisă din aplicație ca base64) se salvează în Drive; link-ul îl primește contabilitatea
function opSave_(op, r, data) {
  if (!op || !op.b64) return '';
  const mime = String(op.mime || '');
  if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) throw new Error('Copia OP trebuie să fie poză sau PDF');
  const bytes = Utilities.base64Decode(String(op.b64).replace(/^data:[^,]*,/, ''));
  if (bytes.length > 10 * 1024 * 1024) throw new Error('Copia OP este prea mare (maxim 10 MB)');
  const ext = mime === 'application/pdf' ? '.pdf' : mime === 'image/png' ? '.png' : '.jpg';
  const f = opFolder_().createFile(Utilities.newBlob(bytes, mime, ('OP ' + (r.proformaNr || r.nr) + ' ' + data + ' ' + (r.client || '')).replace(/[\\/:*?"<>|]+/g, ' ').trim() + ext));
  try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { Logger.log('OP sharing: ' + e); }
  return f.getUrl();
}
function incAdd_(r, me, x) {
  const tip = INC_TIP[x.tip] ? x.tip : 'avans';
  const e = { id: 'I' + Date.now().toString(36), tip: tip, factTip: (tip === 'integral' || tip === 'rest') ? 'finala' : 'avans',
    suma: num_(x.suma), moneda: x.moneda === 'EUR' ? 'EUR' : 'RON', data: x.data, platitor: str_(x.platitor, 120), nota: str_(x.nota, 300),
    vins: x.vins || [], proforma: r.proformaNr || '', opLink: opSave_(x.op, r, x.data), de: me.nume, la: nowIso(), tok: Utilities.getUuid().replace(/-/g, ''), fact: null, anulat: null };
  const L = incList_(r); L.push(e); r.incasari = JSON.stringify(L); return e;
}
// încasare nouă după primul avans (ex. restul de plată de la client sau de la leasing): oferta rămâne în etapa ei
function incasare_(me, nr, d) {
  const g = getRow_(nr); const r = g.r;
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Încasarea o raportează vânzătorul ofertei');
  const ok = ['avans','incarcat','acte','pdi','finalizata'].indexOf(r.etapa) >= 0 || (r.etapa === 'alocata' && avOk_(r));
  if (!ok) throw new Error('Încasări suplimentare se raportează doar după ce avansul a fost încasat');
  const s = Number(String(d.suma || '').replace(/\s/g, '').replace(',', '.'));
  if (!(s > 0)) throw new Error('Suma încasată trebuie să fie un număr mai mare ca zero');
  if (!validDate_(d.data)) throw new Error('Completează data încasării');
  if (d.data > azi()) throw new Error('Data nu poate fi în viitor');
  if (r.proformaData && d.data < String(r.proformaData).slice(0, 10)) throw new Error('Data încasării nu poate fi înaintea datei proformei (' + fdt_(r.proformaData) + ')');
  // restul de plată la mai multe vehicule: vânzătorul alege seriile plătite, ca să știe contabilitatea ce facturi emite
  const V = vehs_(r), av = d.tip === 'avans', vins = (d.vins || []).map(vehVin_).filter((x, i, a) => a.indexOf(x) === i);
  if (vins.some(x => !V.some(v => v.vin === x))) throw new Error('Seria aleasă nu este pe această ofertă. Reîncarcă pagina.');
  if (!av && unitati_(r) > 1 && !vins.length) throw new Error(V.length ? 'Alege vehiculele pentru care s-a plătit restul' : 'Alocă întâi seriile, apoi raportează restul de plată');
  const e = incAdd_(r, me, { tip: av ? 'avans' : 'rest', vins: av || unitati_(r) === 1 ? [] : vins, suma: s, moneda: d.moneda, data: d.data, platitor: d.platitor, nota: d.nota, op: d.op });
  const L = incList_(r); incInchide_(r, V, L, 'Contabilitate'); r.incasari = JSON.stringify(L); // facturile finale pot fi deja emise
  r.actualizat = nowIso(); writeRow_(g.sh, r);
  hist_(nr, 'incasare', me.nume, INC_TIP[e.tip] + ' încasat ' + fdt_(e.data) + ', suma ' + bani_(e.suma, e.moneda) + (e.platitor ? ', plătit de ' + e.platitor : '') + (e.opLink ? ' · cu copie OP' : '') + (e.vins.length ? ' · pentru ' + e.vins.join(', ') : '') + (e.nota ? ' · ' + e.nota : ''));
  incMail_(r, L.find(x => x.id === e.id), me, r.etapa);
  return {};
}
/* Memento zilnic, la ora 9:00 (zile lucrătoare): încasările raportate într-o zi anterioară, fără factură confirmată,
   se retrimit contabilității până când factura e confirmată sau raportarea e anulată. Un singur memento pe zi. */
function mementoFacturi() {
  const wd = new Date().getDay(); if (wd === 0 || wd === 6) return;
  const today = azi(), zi = s => s ? Utilities.formatDate(new Date(s), 'Europe/Bucharest', 'yyyy-MM-dd') : '';
  const g = rowsAll_();
  g.rows.forEach(r => {
    if (!r.incasari || ['pierduta','anulata'].indexOf(r.etapa) >= 0) return;
    const L = incList_(r); let mod = false;
    L.forEach(e => {
      if (e.anulat || e.fact || !e.la || zi(e.la) >= today || zi(e.mem) >= today) return;
      incMail_(r, e, { nume: r.vanzator }, '', Math.max(1, zileLucr_(e.la))); e.mem = nowIso(); mod = true;
    });
    if (mod) { r.incasari = JSON.stringify(L); writeRow_(g.sh, r); }
  });
  // vehicule livrate, fără factură finală: un memento pe zi pentru fiecare comandă, până are factură fiecare serie
  // (fără „la” = livrat înainte de evidența pe vehicul: facturile au fost emise atunci, nu se trimite memento)
  g.rows.forEach(r => {
    if (!avOk_(r) || ['pierduta','anulata'].indexOf(r.etapa) >= 0) return;
    const V = vehs_(r), f = vehDeFacturat_(r, V).filter(v => v.liv.la && zi(v.liv.la) < today && zi(v.mem) < today); if (!f.length) return;
    vehMail_(r, V, f, 1); f.forEach(v => { v.mem = nowIso(); }); setVins_(r, V); writeRow_(g.sh, r);
  });
}
// vânzătorul (sau administratorul) anulează o raportare greșită, doar cât contabilitatea nu a confirmat factura
function incAnuleaza_(me, nr, id, motiv) {
  motiv = str_(motiv, 300); if (motiv.length < 3) throw new Error('Scrie motivul anulării');
  const g = getRow_(nr); const r = g.r; const L = incList_(r); const e = L.find(x => x.id === id);
  if (!e || e.anulat) throw new Error('Încasarea nu există sau este deja anulată');
  if (!(me.rol === 'admin' || owner_(me, r))) throw new Error('Doar vânzătorul ofertei sau un administrator poate anula raportarea');
  if (e.fact) throw new Error('Contabilitatea a emis deja factura fiscală ' + e.fact.nr + ' – raportarea nu se mai poate anula din aplicație');
  if ((e.facturi || []).length) throw new Error('Contabilitatea a emis deja ' + e.facturi.join(', ') + ' – raportarea nu se mai poate anula din aplicație');
  const act = L.filter(x => !x.anulat); let det = '';
  if (act[0] && act[0].id === id) { // primul avans: oferta revine la „Proformă emisă”
    if (act.length > 1) throw new Error('Anulează întâi încasările raportate după acesta');
    if (vehs_(r).some(v => v.inc || v.fact)) throw new Error('Unele vehicule sunt deja încărcate sau facturate – cere unui administrator să corecteze');
    if (['avans','alocata'].indexOf(r.etapa) < 0) throw new Error('Comanda a trecut în etapa „' + ET[r.etapa].l + '” – cere unui administrator să corecteze');
    if (r.facturaAvansNr) throw new Error('Factura fiscală de avans ' + r.facturaAvansNr + ' este deja trecută – cere unui administrator să corecteze');
    r.dataIncasare = ''; r.sumaAvans = ''; r.monedaAvans = ''; r.tipPlata = '';
    r.etapa = 'proforma'; r.status = ET.proforma.l; r.etapaLa = nowIso(); r.proformaAlerta = '';
    proformeAll_().filter(p => p.numar === r.proformaNr && p.stare === 'Încasată').forEach(p => { p.stare = 'Emisă'; pfWrite_(p); });
    det = ' · oferta revine la „' + ET.proforma.l + '”';
  }
  e.anulat = { de: me.nume, la: nowIso(), motiv: motiv }; r.incasari = JSON.stringify(L); r.actualizat = nowIso();
  writeRow_(g.sh, r);
  hist_(nr, 'incasare', me.nume, 'Raportare anulată: ' + INC_TIP[e.tip] + ' ' + bani_(e.suma, e.moneda) + ' din ' + fdt_(e.data) + ' · motiv: ' + motiv + det);
  mail_(FACTURARE_CATRE, 'ANULAT – nu emiteți factura: ' + INC_TIP[e.tip].toLowerCase() + ' proforma ' + (e.proforma || r.proformaNr) + ' – ' + r.client,
    '<p><b>' + esc_(me.nume) + '</b> a anulat raportarea încasării de <b>' + esc_(bani_(e.suma, e.moneda)) + '</b> din ' + fdt_(e.data) + ' pentru proforma <b>' + esc_(e.proforma || r.proformaNr) + '</b>.</p>' +
    '<p style="background:#fde8e8;padding:8px 10px;border-radius:6px"><b>Nu emiteți factura fiscală pentru această încasare.</b> Dacă ați emis-o deja, anunțați-l pe Florin.</p><p>Motiv: ' + esc_(motiv) + '</p>' + rez_(r),
    [FACTURARE_CC, r.emailVanzator].filter(Boolean).join(','));
  return { etapa: r.etapa };
}
function incLink_(r, e) {
  let u = ''; try { u = ScriptApp.getService().getUrl(); } catch (x) {}
  return u + '?action=factura&nr=' + encodeURIComponent(r.nr) + '&id=' + encodeURIComponent(e.id) + '&k=' + e.tok;
}
// e-mailul către contabilitate (și administratori): ce s-a încasat, link spre OP, butonul de confirmare a facturii din GITS
function incMail_(r, e, me, etapa, memZile) {
  const p = proformeAll_().find(x => x.numar === (e.proforma || r.proformaNr)) || {};
  const leas = p.tip === 'leasing';
  let P = {}; try { P = JSON.parse(p.payload || '{}'); } catch (x) {}
  const cant = Math.max(1, parseInt(P.cant, 10) || 1), U = unitati_(r), nV = vinsOf_(r).length;
  const V = vehs_(r), A = incVeh_(V, e), fin = e.factTip === 'finala', lips = fin ? A.filter(v => !v.fact) : [], multi = Math.max(cant, U) > 1;
  const pf = pfFisier_(p); // proforma: atașată la e-mail + link de vizualizare
  const ce = { avans: 'a încasat avansul', rezervare: 'a încasat rezervarea', integral: 'a încasat valoarea integrală a', rest: 'a încasat restul de plată pentru' }[e.tip];
  const zl = n => n === 1 ? '1 zi lucrătoare' : n + ' zile lucrătoare';
  const subj = (memZile ? 'MEMENTO (' + zl(memZile) + '): ' : '') + '[' + { avans: 'Avans încasat', rezervare: 'Rezervare încasată', integral: 'Încasare integrală', rest: 'Rest de plată încasat' }[e.tip] + '] Proforma ' + (e.proforma || r.proformaNr) + ' – ' + (leas ? p.cumparator : r.client) + ' – ' + bani_(e.suma, e.moneda);
  const rand = (k, v) => v ? '<tr><td style="padding:3px 12px 3px 0;color:#666">' + k + '</td><td style="padding:3px 0"><b>' + v + '</b></td></tr>' : '';
  const tab = '<table style="border-collapse:collapse">' + rand('Vânzător', esc_(r.vanzator)) + rand('Proformă', esc_(e.proforma || r.proformaNr) + (r.proformaData ? ' din ' + fdt_(r.proformaData) : '') + (leas ? ' (leasing)' : '')) +
    rand(leas ? 'Cumpărător (finanțator)' : 'Client', esc_(leas ? p.cumparator : r.client)) + rand(leas ? 'Utilizator' : '', leas ? esc_(r.client) : '') +
    rand('Total proformă cu TVA', p.totalCuTVA ? esc_(bani_(p.totalCuTVA, p.moneda)) : '') + rand('Număr unități', cant > 1 || U > 1 ? String(Math.max(cant, U)) : '') + rand('Suma încasată', esc_(bani_(e.suma, e.moneda))) + rand('Data încasării', fdt_(e.data)) +
    rand('Plătitor', esc_(e.platitor)) + rand('Model', esc_(r.model) + (r.culoare ? ' · ' + esc_(r.culoare) : '')) + rand(nV > 1 ? 'Serii (VIN)' : 'Serie (VIN)', esc_(r.vin)) + rand('Nr. ofertă', esc_(r.nr)) + rand('Notă vânzător', esc_(e.nota)) + '</table>';
  const html = (memZile ? '<p style="background:#fde8e8;padding:8px 10px;border-radius:6px"><b>Memento:</b> încasarea de mai jos a fost raportată pe ' + fdt_(String(e.la).slice(0, 10)) + ', acum ' + zl(memZile) + ', și factura fiscală nu este încă confirmată. Dacă ați emis-o deja, apăsați butonul și treceți numărul facturii.</p>' : '') +
    '<p><b>' + esc_(me.nume) + '</b> ' + ce + ' ' + (e.tip === 'avans' || e.tip === 'rezervare' ? 'pentru ' : '') + 'factura proformă <b>' + esc_(e.proforma || r.proformaNr) + '</b>: <b>' + esc_(bani_(e.suma, e.moneda)) + '</b>.</p>' + tab +
    '<p>' + (pf.link ? '<a href="' + pf.link + '">Vezi factura proformă ' + esc_(p.numar || '') + '</a>' + (pf.blob ? ' (este și atașată la acest e-mail)' : '') : 'PDF-ul proformei nu este încă salvat în aplicație.') + '</p>' +
    '<p>' + (e.opLink ? '<a href="' + e.opLink + '">Vezi copia OP (dovada plății)</a>' : 'Vânzătorul nu a atașat copia OP – verificați încasarea în extrasul de cont.') + '</p>' +
    (fin && multi && V.length ? '<p style="margin-bottom:0"><b>Vehiculele plătite:</b></p>' + vehTabel_(V, A) : '') +
    (e.fact ? '<p style="background:#e3f2ea;padding:8px 10px;border-radius:6px">Facturile finale pentru aceste vehicule sunt deja emise (' + esc_(e.fact.nr) + '). Nu este nevoie de altă factură.</p>' :
    '<p style="background:#fff3d6;padding:8px 10px;border-radius:6px"><b>Acțiune contabilitate:</b> emiteți din GITS <b>' + (fin && multi ? 'câte o factură finală pentru fiecare serie de șasiu' + (lips.length ? ' – lipsesc ' + lips.length + ': ' + lips.map(v => esc_(v.vin)).join(', ') : '') : FACT_TIP[e.factTip]) + '</b>' + (e.factTip === 'finala' ? ' (sau factura de avans, dacă nu se poate încă factura finală)' : '') + ', apoi apăsați butonul de mai jos și <b>încărcați PDF-ul facturii</b>' + (multi ? ' (un PDF cu toate facturile sau mai multe PDF-uri)' : '') + ' – numărul, data și seria se citesc automat din factură. Vânzătorul primește factura automat.</p>' +
    '<p><a href="' + incLink_(r, e) + '" style="background:#05C3DE;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Încarcă factura fiscală (PDF din GITS)</a></p>') +
    (etapa === 'avans' ? '<p style="color:#555">Pentru administratori: alocați ' + (U > 1 ? U + ' serii (' + nV + ' alocate până acum)' : 'o serie') + ' din Stoc DBK (aplicație → Arhivă → oferta → Etape).</p>' : etapa === 'alocata' && e.tip !== 'rest' ? '<p style="color:#555">Seria ' + esc_(r.vin) + ' era deja alocată – comanda merge spre livrare.</p>' : '');
  mail_(FACTURARE_CATRE, subj, html, FACTURARE_CC, pf.blob ? [pf.blob] : null);
}
// PDF-ul proformei din Drive: link vizibil pentru oricine are link-ul (contabilitatea e pe alt domeniu) + fișierul, pentru atașare
function pfFisier_(p) {
  const o = { link: p && p.pdfLink || '', blob: null };
  const id = (String(o.link).match(/[-\w]{25,}/) || [])[0]; if (!id) return o;
  try { const f = DriveApp.getFileById(id); try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { Logger.log('proforma sharing: ' + e); } o.blob = f.getBlob(); } catch (e) { Logger.log('proforma pdf: ' + e); }
  return o;
}
function incGet_(p) {
  let g; try { g = getRow_(p.nr); } catch (x) { return { err: 'Oferta nu există.' }; }
  const L = incList_(g.r);
  if (p.id === 'final') return p.k && p.k === sign_('factura-finala:' + g.r.nr) ? { g, L, e: null } : { err: 'Link invalid sau expirat.' };
  const e = L.find(x => x.id === p.id);
  if (!e || !p.k || e.tok !== p.k) return { err: 'Link invalid sau expirat.' };
  return { g, L, e };
}
// Pagina din link-ul de e-mail: contabilitatea încarcă PDF-ul facturii din GITS; numărul, data, totalul și cumpărătorul se citesc din PDF (pdf.js, în browser)
function paginaFactura_(p) {
  const x = incGet_(p); const wrap = h => HtmlService.createHtmlOutput('<div style="font-family:Arial,sans-serif;max-width:560px;margin:20px auto;padding:0 14px;color:#222">' + h + '</div>').setTitle('Factură fiscală – încasare').addMetaTag('viewport', 'width=device-width, initial-scale=1');
  if (x.err) return wrap('<p>' + esc_(x.err) + '</p>');
  const r = x.g.r, e = x.e, V = vehs_(r);
  const pf = proformeAll_().find(q => q.numar === (e && e.proforma || r.proformaNr)) || {};
  const cump = pf.tip === 'leasing' ? pf.cumparator : r.client;
  const sum = '<h2 style="color:#3A4759;margin-bottom:4px">' + (e ? 'Factură fiscală pentru proforma ' + esc_(e.proforma || r.proformaNr) : 'Facturi finale – ' + esc_(r.proformaNr || r.nr)) + '</h2><p style="margin-top:0">' + esc_(cump) + ' · ' + esc_(r.model) + ' · vânzător ' + esc_(r.vanzator) +
    (e ? '<br>' + INC_TIP[e.tip] + ' încasat: <b>' + esc_(bani_(e.suma, e.moneda)) + '</b> la ' + fdt_(e.data) + (e.platitor ? ', plătit de ' + esc_(e.platitor) : '') + (e.opLink ? ' · <a href="' + e.opLink + '" target="_blank">copia OP</a>' : '') : '') + (pf.pdfLink ? ' · <a href="' + pf.pdfLink + '" target="_blank">proforma</a>' : '') + '</p>';
  if (e && e.anulat) return wrap(sum + '<p style="background:#fde8e8;padding:10px;border-radius:6px">Raportarea a fost <b>anulată</b> de ' + esc_(e.anulat.de) + ' (' + esc_(e.anulat.motiv) + '). Nu emiteți factura.</p>');
  if (e && e.fact) return wrap(sum + '<p style="background:#e3f2ea;padding:10px;border-radius:6px">Factura a fost deja confirmată: <b>' + esc_(FACT_TIP[e.fact.tip]) + ' ' + esc_(e.fact.nr) + '</b> din ' + fdt_(e.fact.data) + ' (' + esc_(e.fact.de) + ')' + (e.fact.pdf ? ' · <a href="' + e.fact.pdf + '" target="_blank">vezi factura</a>' : '') + '.</p>');
  if (!e && V.length && V.every(v => v.fact)) return wrap(sum + '<p style="background:#e3f2ea;padding:10px;border-radius:6px">Toate vehiculele au factură finală.</p>' + vehTabel_(V));
  const A = e ? incVeh_(V, e) : V, tipDef = e ? e.factTip : 'finala';
  const ctx = { nr: r.nr, id: e ? e.id : 'final', k: p.k, suma: e ? Number(e.suma) || 0 : 0, moneda: e ? e.moneda : '', cump: cump || '', cui: pf.tip === 'leasing' ? String(pf.cui || '') : String(r.cui || ''), azi: azi(),
    tip: tipDef, faraInc: !e, unitati: unitati_(r), vins: V.map(v => ({ vin: v.vin, fact: v.fact ? v.fact.nr : '', cerut: A.indexOf(v) >= 0 })) };
  return wrap(sum + (V.length > 1 || (V.length && tipDef === 'finala') ? '<p style="margin-bottom:0"><b>' + (tipDef === 'finala' ? 'Vehicule de facturat (câte o factură finală pentru fiecare serie)' : 'Vehiculele comenzii') + '</b></p>' + vehTabel_(V, A) : '') +
    '<form id="f">' +
    '<div style="background:#eef7fb;border:1px solid #b9e3f0;padding:12px;border-radius:8px"><b style="font-size:16px">1. Încarcă facturile fiscale (PDF din GITS)</b>' +
    '<p style="margin:6px 0;color:#555">Poți încărca un PDF cu mai multe facturi sau mai multe PDF-uri odată. Numărul, data, totalul și seria de șasiu se citesc automat. Tu doar verifici și confirmi.</p>' +
    '<input type="file" id="pdf" accept="application/pdf,.pdf" multiple style="font-size:15px;width:100%">' +
    '<div id="cit" style="margin-top:8px"></div></div>' +
    '<p style="margin-top:16px;margin-bottom:0"><b>2. Verifică datele facturilor</b></p><div id="fl"></div>' +
    '<p><button type="button" id="plus" style="background:#fff;color:#3A4759;border:1px solid #3A4759;padding:8px 12px;border-radius:6px;font-size:14px">+ Adaugă o factură manual</button></p>' +
    '<p><b>Numele tău</b> (opțional)<br><input name="de" placeholder="ex. Adina Cebuc" style="width:100%;padding:9px;font-size:15px;box-sizing:border-box;margin-top:4px"></p>' +
    '<button id="btn" style="background:#3A4759;color:#fff;border:0;padding:12px 18px;border-radius:6px;font-size:15px">Confirmă facturile</button></form>' +
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>' +
    '<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"></script>' +
    '<script>var CTX=' + JSON.stringify(ctx).replace(/</g, '\\u003c') + ';' + FACT_JS + '</script>');
}
// citirea facturilor GITS din PDF (rulează în pagina contabilității) + trimiterea confirmării.
// Un PDF poate avea mai multe facturi (câte una pe pagină); o pagină fără număr sau cu același număr continuă factura dinainte.
const FACT_JS = String.raw`
var FIS=[],FL=[];
function el(x){return document.getElementById(x)}
function h(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;')}
function pad(x){x=String(x);return x.length<2?'0'+x:x}
function nr(s){s=String(s||'').replace(/\s/g,'');if(/,\d{1,2}$/.test(s))s=s.replace(/\./g,'').replace(',','.');else s=s.replace(/,/g,'');return parseFloat(s)}
function bani(v,m){return (v||0).toLocaleString('ro-RO',{minimumFractionDigits:2,maximumFractionDigits:2})+(m==='EUR'?' €':' lei')}
function norm(s){return String(s||'').toUpperCase().replace(/S\.?\s*R\.?\s*L\.?|S\.?\s*A\.?\b|[^A-Z0-9]/g,'')}
async function paginiPdf(buf){var pdf=await pdfjsLib.getDocument({data:buf}).promise,P=[];
 for(var i=1;i<=pdf.numPages;i++){var pg=await pdf.getPage(i),tc=await pg.getTextContent(),R={},L=[];
  tc.items.forEach(function(it){var y=Math.round(it.transform[5]/3);(R[y]=R[y]||[]).push(it)});
  Object.keys(R).sort(function(a,b){return b-a}).forEach(function(y){L.push(R[y].sort(function(a,b){return a.transform[4]-b.transform[4]}).map(function(it){return it.str}).join(' ').replace(/\s+/g,' ').trim())});
  P.push(L.join('\n'))}
 return P}
function numarDin(t){var m=t.match(/Num[aă]r\s*(?:factur[aă])?\s*:?\s*([A-Z]{1,10}[ \-\/]*\d{2,})/i)||t.match(/Factur[aă][^\n]{0,40}?\bnr\.?\s*:?\s*([A-Z]{0,10}[ \-\/]*\d{2,})/i)||t.match(/Seria\s*:?\s*([A-Z]{1,10})\s*nr\.?\s*:?\s*(\d{2,})/i);
 return m?(m[2]?m[1]+' '+m[2]:m[1]).replace(/\s+/g,' ').trim().toUpperCase():''}
function facturiDin(P){var G=[];P.forEach(function(t){var n=numarDin(t),u=G[G.length-1];if(u&&(!n||n===u.n))u.t+='\n'+t;else G.push({n:n,t:t})});return G.map(function(g){return citeste(g.t)})}
function citeste(t){var o={numar:numarDin(t)},m;
 m=t.match(/\bData(?:\s+factur[iă]i|\s+emiterii)?\s*:?\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/i);if(m)o.data=m[3]+'-'+pad(m[2])+'-'+pad(m[1]);
 m=t.match(/Total\s+(?:factur[aă]|de\s+plat[aă])\s*:?\s*([\d.,\s]+?)\s*(RON|LEI|EUR)/i);if(m){o.total=nr(m[1]);o.moneda=/EUR/i.test(m[2])?'EUR':'RON'}
 m=t.match(/Cump[aă]r[aă]tor\s*:\s*([^\n]+)/i);if(m)o.cump=m[1].trim();
 m=t.match(/CIF\/CNP\s*:?\s*(RO)?\s*(\d{2,10})/i);if(m)o.cui=m[2];
 m=t.match(/\b(?:BUC|BUCATI|BUC\.|UM|PCS|SET)\s+(\d{1,3})(?:[.,]0+)?\s/i);if(m)o.cant=parseInt(m[1],10);
 m=t.match(/[IÎ]ntocmit\s+de\s*:\s*([^\n*]+)/i);if(m)o.de=m[1].trim();
 var U=t.toUpperCase(),S=U.replace(/\s/g,''),K=CTX.vins.filter(function(v){return S.indexOf(v.vin)>=0}).map(function(v){return v.vin});
 if(!K.length)K=(U.match(/\b[A-HJ-NPR-Z0-9]{17}\b/g)||[]).filter(function(x,i,a){return /[A-Z]/.test(x)&&/\d{4}$/.test(x)&&a.indexOf(x)===i});
 o.vins=K;o.avans=/\bavans/i.test(t.replace(/Cump[aă]r[aă]tor[^\n]*/i,''));return o}
function avert(o){var w=[],cuiC=String(CTX.cui||'').replace(/\D/g,'');
 if(!o.numar)w.push('Nu am găsit numărul facturii în PDF – scrie-l mai jos.');
 if(!o.data)w.push('Nu am găsit data facturii – verific-o mai jos.');
 if(o.cui&&cuiC&&o.cui!==cuiC)w.push('CIF-ul cumpărătorului din factură ('+o.cui+') nu este cel al clientului din ofertă ('+CTX.cui+').');
 else if(!cuiC&&o.cump&&CTX.cump&&norm(o.cump).indexOf(norm(CTX.cump).slice(0,8))<0&&norm(CTX.cump).indexOf(norm(o.cump).slice(0,8))<0)w.push('Cumpărătorul din factură („'+o.cump+'”) pare altul decât „'+CTX.cump+'”.');
 if(!o.avans&&o.vins.length>1)w.push('Pe factură sunt '+o.vins.length+' serii. Fiecare vehicul trebuie să aibă factura lui.');
 if(!o.avans&&o.vins.length===1&&!CTX.vins.some(function(v){return v.vin===o.vins[0]}))w.push('Seria '+o.vins[0]+' de pe factură nu este alocată pe această comandă. Verifică sau cere-i lui Florin să aloce seria.');
 var v=CTX.vins.find(function(v){return v.vin===o.vins[0]});if(!o.avans&&v&&v.fact)w.push('Seria '+v.vin+' are deja factura finală '+v.fact+'.');
 return w}
function preia(){[].forEach.call(document.querySelectorAll('[data-i]'),function(d){var F=FL[+d.dataset.i];['tip','numar','data','vin'].forEach(function(n){var x=d.querySelector('[data-n='+n+']');if(x)F[n]=x.value.trim()})})}
function deseneaza(){var st='style="width:100%;padding:9px;font-size:15px;box-sizing:border-box;margin-top:3px"';
 el('fl').innerHTML=FL.map(function(F,i){var o=F.o,fin=F.tip==='finala';
  return '<div data-i="'+i+'" style="border:1px solid #cfd6de;border-radius:8px;padding:10px 12px;margin-top:10px"><div style="display:flex;justify-content:space-between"><b>Factura '+(i+1)+(F.numar?' · '+h(F.numar):'')+'</b>'+(FL.length>1?'<a href="#" data-x="'+i+'" style="color:#b00">scoate</a>':'')+'</div>'+
  (o?'<div style="color:#1d6b43;margin-top:4px">✓ Citit din '+h(FIS[F.fis].name)+(o.total?' · total <b>'+bani(o.total,o.moneda)+'</b>':'')+(o.cant>1?' · '+o.cant+' unități':'')+'</div>':'')+
  (F.w||[]).map(function(x){return '<p style="background:#fff3d6;padding:8px 10px;border-radius:6px;margin:6px 0">⚠ '+h(x)+'</p>'}).join('')+
  '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:8px 12px;margin-top:6px"><label>Tipul<select data-n="tip" '+st+'>'+(CTX.faraInc?'':'<option value="avans"'+(fin?'':' selected')+'>Factură de avans</option>')+'<option value="finala"'+(fin?' selected':'')+'>Factură finală</option></select></label>'+
  '<label>Numărul facturii<input data-n="numar" value="'+h(F.numar)+'" '+st+'></label><label>Data facturii<input data-n="data" type="date" max="'+CTX.azi+'" value="'+h(F.data)+'" '+st+'></label>'+
  (fin&&CTX.vins.length?'<label>Seria de șasiu (VIN)<select data-n="vin" '+st+'><option value="">Alege seria…</option>'+CTX.vins.map(function(v){return '<option value="'+v.vin+'"'+(v.vin===F.vin?' selected':'')+(v.fact?' disabled':'')+'>'+v.vin+(v.fact?' (are '+h(v.fact)+')':'')+'</option>'}).join('')+'</select></label>':'')+'</div></div>'}).join('');
 [].forEach.call(document.querySelectorAll('[data-x]'),function(a){a.onclick=function(ev){ev.preventDefault();preia();FL.splice(+a.dataset.x,1);deseneaza()}});
 [].forEach.call(document.querySelectorAll('[data-n=tip]'),function(a){a.onchange=function(){preia();deseneaza()}})}
function goala(){var L=CTX.vins.filter(function(v){return v.cerut&&!v.fact});return {tip:CTX.tip,numar:'',data:CTX.azi,vin:L.length===1?L[0].vin:''}}
el('plus').onclick=function(){preia();FL.push(goala());deseneaza()};
el('pdf').onchange=async function(){var c=el('cit'),fs=[].slice.call(this.files);if(!fs.length)return;FIS=[];FL=[];c.innerHTML='<p style="color:#555">Se citesc facturile…</p>';var er='',tot=0;
 for(var q=0;q<fs.length;q++){var f=fs[q];tot+=f.size;if(f.size>10*1024*1024||tot>25*1024*1024){er+='<p style="color:#b00">'+h(f.name)+' este prea mare (maxim 10 MB pe fișier, 25 MB în total).</p>';continue}
  var buf=await f.arrayBuffer(),b=new Uint8Array(buf),s='';for(var i=0;i<b.length;i+=32768)s+=String.fromCharCode.apply(null,b.subarray(i,i+32768));FIS.push({b64:btoa(s),name:f.name});
  try{facturiDin(await paginiPdf(buf.slice(0))).forEach(function(o){if(o.de&&!el('f').de.value)el('f').de.value=o.de;
    var v=CTX.vins.find(function(v){return v.vin===o.vins[0]&&!v.fact}),tip=CTX.faraInc?'finala':o.avans?'avans':(v||CTX.tip==='finala')?'finala':'avans',g=goala();
    FL.push({tip:tip,numar:o.numar,data:o.data||CTX.azi,vin:v?v.vin:o.vins.length?'':g.vin,fis:FIS.length-1,o:o,w:avert(o)})})}
  catch(e){er+='<p style="background:#fff3d6;padding:8px 10px;border-radius:6px">Nu am putut citi textul din '+h(f.name)+' ('+h(e.message||e)+'). Fișierul se atașează oricum; completează datele mai jos.</p>';var g=goala();g.fis=FIS.length-1;FL.push(g)}}
 var T=FL.filter(function(F){return F.o&&F.o.total}),mon=T.length&&T[0].o.moneda,sm=T.reduce(function(a,F){return a+F.o.total},0);
 if(T.length&&CTX.suma&&mon===CTX.moneda&&Math.abs(sm-CTX.suma)>1)er+='<p style="background:#fff3d6;padding:8px 10px;border-radius:6px">⚠ Totalul facturilor ('+bani(sm,mon)+') diferă de suma încasată ('+bani(CTX.suma,CTX.moneda)+'). Verifică dacă sunt facturile corecte.</p>';
 if(!FL.length)FL.push(goala());
 c.innerHTML=er+'<div style="background:#e3f2ea;padding:10px;border-radius:6px">'+(FL.length===1?'1 factură găsită':FL.length+' facturi găsite')+'. Verifică mai jos.</div>';deseneaza()};
el('f').onsubmit=function(ev){ev.preventDefault();preia();
 for(var i=0;i<FL.length;i++){var F=FL[i],e='';if(!F.numar||!F.data)e='completează numărul și data';else if(F.tip==='finala'&&!F.vin&&CTX.vins.length)e='alege seria de șasiu';else if(F.tip==='finala'&&FL.some(function(G,j){return j<i&&G.tip==='finala'&&(F.vin&&G.vin===F.vin||G.numar.replace(/\s/g,'')===F.numar.replace(/\s/g,''))}))e='numărul sau seria apare și la altă factură; fiecare vehicul are factura lui';
  if(e){alert('Factura '+(i+1)+': '+e+'.');return}}
 if(FL.some(function(F){return F.fis==null})&&!confirm('Nu ai încărcat PDF-ul pentru toate facturile. Confirmi doar cu numărul și data?'))return;
 var bt=el('btn');bt.disabled=true;bt.textContent='Se trimite…';
 var d={nr:CTX.nr,id:CTX.id,k:CTX.k,de:el('f').de.value.trim(),fisiere:FIS,facturi:FL.map(function(F){var o=F.o||{};return {tip:F.tip,numar:F.numar,data:F.data,vin:F.tip==='finala'?F.vin:'',fis:F.fis==null?-1:F.fis,total:o.total||'',moneda:o.moneda||'',cant:o.cant||'',citit:!!o.numar&&o.numar===F.numar}})};
 google.script.run.withSuccessHandler(function(m){el('f').outerHTML='<p style="background:#e3f2ea;padding:10px;border-radius:6px">'+m+'</p>'}).withFailureHandler(function(er){bt.disabled=false;bt.textContent='Confirmă facturile';alert(er.message||er)}).confirmaFactura(d)};
FL.push(goala());deseneaza();
`;
const FACT_FOLDER = 'Facturi fiscale (GITS)';
function factFolder_() {
  const id = PROPS.getProperty('FACT_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const f = folder_().createFolder(FACT_FOLDER); PROPS.setProperty('FACT_FOLDER_ID', f.getId()); return f;
}
function confirmaFactura(d) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const x = incGet_(d); if (x.err) return x.err;
    const r = x.g.r, e = x.e, V = vehs_(r);
    if (e && e.anulat) return 'Raportarea a fost anulată de ' + esc_(e.anulat.de) + ' – nu emiteți factura.';
    if (e && e.fact) return 'Factura a fost deja confirmată: ' + esc_(e.fact.nr) + '.';
    const de = str_(d.de, 60) || 'Contabilitate', U0 = unitati_(r);
    const F = (d.facturi || []).slice(0, 50).map(f => ({ tip: f.tip === 'finala' || !e ? 'finala' : 'avans', nr: factNr_(f.numar), data: f.data, vin: vehVin_(f.vin), fis: Number(f.fis), total: num_(f.total) || '', moneda: f.moneda === 'EUR' ? 'EUR' : f.moneda ? 'RON' : '', cant: parseInt(f.cant, 10) || 0, citit: !!f.citit }));
    if (!F.length) throw new Error('Pagina este veche – deschide din nou link-ul din e-mail');
    // întâi se verifică totul, apoi se salvează
    const nou = {};
    F.forEach(f => {
      if (!f.nr) throw new Error('Completează numărul facturii');
      if (!validDate_(f.data) || f.data > azi()) throw new Error('Data facturii ' + f.nr + ' este invalidă');
      if (f.tip !== 'finala') return;
      if (!f.vin && V.length === 1 && U0 === 1) f.vin = V[0].vin;
      if (!f.vin && !V.length && U0 === 1 && F.length === 1) return; // un singur vehicul, seria se alocă ulterior: factura rămâne pe comandă
      const v = V.find(y => y.vin === f.vin);
      if (!v) throw new Error(f.vin ? 'Seria ' + f.vin + ' nu este alocată pe această comandă' : V.length ? 'Alege seria de șasiu pentru factura ' + f.nr : 'Seriile nu sunt încă alocate pe comandă – cere-i lui Florin să le aloce, apoi încarcă facturile finale');
      if (v.fact) throw new Error('Seria ' + v.vin + ' are deja factura finală ' + v.fact.nr);
      const c = f.nr.replace(/\s/g, '').toUpperCase(); if (nou[c] || nou[v.vin]) throw new Error('Fiecare vehicul trebuie să aibă factura lui: verifică factura ' + f.nr);
      nou[c] = nou[v.vin] = 1; factLibera_(V, v, f.nr);
    });
    // PDF-urile: în Drive, cu link de vizualizare; vânzătorul le primește atașate
    const blobs = [], links = (d.fisiere || []).slice(0, 50).map((q, i) => {
      const A = F.filter(f => f.fis === i); if (!A.length || !q || !q.b64) return '';
      const bytes = Utilities.base64Decode(String(q.b64));
      if (bytes.length > 10 * 1024 * 1024) throw new Error('PDF-ul facturii este prea mare (maxim 10 MB)');
      const blob = Utilities.newBlob(bytes, 'application/pdf', ('Factura ' + A.map(f => f.nr).join(', ') + ' ' + (r.client || '')).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 150) + '.pdf');
      const fl = factFolder_().createFile(blob); blobs.push(blob);
      try { fl.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (z) { Logger.log('factura sharing: ' + z); }
      return fl.getUrl();
    });
    const av = F.filter(f => f.tip === 'avans'), fin = F.filter(f => f.tip === 'finala'); let unitNota = '';
    fin.forEach(f => {
      const v = V.find(y => y.vin === f.vin), o = { nr: f.nr, data: f.data, de: de, la: nowIso(), pdf: links[f.fis] || '', total: f.total, moneda: f.moneda };
      if (v) v.fact = o; else { r.facturaFinalaNr = f.nr; r.facturaFinalaData = f.data; if (e) e.fact = Object.assign({ tip: 'finala' }, o); }
    });
    if (av.length) {
      const nrs = av.map(f => f.nr).join(', '), l = av.map(f => links[f.fis] || '').filter((y, i, a) => y && a.indexOf(y) === i);
      if (!r.facturaAvansNr) { r.facturaAvansNr = nrs; r.facturaAvansData = av[0].data; }
      e.fact = { tip: 'avans', nr: nrs, data: av[0].data, de: de, la: nowIso(), pdf: l.length === 1 ? l[0] : '', citit: av.every(f => f.citit), total: num_(av.reduce((s, f) => s + (f.total || 0), 0)) || '', moneda: av[0].moneda };
      // numărul de unități din factura de avans (ex. avans pentru 4 vehicule, deși oferta e pentru unul): seriile de alocat cresc automat
      const cant = Math.max.apply(null, av.map(f => f.cant));
      if (cant > U0 && cant <= 50 && ['avans','alocata','proforma'].indexOf(r.etapa) >= 0) { r.unitati = cant; unitNota = ' · unități de alocat: ' + cant + ' (din factură)'; }
    }
    if (V.length) vehPune_(r, V);
    if (e && !e.fact) {
      e.facturi = (e.facturi || []).concat(fin.map(f => f.nr));
      if (incGata_(r, V, e)) e.fact = incFact_(incVeh_(V, e), de);
    }
    incInchide_(r, V, x.L, de);
    r.incasari = JSON.stringify(x.L); r.actualizat = nowIso(); writeRow_(x.g.sh, r);
    const txt = F.map(f => (f.tip === 'finala' ? 'Factură finală ' : 'Factură de avans ') + f.nr + ' din ' + fdt_(f.data) + (f.vin ? ' (' + f.vin + ')' : '')).join(' · '), m = F.length > 1;
    const lips = fin.length ? (e ? incVeh_(V, e) : V).filter(v => !v.fact) : [];
    hist_(r.nr, 'factura', de, txt + ' – din GITS' + (e ? ', pentru încasarea de ' + bani_(e.suma, e.moneda) + ' din ' + fdt_(e.data) : '') + (blobs.length ? ' · PDF încărcat' : '') + unitNota);
    mail_(r.emailVanzator, (m ? F.length + ' facturi: ' + F.map(f => f.nr).join(', ') : txt) + ' – ' + r.client + ' (' + (e && e.proforma || r.proformaNr) + ')',
      '<p>Contabilitatea (' + esc_(de) + ') a emis din GITS:</p><ul>' + F.map(f => '<li><b>' + (f.tip === 'finala' ? 'Factură finală ' : 'Factură de avans ') + esc_(f.nr) + '</b> din ' + fdt_(f.data) + (f.vin ? ', seria <b>' + esc_(f.vin) + '</b>' : '') + (links[f.fis] ? ' · <a href="' + links[f.fis] + '">vezi factura</a>' : '') + '</li>').join('') + '</ul>' +
      (blobs.length ? '<p>' + (m ? 'Facturile sunt atașate' : 'Factura este atașată') + ' la acest e-mail. ' + (m ? 'Le' : 'O') + ' poți trimite clientului.</p>' : '') + (V.length > 1 ? vehTabel_(V) : '') + rez_(r), OFERTA_NOUA_CATRE, blobs.length ? blobs : null);
    return '✓ Mulțumim! ' + (m ? 'Au fost înregistrate ' + F.length + ' facturi: ' : 'A fost înregistrată: ') + esc_(txt) + '. Vânzătorul și administratorii au primit e-mail.' +
      (lips.length ? '<br><br><b>Mai lipsesc facturile finale pentru:</b> ' + lips.map(v => esc_(v.vin)).join(', ') + '. Le poți încărca din același link.' : '');
  } finally { lock.releaseLock(); }
}

/* ---------------- formular feedback (link din e-mail) ---------------- */
function doGet(e) {
  const p = e.parameter || {};
  if (p.action === 'factura') return paginaFactura_(p);
  if (p.action !== 'feedback') return HtmlService.createHtmlOutput('Foton by Inter Cargo');
  if (p.k !== cheie(p.nr)) return HtmlService.createHtmlOutput('Link invalid.');
  let r; try { r = getRow_(p.nr).r; } catch (err) { return HtmlService.createHtmlOutput('Oferta nu există.'); }
  const deschisa = ['ofertata','negociere'].indexOf(r.etapa) >= 0;
  const motive = ['Preț','Termen de livrare','A ales concurența','Finanțare / leasing','Clientul a renunțat','Fără răspuns','Altul'];
  const h = '<div style="font-family:Arial;max-width:520px;margin:20px auto;padding:0 14px">' +
    '<h2 style="color:#3A4759">Feedback ofertă ' + esc_(r.nr) + '</h2><p>' + esc_(r.client) + ' · ' + esc_(r.model) + ' · vânzător ' + esc_(r.vanzator) + '</p>' +
    (!deschisa ? '<p style="background:#e3f2ea;padding:10px">Oferta este deja în etapa: <b>' + esc_(ET[r.etapa].l) + '</b>.</p></div>' :
    '<form id="f" onsubmit="event.preventDefault();var f=this;var d={nr:f.nr.value,k:f.k.value,rez:(f.querySelector(\'input[name=rez]:checked\')||{}).value,motiv:f.motiv.value,com:f.com.value};if(d.rez===\'pierduta\'&&!d.motiv){alert(\'Alege motivul refuzului.\');return}f.querySelector(\'button\').disabled=true;google.script.run.withSuccessHandler(function(m){document.body.innerHTML=\'<h2 style=&quot;font-family:Arial;color:#3A4759;max-width:520px;margin:30px auto&quot;>\'+m+\'</h2>\'}).salveazaFeedback(d)"><input type="hidden" name="nr" value="' + esc_(r.nr) + '"><input type="hidden" name="k" value="' + esc_(p.k) + '">' +
    '<p><b>Răspunsul clientului</b><br>' +
    '<label><input type="radio" name="rez" value="accept" required> A acceptat oferta – urmează să emit proforma</label><br>' +
    '<label><input type="radio" name="rez" value="pierduta"> A refuzat oferta</label><br>' +
    '<label><input type="radio" name="rez" value="negociere"> Negocierea continuă (+7 zile valabilitate)</label></p>' +
    '<p><b>Motiv refuz</b> (obligatoriu la refuz)<br><select name="motiv" style="width:100%;padding:8px"><option value="">–</option>' + motive.map(m => '<option>' + m + '</option>').join('') + '</select></p>' +
    '<p><b>Comentariu</b><br><textarea name="com" rows="4" style="width:100%"></textarea></p>' +
    '<button style="background:#3A4759;color:#fff;border:0;padding:12px 18px;border-radius:6px">Trimite</button></form></div>');
  return HtmlService.createHtmlOutput(h).setTitle('Feedback ofertă').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
function salveazaFeedback(p) {
  if (p.k !== cheie(p.nr)) return 'Link invalid.';
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const r = getRow_(p.nr).r; const own = user_(r.vanzatorUser) || { user: r.vanzatorUser, nume: r.vanzator, email: r.emailVanzator, rol: 'vanzator' };
    // „accept”: clientul a acceptat – oferta rămâne deschisă (+7 zile) până când vânzătorul emite proforma din aplicație
    const acc = p.rez === 'accept';
    const t = p.rez === 'pierduta' ? 'pierduta' : 'negociere';
    const txt = acc ? 'Clientul a acceptat – urmează proforma' : ET[t].l;
    if (t === 'negociere' && r.etapa === 'negociere') { // prelungire
      const g = getRow_(p.nr); const x = new Date(); x.setDate(x.getDate() + 7);
      g.r.valabilaPana = Utilities.formatDate(x, 'Europe/Bucharest', 'yyyy-MM-dd'); g.r.notificat = ''; g.r.feedback = azi() + ' · ' + txt + (p.com ? ' · ' + p.com : '');
      writeRow_(g.sh, g.r); hist_(p.nr, 'negociere', own.nume, 'Feedback: ' + (acc ? txt : 'negocierea continuă') + ', +7 zile' + (p.com ? ' · ' + p.com : ''));
    } else {
      etapa_(Object.assign({}, own, { rol: 'vanzator', user: r.vanzatorUser || own.user }), p.nr, t, { motiv: p.motiv || '', nota: (acc ? txt + (p.com ? ' · ' : '') : '') + (p.com || '') });
      const g = getRow_(p.nr); g.r.feedback = azi() + ' · ' + txt + (p.com ? ' · ' + p.com : ''); writeRow_(g.sh, g.r);
    }
    return 'Mulțumim! Răspunsul pentru oferta ' + p.nr + ' a fost salvat: ' + txt + '.' + (acc ? ' Emite factura proformă din aplicație.' : '');
  } catch (err) { return 'Nu s-a putut salva: ' + (err.message || err); }
  finally { lock.releaseLock(); }
}

/* ---------------- curs BNR EUR (pentru proformele în lei) ---------------- */
function cursBnr_() {
  const c = CacheService.getScriptCache(); const k = c.get('BNR_EUR'); if (k) return JSON.parse(k);
  const res = UrlFetchApp.fetch('https://www.bnr.ro/nbrfxrates.xml', { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { ok: false, error: 'BNR nu răspunde (' + res.getResponseCode() + ')' };
  const x = res.getContentText(); const m = x.match(/<Rate currency="EUR">([\d.]+)<\/Rate>/), d = x.match(/<Cube date="(\d{4}-\d\d-\d\d)">/);
  if (!m) return { ok: false, error: 'Cursul EUR lipsește din fișierul BNR' };
  const o = { ok: true, curs: Number(m[1]), data: d ? d[1] : azi() }; c.put('BNR_EUR', JSON.stringify(o), 3600); return o;
}

/* ---------------- ANAF ---------------- */
function anaf(cui) {
  const n = String(cui || '').replace(/\D/g, ''); if (!n) return { ok: false, error: 'CUI invalid' };
  const res = UrlFetchApp.fetch('https://webservicesp.anaf.ro/api/PlatitorTvaRest/v9/tva', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    payload: JSON.stringify([{ cui: Number(n), data: azi() }]) });
  if (res.getResponseCode() !== 200) return { ok: false, error: 'ANAF nu răspunde (' + res.getResponseCode() + ')' };
  const j = JSON.parse(res.getContentText()); const f = (j.found || [])[0];
  if (!f) return { ok: false, error: 'CUI negăsit la ANAF' };
  const g = f.date_generale || {}; const tva = (f.inregistrare_scop_Tva || {}).scpTVA;
  return { ok: true, denumire: g.denumire || '', adresa: g.adresa || '', nrRegCom: g.nrRegCom || '', telefon: g.telefon || '',
    cui: (tva ? 'RO' : '') + n, platitorTva: !!tva, inactiv: !!(f.stare_inactiv || {}).statusInactivi };
}
