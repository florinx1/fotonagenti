"""ACEA – înmatriculări de vehicule comerciale noi pe țări (comunicatele trimestriale, cumulat de la începutul anului).
Fiecare comunicat are, pe țări: autoutilitare ≤3,5 t, camioane medii 3,5–16 t, camioane grele >16 t, autobuze,
pe surse de energie (electric reîncărcabil, hibrid, alte, benzină, diesel, total), pentru anul curent și cel anterior.
Scrie data/eu_acea.json cu valori trimestriale (diferența cumulatelor).
"""
import os, re, json, subprocess, datetime, tempfile, time

BASE = 'https://www.acea.auto/files/Press_release_commercial_vehicle_registrations_'
LBL = {1: ['Q1-{y}', 'Q1_{y}', 'Q1 {y}', 'Q1-{y}_0'], 2: ['H1-{y}', 'H1_{y}', 'H1 {y}'],
       3: ['Q1-Q3_{y}', 'Q1-Q3-{y}', 'Q1-Q3 {y}', 'Q3_{y}', 'Q3-{y}'], 4: ['{y}', 'Q4_{y}', 'Q4 {y}', 'Q4-{y}', 'FY_{y}', 'FY-{y}', 'full-year_{y}']}
SEGS = {'VAN': 'van', 'MEDIUM TRUCK': 'medium', 'HEAVY TRUCK': 'heavy', 'BUS': 'bus'}
COUNTRY_RO = {'Austria': 'Austria', 'Belgium': 'Belgia', 'Bulgaria': 'Bulgaria', 'Croatia': 'Croația', 'Cyprus': 'Cipru',
              'Czechia': 'Cehia', 'Czech Republic': 'Cehia', 'Denmark': 'Danemarca', 'Estonia': 'Estonia', 'Finland': 'Finlanda',
              'France': 'Franța', 'Germany': 'Germania', 'Greece': 'Grecia', 'Hungary': 'Ungaria', 'Ireland': 'Irlanda',
              'Italy': 'Italia', 'Latvia': 'Letonia', 'Lithuania': 'Lituania', 'Luxembourg': 'Luxemburg', 'Malta': 'Malta',
              'Netherlands': 'Țările de Jos', 'Poland': 'Polonia', 'Portugal': 'Portugalia', 'Romania': 'România',
              'Slovakia': 'Slovacia', 'Slovenia': 'Slovenia', 'Spain': 'Spania', 'Sweden': 'Suedia',
              'European Union': 'Uniunea Europeană', 'Iceland': 'Islanda', 'Norway': 'Norvegia', 'Switzerland': 'Elveția',
              'EFTA': 'AELS (EFTA)', 'United Kingdom': 'Regatul Unit', 'EU + EFTA + UK': 'UE + AELS + Regatul Unit'}
NUM = re.compile(r'^[+-]?\d[\d,]*(\.\d+)?$')


KNOWN = {(2024, 1): 'Q1-2024', (2024, 2): 'H1-2024', (2024, 3): 'Q1-Q3_2024', (2024, 4): '2024',
         (2025, 1): 'Q1-2025-1', (2025, 2): 'Q1-Q2_2025', (2025, 3): 'Q3-2025', (2025, 4): 'fulll_year_2025',
         (2026, 1): 'Q1-2026', (2026, 2): 'H1_2026', (2026, 3): 'Q1-Q3_2026'}   # numele reale de pe acea.auto (neuniforme)


def fetch(year, q):
    labs = ([KNOWN[(year, q)]] if (year, q) in KNOWN else []) + LBL[q] + [x + '-1' for x in LBL[q]] + \
           (['full_year_{y}', 'fulll_year_{y}', 'Full-year_{y}'] if q == 4 else ['Q1-Q2_{y}'] if q == 2 else [])
    for lab in labs:
        url = BASE + lab.format(y=year).replace(' ', '%20') + '.pdf'
        for attempt in range(3):
            f = tempfile.mktemp(suffix='.pdf')
            r = subprocess.run(['curl', '-sS', '-L', '-m', '60', '-o', f, '-w', '%{http_code} %{content_type}', url], capture_output=True, text=True)
            time.sleep(2)
            if r.stdout.startswith('200') and 'pdf' in r.stdout:
                return f, url
            if r.stdout.startswith('404'):
                break
            time.sleep(10)                      # 202 = verificare anti-robot; se reîncearcă
    return None, None


def parse(pdf):
    out = {}
    n = int(re.search(r'Pages:\s+(\d+)', subprocess.run(['pdfinfo', pdf], capture_output=True, text=True).stdout).group(1))
    for p in range(1, n + 1):
        t = subprocess.run(['pdftotext', '-layout', '-f', str(p), '-l', str(p), pdf, '-'], capture_output=True, text=True).stdout
        head = t[:400].upper()
        seg = next((v for k, v in SEGS.items() if re.search(r'NEW ' + k, head)), None)
        if not seg or 'ELECTRICALLY' not in t.upper():
            continue
        euro = len(re.findall(r'[+-]\d+,\d\b', t)) > len(re.findall(r'[+-]\d+\.\d\b', t))   # format 1.234 / +5,6
        for line in t.splitlines():
            m = re.match(r'^\s*([A-Z][A-Za-z .+\d]+?)\s{2,}(.*)$', line)
            if not m:
                continue
            name = re.sub(r'\d+$', '', m.group(1).strip()).strip()
            if name not in COUNTRY_RO and name.title() in COUNTRY_RO:
                name = name.title()
            if name.upper() == 'EU + EFTA + UK':
                name = 'EU + EFTA + UK'
            if name not in COUNTRY_RO:

                continue
            tok = [x for x in m.group(2).split() if NUM.match(x)]
            if os.environ.get('ACEA_DEBUG') and name in ('Bulgaria', 'Romania') or (os.environ.get('ACEA_DEBUG') and name.upper() == 'EUROPEAN UNION'):
                print('DBG', os.path.basename(pdf)[-12:], seg, name, '|', ' '.join(m.group(2).split())[:150])
            if len(tok) < 4:
                continue
            val = (lambda s: int(s.replace('.', '').split(',')[0])) if euro else (lambda s: int(s.replace(',', '').split('.')[0]))
            signed = lambda s: s[0] in '+-'
            if signed(tok[-1]):
                tc, tp, rest = tok[-3], tok[-2], tok[:-3]
            else:
                tc, tp, rest = tok[-2], tok[-1], tok[:-2]
            if rest and signed(rest[-1]):
                dc, dp = rest[-3], rest[-2]
            else:
                dc, dp = (rest[-2], rest[-1]) if len(rest) >= 2 else ('0', '0')
            out.setdefault(seg, {})[COUNTRY_RO[name]] = dict(tot=(val(tc), val(tp)), ev=(val(tok[0]), val(tok[1])),
                                                            diesel=(val(dc), val(dp)))
    return out


def main():
    today = datetime.date.today()
    ytd = {}      # ytd[(year, q)][seg][country] = {tot, ev, diesel}
    src = []
    for year in range(2024, today.year + 1):
        for q in (1, 2, 3, 4):
            f, url = fetch(year, q)
            if not f:
                continue
            d = parse(f)
            if not d:
                print(f'::warning::ACEA {year} T{q}: PDF fără tabele recunoscute ({url})'); continue
            src.append(url)
            for seg, cs in d.items():
                for c, v in cs.items():
                    ytd.setdefault((year, q), {}).setdefault(seg, {})[c] = {k: v[k][0] for k in v}
                    prev = ytd.setdefault((year - 1, q), {}).setdefault(seg, {})
                    if c not in prev:                    # anul anterior, dacă nu avem comunicatul lui
                        prev[c] = {k: v[k][1] for k in v}
    keys = sorted(ytd)
    if not keys:
        raise SystemExit('::error::ACEA: niciun comunicat descărcat')
    countries = sorted({c for k in keys for s in ytd[k].values() for c in s})
    quarters, data = [], {}
    for (y, q) in keys:
        if q > 1 and (y, q - 1) not in ytd:
            continue                                   # fără cumulatul anterior nu putem calcula trimestrul
        qk = f'{y}-T{q}'; quarters.append(qk)
        for seg in SEGS.values():
            for c in countries:
                cur = ytd[(y, q)].get(seg, {}).get(c)
                prv = ytd.get((y, q - 1), {}).get(seg, {}).get(c) if q > 1 else {'tot': 0, 'ev': 0, 'diesel': 0}
                if cur is None or prv is None:
                    continue
                if cur['tot'] < prv['tot'] or (cur['tot'] == 0 and prv['tot'] > 0):
                    continue                           # cumulat incoerent între comunicate (revizii ACEA): trimestrul rămâne necunoscut
                data.setdefault(c, {}).setdefault(seg, {})[qk] = {k: max(0, cur[k] - prv[k]) for k in ('tot', 'ev', 'diesel')}
    quarters = sorted(quarters)
    out = dict(meta=dict(tara='Europa pe țări', cod='eu', acea=True,
                         sursa='ACEA – Asociația Constructorilor Europeni de Automobile, comunicate trimestriale de înmatriculări vehicule comerciale',
                         url='https://www.acea.auto/cv-registrations/',
                         nota='Vehicule noi. Autoutilitare ≤3,5 t; camioane medii 3,5–16 t; camioane grele >16 t (inclusiv autotractoare); '
                              'autobuze și autocare. ACEA publică totaluri pe țări, fără mărci. Trimestrul = diferența dintre cumulatele publicate; '
                              'ACEA mai revizuiește cifrele, așa că pot exista mici diferențe față de comunicatele inițiale. Serbia nu este acoperită de ACEA.',
                         generat=datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'), surse=src),
               quarters=quarters, countries=countries,
               segs=['van', 'medium', 'heavy', 'bus'],
               segLabel={'van': 'Autoutilitare ≤3,5 t', 'medium': 'Camioane medii 3,5–16 t', 'heavy': 'Camioane grele >16 t',
                         'bus': 'Autobuze și autocare'},
               data=data)
    os.makedirs('data', exist_ok=True)
    json.dump(out, open('data/eu_acea.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    bg = data.get('Bulgaria', {}); ro = data.get('România', {})
    print(f'eu_acea.json: {len(src)} comunicate, trimestre {quarters[0]}–{quarters[-1]}, {len(countries)} țări; '
          f'Bulgaria ultimul trim.: {{{", ".join(f"{s}: {bg.get(s, {}).get(quarters[-1], {}).get("tot")}" for s in out["segs"])}}}; '
          f'România: {{{", ".join(f"{s}: {ro.get(s, {}).get(quarters[-1], {}).get("tot")}" for s in out["segs"])}}}')
    print('surse: ' + ' '.join(u.rsplit('_', 1)[-1] for u in src))


if __name__ == '__main__':
    main()
