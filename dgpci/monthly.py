"""Rulare lunară DGPCI (GitHub Actions).

1. Ia arhivele încărcate de mână în dgpci/incarcare/ (arhiva DGPCI .zip/.rar sau fișierele Excel ale lunii).
   DGPCI blochează descărcarea de pe serverele GitHub (HTTP 403), așa că aceasta e calea principală.
   Încearcă și lista DGPCI; dacă e blocată, continuă doar cu ce e în dgpci/incarcare/.
2. Extrage arhiva, verifică luna și fișierele, o procesează (parse.py) și face controlul cu ACEA.
3. Reconstruiește datele aplicației (../data/dgpci.json) și Excelul.
4. Trimite în Google Drive / Google Sheets prin Apps Script (dacă sunt setate GAS_URL și GAS_TOKEN):
   arhiva originală, foaia lunii în baza de date Sheets și Excelul complet.
Argumente: --backfill  -> retrimite în Drive/Sheets toate lunile, nu doar cele noi.
           --force YYYYMM -> reprocesează o lună.
Iese cu cod != 0 la orice eroare de control, ca GitHub să trimită e-mail de eșec.
La rularea programată, din ziua 3 a lunii, iese tot cu eroare (= e-mail de reamintire) dacă luna trecută lipsește.
"""
import base64, datetime, glob, json, os, re, shutil, subprocess, sys, zipfile
import requests
import pandas as pd

os.chdir(os.path.dirname(os.path.abspath(__file__)))
from parse import FILES  # noqa: E402
INBOX = 'incarcare'
KEEP = {'readme.md', '.gitkeep'}
BASE = 'https://dgpci.mai.gov.ro'
MONTHS = {'ianuarie': 1, 'februarie': 2, 'martie': 3, 'aprilie': 4, 'mai': 5, 'iunie': 6, 'iulie': 7,
          'august': 8, 'septembrie': 9, 'octombrie': 10, 'noiembrie': 11, 'decembrie': 12}
GAS_URL, GAS_TOKEN = os.environ.get('GAS_URL', '').strip(), os.environ.get('GAS_TOKEN', '').strip()
state = json.load(open('state.json'))
args = sys.argv[1:]
BACKFILL = '--backfill' in args
FORCE = args[args.index('--force') + 1] if '--force' in args else None
summary = []


def log(msg):
    print(msg, flush=True)
    summary.append(msg)


def dgpci_list():
    items = {}
    this_year = datetime.date.today().year
    for y in (this_year - 1, this_year):
        try:
            r = requests.post(BASE + '/drpciv-api/readNewsMedia', timeout=60,
                              json={'language': 'RO', 'page': 1, 'maxrows': 40, 'category': 'statistica', 'year': y})
        except requests.RequestException as e:
            log(f'DGPCI nu răspunde ({type(e).__name__}); folosesc doar fișierele din dgpci/{INBOX}/')
            return {}
        if r.status_code != 200:
            log(f'DGPCI nu permite descărcarea automată (HTTP {r.status_code}); folosesc doar fișierele din dgpci/{INBOX}/')
            return {}
        for d in r.json()['data']['news']:
            ro = next((i for i in d['i18n'] if i['language'] == 'RO'), None)
            if not ro or not ro.get('files'):
                continue
            m = re.match(r'^\s*înmatriculări\s+(\w+)\s+(\d{4})\s*$', ro['titleDescription'], re.I)
            if not m or m.group(1).lower() not in MONTHS:
                continue
            ym = f"{m.group(2)}{MONTHS[m.group(1).lower()]:02d}"
            f = ro['files'][0]
            items[ym] = dict(url=BASE + '/assets/uploads/stiri-comunicate/' + f['urlFileName'], size=int(f['size']),
                             ext=f['urlFileName'].rsplit('.', 1)[-1].lower(), pub=d.get('startDateDisplay', '')[:10])
    return items


def unpack(path, out, ext):
    os.makedirs(out, exist_ok=True)
    if ext == 'zip':
        with zipfile.ZipFile(path) as z:
            z.extractall(out)
            return z.namelist()
    if ext == 'rar':
        r = subprocess.run(['node', 'tools/unrar.mjs', path, out], capture_output=True, text=True, check=True)
        return [l.split(' ')[0] for l in r.stdout.splitlines()]
    raise SystemExit(f'Format necunoscut: {os.path.basename(path)}')


def extract(ym, path, ext):
    names = unpack(path, f'raw/{ym}', ext)
    xl = [os.path.basename(n) for n in names if n.lower().endswith(('.xlsx', '.xls'))]
    bad = [n for n in xl if not n.startswith(ym)]
    if not xl or bad:
        raise SystemExit(f'Arhiva pentru {ym} nu conține fișierele lunii (găsit: {xl[:5]})')


def inbox():
    """Fișierele urcate în dgpci/incarcare/: arhiva DGPCI (.zip/.rar) sau Excelurile lunii (AAAALL_*.xlsx)."""
    files = sorted(p for p in glob.glob(f'{INBOX}/**/*', recursive=True)
                   if os.path.isfile(p) and os.path.basename(p).lower() not in KEEP)
    found = {}
    for p in files:
        name, ext = os.path.basename(p), p.rsplit('.', 1)[-1].lower()
        if ext in ('zip', 'rar'):
            tmp = f'raw/_tmp/{name}'
            shutil.rmtree(tmp, ignore_errors=True)
            unpack(p, tmp, ext)
            xls = glob.glob(f'{tmp}/**/*.xls*', recursive=True)
        elif ext in ('xlsx', 'xls'):
            xls = [p]
        else:
            raise SystemExit(f'Fișier necunoscut în dgpci/{INBOX}/: {name}. '
                             'Pune doar arhiva lunii de pe DGPCI (.zip sau .rar) sau fișierele ei Excel.')
        yms = set()
        for x in xls:
            m = re.match(r'^(20\d{2})(0[1-9]|1[0-2])_', os.path.basename(x))
            if m:
                ym = m.group(1) + m.group(2)
                yms.add(ym)
                os.makedirs(f'raw/{ym}', exist_ok=True)
                shutil.copy(x, f'raw/{ym}/{os.path.basename(x)}')
        if not yms:
            raise SystemExit(f'{name}: nu conține fișierele DGPCI ale unei luni (nume de forma AAAALL_Autotractoare.xlsx).')
        if ext in ('zip', 'rar') and len(yms) == 1:
            shutil.copy(p, f'raw/DGPCI_{min(yms)}.{ext}')
        for ym in yms:
            found.setdefault(ym, []).append(p)
    for ym in sorted(found):
        if ym < '202301':
            raise SystemExit(f'Luna {ym} este mai veche decât ianuarie 2023; nu o procesez.')
        have = {os.path.basename(x) for x in glob.glob(f'raw/{ym}/**/*.xlsx', recursive=True)}
        need = [f'{ym}_{k}.xlsx' for k in FILES] + [f'{ym}_Acea.xlsx']
        missing = [n for n in need if n not in have]
        if missing:
            raise SystemExit(f'Luna {ym}: lipsesc fișierele {", ".join(missing)}. '
                             'Încarcă arhiva completă a lunii de pe DGPCI.')
        log(f'{ym}: găsit în dgpci/{INBOX}/ ({", ".join(os.path.basename(p) for p in found[ym])})')
    return found


def qc(ym):
    """Vehicule NOI parsate vs. sumarul ACEA din aceeași arhivă."""
    d = pd.read_parquet(f'db/rec_{ym}.parquet')
    n = d[d.is_new]
    a = pd.read_csv('db/acea.csv', dtype={'ym': str}).set_index('ym').loc[ym]
    motor = n[n.segment.isin(['N1 (<=3.5t)', 'N2 (3.5-12t)', 'N3 Rigide (>12t)', 'N3 Autotractoare',
                              'Microbuze (M2)', 'Autobuze/autocare (M3)'])
              & ~n.source.isin(['Vehicule speciale'])]['count'].sum()
    checks = {'LCV+MCV+HCV+BUS': (int(motor), int(a[['LCV', 'MCV', 'HCV', 'BUS']].sum())),
              'SPEC': (int(n[n.source == 'Vehicule speciale']['count'].sum()), int(a['SPEC'])),
              'SEMI': (int(n[n.source == 'Semiremorci']['count'].sum()), int(a['SEMI'])),
              'REM': (int(n[n.source == 'Remorci']['count'].sum()), int(a['REM']))}
    bad = {k: v for k, v in checks.items() if abs(v[0] - v[1]) > max(2, 0.001 * v[1])}
    if bad:
        raise SystemExit(f'Control ACEA eșuat pentru {ym}: {bad}')
    small = {k: v for k, v in checks.items() if v[0] != v[1]}
    if small:
        log(f'{ym}: diferențe minore față de ACEA (tolerate): {small}')
    log(f'{ym}: control ACEA OK ({checks["LCV+MCV+HCV+BUS"][0]} vehicule comerciale noi)')


def gas(payload):
    if not (GAS_URL and GAS_TOKEN):
        return None
    payload['token'] = GAS_TOKEN
    r = requests.post(GAS_URL, data=json.dumps(payload), timeout=300, headers={'Content-Type': 'text/plain'})
    r.raise_for_status()
    res = r.json()
    if not res.get('ok'):
        raise SystemExit(f'Apps Script a refuzat {payload.get("action")}: {res}')
    return res


def send_file(folder, name, path, mime):
    with open(path, 'rb') as f:
        b64 = base64.b64encode(f.read()).decode()
    gas(dict(action='saveFile', folder=folder, name=name, mime=mime, b64=b64))


def sheet_rows(ym):
    n = pd.read_parquet('db/all_new.parquet')
    n = n[n.ym == ym]
    n = n.assign(tip=n['kind'].map({0: 'Nou', 1: 'Uzat - prima inmatriculare in acelasi an'}))
    cols = ['segment', 'eu_cat', 'supra', 'tip', 'fin', 'brand_n', 'model_k', 'fuel_group', 'county']
    g = n.groupby(cols)['count'].sum().reset_index().sort_values('count', ascending=False)
    header = ['An', 'Luna', 'Segment', 'Categorie', 'Suprastructura', 'Tip inmatriculare', 'Finantare', 'Marca',
              'Model', 'Combustibil', 'Judet', 'Inmatriculari']
    rows = [[int(ym[:4]), int(ym[4:])] + [str(v) for v in r[:-1]] + [int(r[-1])] for r in g.itertuples(index=False)]
    return header, rows


def main():
    os.makedirs('raw', exist_ok=True)
    items = dgpci_list()
    local = inbox()
    done = sorted(os.path.basename(p)[4:10] for p in glob.glob('db/rec_*.parquet'))
    remote = sorted(ym for ym in items if ym >= '202301' and (ym not in done or ym == FORCE) and ym not in local)
    new = sorted(set(remote) | set(local))
    log(f'DGPCI: {len(items)} luni listate, {len(local)} încărcate de mână; ultima procesată '
        f'{done[-1] if done else "-"}; noi: {new or "niciuna"}')
    for ym in sorted(local):
        subprocess.run([sys.executable, 'parse.py', ym], check=True)
        state['pub'][ym] = state['pub'].get(ym) or datetime.date.today().isoformat()
        log(f'{ym}: procesat din dgpci/{INBOX}/')
    for ym in remote:
        it = items[ym]
        path = f'raw/DGPCI_{ym}.{it["ext"]}'
        r = requests.get(it['url'], timeout=600)
        r.raise_for_status()
        if len(r.content) != it['size']:
            raise SystemExit(f'{ym}: descărcare incompletă ({len(r.content)} din {it["size"]} bytes)')
        open(path, 'wb').write(r.content)
        extract(ym, path, it['ext'])
        subprocess.run([sys.executable, 'parse.py', ym], check=True)
        state['pub'][ym] = it['pub'] or datetime.date.today().isoformat()
        log(f'{ym}: descărcat și procesat ({it["size"]} bytes)')
    if new:
        subprocess.run([sys.executable, 'acea.py'], check=True)
        for ym in new:
            qc(ym)
    if new or BACKFILL or not os.path.exists('db/all_new.parquet'):
        subprocess.run([sys.executable, 'build_data.py'], check=True)
    if new:
        old = set(json.load(open('../data/dgpci.json')).get('months', [])) if os.path.exists('../data/dgpci.json') else set()
        lost = sorted(old - set(json.load(open('out/dgpci.json'))['months']))
        if lost:
            raise SystemExit(f'Nu public: din aplicație ar dispărea lunile {", ".join(lost)}, care nu sunt în baza dgpci/db. '
                             f'Încarcă în dgpci/{INBOX}/ și arhivele acestor luni.')
        os.replace('out/dgpci.json', '../data/dgpci.json')
        sw = open('../service-worker.js').read()
        v = int(re.search(r'foton-agenti-v(\d+)', sw).group(1))
        open('../service-worker.js', 'w').write(sw.replace(f'foton-agenti-v{v}', f'foton-agenti-v{v + 1}'))
        log(f'Aplicație actualizată: date până la {max(new)}, cache v{v + 1}')
    # Drive / Sheets
    to_send = sorted(p[4:10] for p in map(os.path.basename, glob.glob('db/rec_*.parquet'))) if BACKFILL else new
    if to_send and GAS_URL and GAS_TOKEN:
        for ym in to_send:
            arch = glob.glob(f'raw/DGPCI_{ym}.*')
            if not arch and ym in items:
                it = items[ym]
                arch = [f'raw/DGPCI_{ym}.{it["ext"]}']
                open(arch[0], 'wb').write(requests.get(it['url'], timeout=600).content)
            if arch:
                send_file('arhive_DGPCI', os.path.basename(arch[0]), arch[0], 'application/octet-stream')
            header, rows = sheet_rows(ym)
            gas(dict(action='sheetMonth', ym=ym, header=header, rows=rows))
            if ym not in state['drive_sent']:
                state['drive_sent'].append(ym)
            log(f'{ym}: trimis în Drive (arhivă) și Sheets ({len(rows)} rânduri)')
        subprocess.run([sys.executable, 'build_xlsx.py'], check=True)
        send_file('root', 'DGPCI_DATABASE.xlsx', 'out/DGPCI_DATABASE.xlsx',
                  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        gas(dict(action='log', text=' | '.join(summary)))
        log('Excel complet actualizat în Drive')
    elif to_send:
        log('ATENȚIE: GAS_URL/GAS_TOKEN nu sunt setate; nimic nu a fost trimis în Drive/Sheets')
    for p in sorted({p for ps in local.values() for p in ps}):
        os.remove(p)
        log(f'Șters din dgpci/{INBOX}/ după procesare: {os.path.basename(p)}')
    state['last_run'] = datetime.datetime.utcnow().isoformat(timespec='seconds') + 'Z'
    json.dump(state, open('state.json', 'w'), indent=1)
    reminder()
    with open(os.environ.get('GITHUB_STEP_SUMMARY', '/dev/null'), 'a') as f:
        f.write('\n'.join('- ' + s for s in summary) + '\n')


LUNI = ['', 'ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie',
        'octombrie', 'noiembrie', 'decembrie']


def reminder():
    """La rularea programată, din ziua 3: dacă lipsește luna trecută, eșuează ca GitHub să trimită e-mail."""
    today = datetime.date.today()
    if os.environ.get('GITHUB_EVENT_NAME') != 'schedule' or today.day < 3:
        return
    prev = today.replace(day=1) - datetime.timedelta(days=1)
    ym = f'{prev.year}{prev.month:02d}'
    if not os.path.exists(f'db/rec_{ym}.parquet'):
        with open(os.environ.get('GITHUB_STEP_SUMMARY', '/dev/null'), 'a') as f:
            f.write('\n'.join('- ' + s for s in summary) + '\n')
        raise SystemExit(f'Reamintire: lipsesc datele DGPCI pentru {LUNI[prev.month]} {prev.year}. '
                         f'Descarcă arhiva lunii de pe dgpci.mai.gov.ro (Statistici) și urc-o în dgpci/{INBOX}/ '
                         'din GitHub (Add file → Upload files). Restul se face automat.')


if __name__ == '__main__':
    main()
