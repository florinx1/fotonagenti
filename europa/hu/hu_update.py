"""Ungaria – KSH (Központi Statisztikai Hivatal), STADAT 24.2.1.20: vehicule înmatriculate prima dată în Ungaria,
noi și uzate, pe tip de vehicul, trimestrial. Sursa oficială nu publică mărci/modele pentru vehiculele comerciale.
Scrie data/eu_hu.json.
"""
import csv, io, json, os, subprocess, datetime

URL = os.environ.get('HU_URL', 'https://www.ksh.hu/stadat_files/sza/hu/sza0068.csv')
TYPES = {'Tehergépkocsi': 'Camioane și autoutilitare (N1–N3, fără autotractoare)', 'Vontató': 'Autotractoare',
         'Autóbusz': 'Autobuze și microbuze (M2/M3)', 'Vontatmány': 'Remorci, semiremorci și rulote'}
BLK = {'Összesen': 'total', 'Új': 'nou', 'Használt': 'uzat'}


def num(s):
    s = (s or '').replace('\xa0', '').replace(' ', '').strip()
    return int(s) if s.isdigit() else None


raw = subprocess.run(['curl', '-sS', '-f', '-m', '120', URL], capture_output=True, check=True).stdout
txt = raw.decode('cp1250', errors='replace')
rows = list(csv.reader(io.StringIO(txt), delimiter=';'))
hdr = next(r for r in rows if r and r[0] == 'Év')
col = {t: hdr.index(t) for t in TYPES}
data = {b: {} for b in BLK.values()}
blk = None; year = None
for r in rows:
    if not r or not any(r):
        continue
    if r[0] in BLK and not any(x.strip() for x in r[1:]):
        blk = BLK[r[0]]; year = None; continue
    if blk is None or r[0] == 'Év' or len(r) < len(hdr):
        continue
    if r[0].strip():
        year = r[0].strip().rstrip('.')
    q = r[1].strip().rstrip('.')
    if not year or q not in ('I', 'II', 'III', 'IV'):
        continue
    vals = {t: num(r[col[t]]) for t in TYPES}
    if all(v is None for v in vals.values()):
        continue
    data[blk][f"{year}-T{['I', 'II', 'III', 'IV'].index(q) + 1}"] = vals
quarters = sorted(set(data['total']) | set(data['nou']))
quarters = [q for q in quarters if q >= '2023']
if not quarters:
    raise SystemExit('::error::Ungaria: tabelul KSH nu a putut fi citit')
out = dict(meta=dict(tara='Ungaria', cod='hu', simple=True,
                     sursa='KSH – Központi Statisztikai Hivatal, tabelul STADAT 24.2.1.20 (trimestrial)',
                     url='https://www.ksh.hu/stadat_files/sza/hu/sza0068.html',
                     nota='Vehicule înmatriculate prima dată în Ungaria. „Nou” = fabricat în anul înmatriculării sau în anul anterior '
                          '(definiția KSH). Sursa oficială publică doar totaluri pe tip de vehicul, fără mărci, modele sau regiuni; '
                          'FOTON nu poate fi urmărit separat.',
                     generat=datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')),
           quarters=quarters, types=list(TYPES), typeLabel=TYPES,
           nou={t: [data['nou'].get(q, {}).get(t) for q in quarters] for t in TYPES},
           uzat={t: [data['uzat'].get(q, {}).get(t) for q in quarters] for t in TYPES},
           total={t: [data['total'].get(q, {}).get(t) for q in quarters] for t in TYPES})
os.makedirs('data', exist_ok=True)
json.dump(out, open('data/eu_hu.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('eu_hu.json trimestre', quarters[0], '–', quarters[-1], '; ultimul (nou):', {t: out['nou'][t][-1] for t in TYPES})
