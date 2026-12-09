"""Construiește data/eu_<tara>.json pentru europa.html din europa/<tara>/db/rec_*.parquet.
Usage: python europa/build_eu.py es
"""
import sys, os, glob, json, datetime, re
import pandas as pd
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'dgpci'))
from brands import norm_brand, CHINESE

CC = sys.argv[1]
META = {
    'es': dict(tara='Spania', sursa='DGT – Dirección General de Tráfico, microdatos de matriculaciones (lunar)',
               url='https://www.dgt.es/menusecundario/dgt-en-cifras/', regiune='Provincii',
               regiuneNota='Provincia de domiciliu a vehiculului (societățile de renting apar adesea la sediu, de ex. Madrid)',
               fin='Renting', finNota='Vehicule înmatriculate cu indicativ de renting în registrul DGT · cota de renting pe mărci',
               nota='Vehicule noi + vehicule înscrise ca uzate cu prima înmatriculare în același an. '
                    'La vehiculele finalizate de carosieri se ia marca șasiului (marca de bază).'),
    'pl': dict(tara='Polonia', sursa='CEPiK – Centralna Ewidencja Pojazdów, Ministerstwo Cyfryzacji (API date deschise)',
               url='https://api.cepik.gov.pl', regiune='Voievodate',
               regiuneNota='Voievodatul în care a fost înmatriculat vehiculul',
               fin=None, finNota='',
               nota='Vehicule înmatriculate prima dată în Polonia: noi + importate uzate cu prima înmatriculare (în străinătate) '
                    'în același an, fără remorcile ușoare (O1/O2). Segmentul se stabilește după tipul de vehicul CEPiK și masa maximă autorizată '
                    '(N1 ≤3,5 t, N2 ≤12 t, autobuze ≤5 t = M2). CEPiK nu publică varianta de teren (G) și nici datele de leasing.'),
    'cz': dict(tara='Cehia', sursa='Registr silničních vozidel – Ministerstvo dopravy ČR (date deschise, extras lunar)',
               url='https://dataovozidlech.cz', regiune=None, regiuneNota='',
               fin=None, finNota='',
               nota='Vehicule înmatriculate prima dată în Cehia: noi + importate uzate cu prima înmatriculare în același an. '
                    'Extrasul registrului nu conține regiunea și nici datele de leasing. Luna se stabilește după data primei '
                    'înmatriculări în Cehia; vehiculele radiate ulterior sunt incluse.'),
}[CC]
base = os.path.join(os.path.dirname(__file__), CC)
d = pd.concat([pd.read_parquet(p) for p in sorted(glob.glob(f'{base}/db/rec_*.parquet'))], ignore_index=True)
d['brand_n'] = [norm_brand(b, m, c) for b, m, c in zip(d.brand, d.model, d.cat)]
# marcă necompletată în registru (frecvent în CEPiK): se deduce din model, doar dacă modelul e clar al unei singure mărci
NEC = 'MARCĂ NECOMPLETATĂ'
_mk = d.model.fillna('').str.upper().str.strip()
_ok = (d.brand_n != NEC) & (_mk.str.len() >= 3) & ~_mk.str.fullmatch(r'[\d\s/.,-]*')
_t = d[_ok].assign(mk=_mk[_ok]).groupby(['mk', 'brand_n'])['count'].sum().reset_index()
_t['tot'] = _t.groupby('mk')['count'].transform('sum')
_t = _t[(_t['count'] / _t.tot >= 0.9) & (_t.tot >= 20)]
_map = dict(zip(_t.mk, _t.brand_n))
_nec = d.brand_n == NEC
d.loc[_nec, 'brand_n'] = _mk[_nec].map(_map).fillna(NEC)
m = d.model.fillna('').str.upper().str.replace(r'[.,;].*$', '', regex=True).str.replace(r'\s+BJ\w.*$', '', regex=True).str.strip()
d['model_k'] = m.str[:30].replace('', 'Nespecificat')

SEG = ['N1 (<=3.5t)', 'N2 (3.5-12t)', 'N3 Rigide (>12t)', 'N3 Autotractoare', 'Microbuze (M2)', 'Autobuze/autocare (M3)',
       'Semiremorci (O)', 'Remorci grele (O3/O4)', 'Remorci usoare (O1/O2)']
SEGL = {'N1 (<=3.5t)': 'N1 · LCV ≤3,5 t', 'N2 (3.5-12t)': 'N2 · camioane 3,5–12 t', 'N3 Rigide (>12t)': 'N3 · camioane rigide >12 t',
        'N3 Autotractoare': 'N3 · autotractoare', 'Microbuze (M2)': 'M2 · microbuze', 'Autobuze/autocare (M3)': 'M3 · autobuze/autocare',
        'Semiremorci (O)': 'Semiremorci', 'Remorci grele (O3/O4)': 'Remorci grele O3/O4', 'Remorci usoare (O1/O2)': 'Remorci ușoare O1/O2'}
d = d[d.segment.isin(SEG)]
# pick-up: DGT codifică multe pick-up-uri (ex. Ford Ranger) ca „BA camion”; le recunoaștem și după model, ca la România
PICKUP_RX = r'RANGER|HILUX|AMAROK|\bBTF\b|D-?MAX|MUSSO|\bT60\b|\bT90\b|TUNLAND|GLADIATOR|L200|TRITON|NAVARA|DUSTER PICK|\bRAM\b|T9EV|\bKP\d|\bPOER\b|CANNON|RIDDARA|SHARK'
d.loc[d.segment.eq('N1 (<=3.5t)') & d.model.fillna('').str.upper().str.contains(PICKUP_RX, regex=True), 'supra'] = 'Pick-up'
FUELS = ['Diesel', 'Electric', 'Hibrid', 'Benzina', 'Gaz (GPL/GNC/GNL)', 'Hidrogen', 'Altul', 'Fara motor/N.A.']
d.loc[~d.fuel_group.isin(FUELS), 'fuel_group'] = 'Altul'
# modelele rare (sub 3 bucăți în toată perioada, per marcă) se strâng în „Altele”
mc = d.groupby(['brand_n', 'model_k'])['count'].transform('sum')
d.loc[mc < 10, 'model_k'] = 'Altele'

bc = d.groupby('brand_n')['count'].transform('sum')
d.loc[(bc < 5) & ~d.brand_n.isin(['FOTON', 'FOTON CAVAN']), ['brand_n', 'model_k']] = ['Alte mărci (sub 5 buc.)', 'Altele']
months = sorted(d.ym.unique())
ix = lambda l: {v: i for i, v in enumerate(l)}
brands = sorted(d.brand_n.unique()); models = sorted(d.model_k.unique()); counties = sorted(d.county.unique())
supras = sorted(d.supra.unique()); cats = sorted(d.cat.unique()); fins = sorted(d.fin.unique()); owners = sorted(d.owner.unique())
I = dict(ym=ix(months), s=ix(SEG), b=ix(brands), m=ix(models), c=ix(counties), f=ix(FUELS), u=ix(supras), e=ix(cats),
         fi=ix(fins), ow=ix(owners))
g = d.groupby(['ym', 'segment', 'brand_n', 'model_k', 'fuel_group', 'kind', 'cat', 'supra', 'fin'])['count'].sum().reset_index()
cube = [[I['ym'][r.ym], I['s'][r.segment], I['b'][r.brand_n], I['m'][r.model_k], I['f'][r.fuel_group], int(r.kind),
         I['e'][r.cat], I['u'][r.supra], I['fi'][r.fin], int(r.count)] for r in g.itertuples()]
gc = d.groupby(['ym', 'segment', 'county', 'brand_n', 'kind'])['count'].sum().reset_index()
cty = [[I['ym'][r.ym], I['s'][r.segment], I['c'][r.county], I['b'][r.brand_n], int(r.kind), int(r.count)] for r in gc.itertuples()]
fot = d[d.brand_n.isin(['FOTON', 'FOTON CAVAN'])]
fot = fot.groupby(['ym', 'brand', 'bodybuilder', 'model', 'tipo_itv', 'cat', 'fuel_group', 'county', 'kind', 'fin', 'owner'])['count'].sum().reset_index()
foton = [dict(ym=r.ym, marca=r.brand, carosier=r.bodybuilder, model=r.model, tip=r.tipo_itv, cat=r.cat, comb=r.fuel_group,
              regiune=r.county, nou=int(r.kind) == 0, fin=r.fin, detinator=r.owner, n=int(r.count)) for r in fot.itertuples()]
out = dict(meta=dict(META, cod=CC, generat=datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC'),
                     cols='ym,s,b,m,f,k,e,u,fi,n'),
           months=months, seg=SEG, segLabel=SEGL, brands=brands, models=models, counties=counties, fuels=FUELS,
           supras=supras, eucats=cats, fins=fins, owners=owners, chinese=sorted(set(brands) & CHINESE),
           cube=cube, cty=cty, foton=foton)
os.makedirs('data', exist_ok=True)
with open(f'data/eu_{CC}.json', 'w', encoding='utf-8') as f:
    json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
tot = d[d.kind == 0].groupby('ym')['count'].sum()
print(f'eu_{CC}.json', len(cube), 'rânduri cub,', os.path.getsize(f"data/eu_{CC}.json") // 1024, 'KB; noi pe lună (ultimele 3):',
      dict(tot.tail(3)), '; FOTON total:', int(fot['count'].sum()))
