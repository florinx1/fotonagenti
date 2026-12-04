"""Polonia – CEPiK (api.cepik.gov.pl, Ministerstwo Cyfryzacji): vehicule comerciale înmatriculate prima dată în Polonia.
Pentru fiecare lună: 16 voievodate × tipurile de vehicule comerciale, filtrate pe data primei înmatriculări în Polonia.
Vehiculele noi + cele importate uzate cu prima înmatriculare (în străinătate) în același an.
Usage: python pl_monthly.py [YYYYMM-YYYYMM]   (implicit: lunile lipsă din 2023-01 până luna trecută)
"""
import os, sys, json, time, subprocess, datetime, calendar, urllib.parse
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'db'); os.makedirs(DB, exist_ok=True)
API = 'https://api.cepik.gov.pl/pojazdy'
WOJ = {'02': 'Dolnośląskie', '04': 'Kujawsko-pomorskie', '06': 'Lubelskie', '08': 'Lubuskie', '10': 'Łódzkie',
       '12': 'Małopolskie', '14': 'Mazowieckie', '16': 'Opolskie', '18': 'Podkarpackie', '20': 'Podlaskie',
       '22': 'Pomorskie', '24': 'Śląskie', '26': 'Świętokrzyskie', '28': 'Warmińsko-mazurskie', '30': 'Wielkopolskie',
       '32': 'Zachodniopomorskie'}
KINDS = ['SAMOCHÓD CIĘŻAROWY', 'CIĄGNIK SAMOCHODOWY', 'AUTOBUS', 'SAMOCHÓD SPECJALNY', 'NACZEPA CIĘŻAROWA',
         'PRZYCZEPA CIĘŻAROWA', 'PRZYCZEPA SPECJALNA']   # fără remorci ușoare (PRZYCZEPA LEKKA): volum mare, relevanță mică
FIELDS = ['marka', 'model', 'typ', 'rodzaj-pojazdu', 'podrodzaj-pojazdu', 'przeznaczenie-pojazdu', 'pochodzenie-pojazdu',
          'data-pierwszej-rejestracji-w-kraju', 'data-rejestracji-za-granica', 'rodzaj-paliwa',
          'rodzaj-pierwszego-paliwa-alternatywnego', 'dopuszczalna-masa-calkowita', 'max-masa-calkowita']


def get(url, tries=8):
    for i in range(tries):
        r = subprocess.run(['curl', '-sS', '--ciphers', 'DEFAULT@SECLEVEL=1', '-m', '120', '-w', '\n%{http_code}', url],
                           capture_output=True, text=True)
        body, _, code = r.stdout.rpartition('\n')
        if code == '200':
            try:
                return json.loads(body)
            except ValueError:
                print(f'răspuns invalid (încercarea {i + 1}): {body[:200]!r}', file=sys.stderr)
        if code == '404' and 'nie' in body.lower() and 'danych' in body.lower() and '"errors"' in body:
            # fără rezultate pentru combinație (CEPiK răspunde 404 când lista e goală)
            if 'wymaganych' not in body:
                return {'data': [], 'links': {}}
        time.sleep(30 * (i + 1))
    raise RuntimeError(f'CEPiK nu răspunde: {url} ({code})')


def month(ym):
    y, m = int(ym[:4]), int(ym[4:])
    last = calendar.monthrange(y, m)[1]
    rows = []
    for w in WOJ:
        for k in KINDS:
            q = {'wojewodztwo': w, 'data-od': f'{ym}01', 'data-do': f'{ym}{last:02d}', 'typ-daty': '1',
                 'tylko-zarejestrowane': 'true', 'pokaz-wszystkie-pola': 'true', 'limit': '500', 'page': '1',
                 'filter[rodzaj-pojazdu]': k}
            page = 1
            while True:
                q['page'] = str(page)
                d = get(API + '?' + urllib.parse.urlencode(q))
                for x in d.get('data', []):
                    a = x['attributes']
                    rec = {f: a.get(f) for f in FIELDS}
                    rec['woj'] = WOJ[w]
                    rows.append(rec)
                time.sleep(1.5)
                if not d.get('links', {}).get('next') or len(d.get('data', [])) < 500:
                    break
                page += 1
    return pd.DataFrame(rows, columns=FIELDS + ['woj'])


SUPRA = {'FURGON': 'Furgon (van)', 'SKRZYNIOWY': 'Platformă/obloane', 'SKRZYNIOWY OTWARTY': 'Platformă/obloane',
         'WYWROTKA': 'Basculantă', 'CHŁODNIA': 'Frigorific', 'IZOTERMA': 'Izotermă', 'PLANDEKA': 'Cu prelată',
         'CYSTERNA': 'Cisternă', 'BETONOMIESZARKA': 'Betonieră', 'PICK-UP': 'Pick-up', 'PICKUP': 'Pick-up',
         'DO PRZEWOZU SAMOCHODÓW': 'Transport auto', 'POMOC DROGOWA': 'Asistență rutieră', 'ŚMIECIARKA': 'Gunoieră',
         'KONTENEROWY': 'Port-container', 'HAKOWIEC': 'Cu cârlig ridicător', 'ŻURAW': 'Cu macara',
         'PODWOZIE': 'Șasiu-cabină', 'KAMPINGOWY': 'Autorulotă', 'SANITARNY': 'Ambulanță', 'POŻARNICZY': 'Pompieri',
         'MIEJSKI': 'Autobuz urban', 'MIĘDZYMIASTOWY': 'Autocar interurban', 'TURYSTYCZNY': 'Autocar turistic',
         'INNY': 'Altele/nespecificat', 'UNIWERSALNY': 'Universal', 'BAGAŻOWY': 'Remorcă bagaje',
         'DO PRZEWOZU ŁODZI': 'Transport ambarcațiuni', 'KURTYNOWY': 'Cu prelată culisantă (curtain)', 'KURTYNA': 'Cu prelată culisantă (curtain)'}


def fuel(a, alt):
    a = a.upper() if isinstance(a, str) else ''; alt = alt.upper() if isinstance(alt, str) else ''
    if 'ELEKTR' in a and not alt: return 'Electric'
    if 'WODÓR' in a or 'WODOR' in a: return 'Hidrogen'
    if 'ELEKTR' in alt or 'HYBR' in a: return 'Hibrid'
    if 'GAZ' in a or 'LPG' in a or 'CNG' in a or 'LNG' in a or 'GAZ' in alt or 'LPG' in alt: return 'Gaz (GPL/GNC/GNL)'
    if 'NAPĘD' in a or 'DIESEL' in a: return 'Diesel'
    if 'BENZ' in a: return 'Benzina'
    if 'ELEKTR' in a: return 'Electric'
    return 'Altul' if a else 'Fara motor/N.A.'


def agg(df, ym):
    if df.empty:
        return pd.DataFrame()
    d = df.copy()
    yr = int(ym[:4])
    org = d['pochodzenie-pojazdu'].fillna('').str.upper()
    abroad = pd.to_numeric(d['data-rejestracji-za-granica'].fillna('').str[:4], errors='coerce')
    d['is_new'] = org.str.startswith('NOWY')
    d['used_same'] = org.str.startswith('UŻYW') & abroad.eq(yr)
    d = d[d.is_new | d.used_same].copy()
    if d.empty:
        return pd.DataFrame()
    dmc = pd.to_numeric(d['dopuszczalna-masa-calkowita'], errors='coerce').fillna(pd.to_numeric(d['max-masa-calkowita'], errors='coerce'))
    d['mma_kg'] = dmc
    k = d['rodzaj-pojazdu']
    seg = pd.Series('Altele', index=d.index); cat = pd.Series('', index=d.index)
    truck = k.isin(['SAMOCHÓD CIĘŻAROWY', 'SAMOCHÓD SPECJALNY'])
    seg[truck & (dmc <= 3500)] = 'N1 (<=3.5t)'; cat[truck & (dmc <= 3500)] = 'N1'
    seg[truck & (dmc > 3500) & (dmc <= 12000)] = 'N2 (3.5-12t)'; cat[truck & (dmc > 3500) & (dmc <= 12000)] = 'N2'
    seg[truck & (dmc > 12000)] = 'N3 Rigide (>12t)'; cat[truck & (dmc > 12000)] = 'N3'
    trac = k.eq('CIĄGNIK SAMOCHODOWY')
    seg[trac] = 'N3 Autotractoare'; cat[trac] = 'N3'
    seg[trac & (dmc <= 12000)] = 'N2 (3.5-12t)'; cat[trac & (dmc <= 12000)] = 'N2'
    bus = k.eq('AUTOBUS')
    seg[bus & (dmc <= 5000)] = 'Microbuze (M2)'; cat[bus & (dmc <= 5000)] = 'M2'
    seg[bus & ~(dmc <= 5000)] = 'Autobuze/autocare (M3)'; cat[bus & ~(dmc <= 5000)] = 'M3'
    semi = k.eq('NACZEPA CIĘŻAROWA')
    seg[semi] = 'Semiremorci (O)'; cat[semi] = 'O4'
    tr = k.isin(['PRZYCZEPA CIĘŻAROWA', 'PRZYCZEPA SPECJALNA', 'PRZYCZEPA LEKKA'])
    heavy = tr & (dmc > 3500)
    seg[heavy] = 'Remorci grele (O3/O4)'; cat[heavy & (dmc > 10000)] = 'O4'; cat[heavy & (dmc <= 10000)] = 'O3'
    seg[tr & ~heavy] = 'Remorci usoare (O1/O2)'; cat[tr & ~heavy & (dmc > 750)] = 'O2'; cat[tr & ~heavy & ~(dmc > 750)] = 'O1'
    d['segment'] = seg; d['cat'] = cat.replace('', '?')
    sub = d['podrodzaj-pojazdu'].fillna('').str.upper().str.strip()
    d['supra'] = sub.map(SUPRA).fillna(sub.str.capitalize()).replace('', 'Altele/nespecificat')
    d.loc[k.eq('CIĄGNIK SAMOCHODOWY'), 'supra'] = 'Autotractor (șa)'
    d.loc[semi & sub.eq(''), 'supra'] = 'Semiremorcă'
    d['fuel_group'] = [fuel(a, b) for a, b in zip(d['rodzaj-paliwa'], d['rodzaj-pierwszego-paliwa-alternatywnego'])]
    d.loc[seg.str.contains('emorc'), 'fuel_group'] = 'Fara motor/N.A.'
    d['brand'] = d['marka'].fillna('').str.upper().str.strip().replace('', 'MARCĂ NECOMPLETATĂ')
    d['model'] = d['model'].fillna('').str.upper().str.strip()
    d.loc[d.model.isin(['', '---']), 'model'] = d['typ'].fillna('').str.upper()
    d['bodybuilder'] = ''
    d['tipo_itv'] = d['typ'].fillna('').str.upper().str[:25]
    d['county'] = d['woj']
    d['kind'] = (~d.is_new).astype(int)
    d['fin'] = 'Nespecificat'
    d['owner'] = 'Necunoscut'
    d['cod_tipo'] = d['rodzaj-pojazdu']
    d['ym'] = ym
    d = d[d.segment.ne('Altele')]
    cols = ['ym', 'segment', 'cat', 'supra', 'kind', 'fin', 'owner', 'brand', 'bodybuilder', 'model', 'tipo_itv',
            'fuel_group', 'county', 'cod_tipo']
    g = d.groupby(cols).size().reset_index(name='count')
    g['mma_avg'] = d.groupby(cols)['mma_kg'].mean().values
    return g


def months_between(a, b):
    y, m = int(a[:4]), int(a[4:]); out = []
    while (y, m) <= (int(b[:4]), int(b[4:])):
        out.append(f'{y}{m:02d}'); m += 1
        if m == 13: y, m = y + 1, 1
    return out


if __name__ == '__main__':
    today = datetime.date.today()
    prev = (today.replace(day=1) - datetime.timedelta(days=1)).strftime('%Y%m')
    if len(sys.argv) > 1:
        a, b = sys.argv[1].split('-'); todo = months_between(a, b); force = True
    else:
        # rularea zilnică: doar ultimele 3 luni (istoricul se încarcă separat, cu europa-pl-backfill.yml)
        p3 = (today.replace(day=1) - datetime.timedelta(days=80)).strftime('%Y%m')
        todo = months_between(p3, prev) if today.day >= 5 else []; force = False
    done, fail = [], []
    t0 = time.time()
    for ym in todo:
        out = f'{DB}/rec_{ym}.parquet'
        refresh = ym == prev and today.day == 20     # luna trecută se reia o dată, pe 20 (înmatriculări întârziate)
        if os.path.exists(out) and not force and not refresh:
            continue
        if time.time() - t0 > 5 * 3600:
            fail.append(ym + '(timp)'); continue
        try:
            g = agg(month(ym), ym)
            g.to_parquet(out, index=False)
            done.append(f'{ym}:{int(g[g.kind == 0]["count"].sum())}')
        except Exception as e:
            fail.append(f'{ym}({e.__class__.__name__}: {str(e)[:120]})')
    print('::notice::Polonia luni: ' + (' '.join(done) or 'niciuna') + ' | eșuate: ' + (' '.join(fail) or '-'))
