"""Cehia – Registr silničních vozidel (Ministerstvo dopravy), date deschise: extrasul complet al registrului
(download.dataovozidlech.cz/vypiszregistru/vypisvozidel, regenerat pe 1 ale lunii, ~7 GB).
Citește fișierul în flux (fără să-l salveze), păstrează vehiculele comerciale cu prima înmatriculare în Cehia din 2023
și reconstruiește tot istoricul lunar în db/rec_YYYYMM.parquet.
"""
import os, sys, csv, io, subprocess, collections, datetime
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'db'); os.makedirs(DB, exist_ok=True)
URL = 'https://download.dataovozidlech.cz/vypiszregistru/vypisvozidel'
START = '2023-01-01'
csv.field_size_limit(10 ** 7)

SUPRA = [('TAHAČ', 'Autotractor (șa)'), ('NÁVĚS', 'Semiremorcă'), ('SKŘÍŇ', 'Furgon/dubă închisă'), ('DODÁVK', 'Furgon (van)'),
         ('FURGON', 'Furgon (van)'), ('VALNÍK', 'Platformă/obloane'), ('PLACH', 'Cu prelată'), ('SKLÁP', 'Basculantă'),
         ('CHLAD', 'Frigorific'), ('IZOTERM', 'Izotermă'), ('CISTERN', 'Cisternă'), ('MÍCHAČ', 'Betonieră'),
         ('PICK', 'Pick-up'), ('KONTEJNER', 'Port-container'), ('NOSIČ VÝMĚNNÝCH', 'Caroserie amovibilă'),
         ('ODTAH', 'Transport auto/tractare'), ('PŘEPRAVU VOZIDEL', 'Transport auto/tractare'), ('AUTOMOBILŮ', 'Transport auto/tractare'),
         ('KOMUNÁL', 'Vehicul comunal'), ('POPELÁŘ', 'Gunoieră'), ('JEŘÁB', 'Cu macara'), ('SANIT', 'Ambulanță'),
         ('HASIČ', 'Pompieri'), ('OBYTN', 'Autorulotă'), ('MĚSTSK', 'Autobuz urban'), ('MEZIMĚST', 'Autocar interurban'),
         ('DÁLKOV', 'Autocar turistic'), ('PODVOZEK', 'Șasiu-cabină'), ('SPECIÁL', 'Vehicul special – altele')]


def supra(body, druh):
    t = (body + ' ' + druh).upper()
    for k, v in SUPRA:
        if k in t:
            return v
    return body.strip().capitalize() or 'Altele/nespecificat'


def fuel(p, ev, hy):
    p = (p or '').upper()
    if ev == 'true' or p.startswith('EL'): return 'Electric'
    if hy == 'true' or 'HYBRID' in p: return 'Hibrid'
    if 'VODÍK' in p or 'H2' in p: return 'Hidrogen'
    if any(x in p for x in ('LPG', 'CNG', 'LNG', 'ZEMNÍ PLYN')): return 'Gaz (GPL/GNC/GNL)'
    if p.startswith('NM') or 'NAFTA' in p or 'DIESEL' in p: return 'Diesel'
    if p.startswith('BA') or 'BENZ' in p: return 'Benzina'
    return 'Altul' if p else 'Fara motor/N.A.'


def mass(s):
    try:
        return float(str(s).split('/')[-1].strip() or str(s).split('/')[0].strip())
    except Exception:
        try: return float(str(s).split('/')[0].strip())
        except Exception: return None


def segment(cat, druh, body, m):
    c = cat.upper(); t = (druh + ' ' + body).upper()
    if c.startswith('N1'): return 'N1 (<=3.5t)'
    if c.startswith('N2'): return 'N2 (3.5-12t)'
    if c.startswith('N3'): return 'N3 Autotractoare' if 'TAHAČ' in t else 'N3 Rigide (>12t)'
    if c.startswith('M2'): return 'Microbuze (M2)'
    if c.startswith('M3'): return 'Autobuze/autocare (M3)'
    if c.startswith(('O3', 'O4')): return 'Semiremorci (O)' if 'NÁVĚS' in t else 'Remorci grele (O3/O4)'
    if c.startswith(('O1', 'O2')): return 'Remorci usoare (O1/O2)'
    return None


def main():
    prev = (datetime.date.today().replace(day=1) - datetime.timedelta(days=1)).strftime('%Y%m')
    if os.path.exists(f'{DB}/rec_{prev}.parquet') and '--force' not in sys.argv:
        print(f'::notice::Cehia: luna {prev} e deja procesată, extrasul următor apare pe 1 ale lunii.')
        return
    p = subprocess.Popen(['curl', '-sS', '--compressed', '-m', '7200', URL], stdout=subprocess.PIPE)
    f = io.TextIOWrapper(p.stdout, encoding='utf-8-sig', errors='replace', newline='')
    r = csv.reader(f)
    h = next(r); ix = {k: i for i, k in enumerate(h)}
    need = ['Datum 1. registrace', 'Datum 1. registrace v ČR', 'Druh vozidla', 'Druh vozidla 2. ř.', 'Kategorie vozidla',
            'Tovární značka', 'Obchodní označení', 'Typ', 'Palivo', 'Plně elektrické vozidlo', 'Hybridní vozidlo',
            'Výrobce karoserie', 'Největší technicky přípustná/povolená hmotnost [kg]', 'Status']
    miss = [k for k in need if k not in ix]
    if miss:
        raise SystemExit(f'::error::Cehia: coloane lipsă în extras: {miss}')
    I = [ix[k] for k in need]
    cnt = collections.Counter(); mm = collections.defaultdict(float); n_all = 0
    for row in r:
        n_all += 1
        if len(row) < len(h) - 5:
            continue
        d1, dcz, druh, body, cat, brand, obch, typ, pal, ev, hy, karos, hm, st = (row[i] for i in I)
        if dcz < START or not cat or cat[0] not in 'NMO' or cat.startswith('M1'):
            continue
        seg = segment(cat, druh, body, None)
        if not seg:
            continue
        ym = dcz[:4] + dcz[5:7]
        kind = 0 if (not d1 or d1 == dcz or d1[:7] == dcz[:7]) else (1 if d1[:4] == dcz[:4] else 2)
        if kind == 2:
            continue                                   # import uzat, înmatriculat inițial în alt an
        model = (obch or typ).upper().strip()[:30]
        fu = 'Fara motor/N.A.' if cat.startswith('O') else fuel(pal, ev.lower(), hy.lower())
        key = (ym, seg, cat.upper(), supra(body, druh), kind, brand.upper().strip() or 'NESPECIFICAT',
               karos.upper().strip()[:40] if karos.upper().strip() and karos.upper().strip() not in brand.upper() else '',
               model, typ.upper().strip()[:25], fu)
        cnt[key] += 1
        m = mass(hm)
        if m: mm[key] += m
    p.wait()
    print(f'::notice::Cehia: {n_all} rânduri în extras, {sum(cnt.values())} vehicule comerciale din {START[:4]}')
    if n_all < 1_000_000:
        raise SystemExit('::error::Cehia: extrasul pare incomplet, nu public.')
    cols = ['ym', 'segment', 'cat', 'supra', 'kind', 'brand', 'bodybuilder', 'model', 'tipo_itv', 'fuel_group']
    df = pd.DataFrame([list(k) + [v, (mm[k] / v if mm.get(k) else None)] for k, v in cnt.items()], columns=cols + ['count', 'mma_avg'])
    df['fin'] = 'Nespecificat'; df['owner'] = 'Necunoscut'; df['county'] = 'Cehia'; df['cod_tipo'] = ''
    cur = datetime.date.today().strftime('%Y%m')
    df = df[df.ym < cur]                               # luna în curs e incompletă
    for ym, g in df.groupby('ym'):
        g.to_parquet(f'{DB}/rec_{ym}.parquet', index=False)
    print('::notice::Cehia luni: ' + ' '.join(f'{ym}:{int(g[g.kind == 0]["count"].sum())}' for ym, g in df.groupby('ym')))


if __name__ == '__main__':
    main()
