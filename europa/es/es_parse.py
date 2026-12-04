"""Spania – DGT microdatos de matriculaciones (mensual), format fix 714 caractere.
Păstrează doar vehiculele comerciale (N1/N2/N3, M2/M3, O) și le agregă.
Usage: python es_parse.py fisier.txt YYYYMM   -> db/rec_YYYYMM.parquet
"""
import sys, os
import pandas as pd

# (nume, start 1-based, lungime) – după MATRICULACIONES_MATRABA.pdf
FIELDS = [('fec_mat', 1, 8), ('marca', 18, 30), ('modelo', 48, 22), ('procedencia', 70, 1), ('cod_tipo', 92, 2),
          ('propulsion', 94, 1), ('peso_max', 112, 6), ('prov', 153, 2), ('clave', 157, 1), ('fec_prim', 171, 8),
          ('nuevo', 179, 1), ('persona', 180, 1), ('renting', 243, 1), ('tipo_itv', 260, 25),
          ('fabricante', 345, 70), ('mma', 421, 6), ('cat', 427, 4), ('carroceria', 431, 4), ('cat_elec', 454, 4),
          ('marca_base', 464, 30)]
PROV = {'A': 'Alicante', 'AB': 'Albacete', 'AL': 'Almería', 'AV': 'Ávila', 'B': 'Barcelona', 'BA': 'Badajoz',
        'BI': 'Bizkaia', 'BU': 'Burgos', 'C': 'A Coruña', 'CA': 'Cádiz', 'CC': 'Cáceres', 'CE': 'Ceuta',
        'CO': 'Córdoba', 'CR': 'Ciudad Real', 'CS': 'Castellón', 'CU': 'Cuenca', 'GC': 'Las Palmas', 'GI': 'Girona',
        'GR': 'Granada', 'GU': 'Guadalajara', 'H': 'Huelva', 'HU': 'Huesca', 'J': 'Jaén', 'L': 'Lleida', 'LE': 'León',
        'LO': 'La Rioja', 'LU': 'Lugo', 'M': 'Madrid', 'MA': 'Málaga', 'ML': 'Melilla', 'MU': 'Murcia',
        'NA': 'Navarra', 'O': 'Asturias', 'OU': 'Ourense', 'P': 'Palencia', 'PM': 'Illes Balears', 'IB': 'Illes Balears',
        'PO': 'Pontevedra', 'S': 'Cantabria', 'SA': 'Salamanca', 'SE': 'Sevilla', 'SG': 'Segovia', 'SO': 'Soria',
        'SS': 'Gipuzkoa', 'T': 'Tarragona', 'TE': 'Teruel', 'TF': 'Santa Cruz de Tenerife', 'TO': 'Toledo',
        'V': 'Valencia', 'VA': 'Valladolid', 'VI': 'Araba/Álava', 'Z': 'Zaragoza', 'ZA': 'Zamora'}
PROP = {'0': 'Benzina', '1': 'Diesel', '2': 'Electric', '3': 'Altul', '4': 'Gaz (GPL/GNC/GNL)', '5': 'Altul',
        '6': 'Gaz (GPL/GNC/GNL)', '7': 'Gaz (GPL/GNC/GNL)', '8': 'Gaz (GPL/GNC/GNL)', '9': 'Hidrogen',
        'A': 'Gaz (GPL/GNC/GNL)', 'B': 'Altul', 'C': 'Diesel'}
# Coduri de caroserie UE (Reg. 2018/858, anexa I, apendice 2) – doar codurile principale
BODY = {'BA': 'Camion (platformă/suprastructură)', 'BB': 'Furgon (van)', 'BC': 'Autotractor (șa)',
        'BD': 'Tractor rutier', 'BE': 'Pick-up', 'BX': 'Șasiu-cabină',
        'DA': 'Semiremorcă', 'DB': 'Remorcă cu proțap', 'DC': 'Remorcă cu axă centrală', 'DE': 'Remorcă cu bară rigidă',
        'SA': 'Autorulotă', 'SB': 'Blindat', 'SC': 'Ambulanță', 'SD': 'Funerar', 'SG': 'Vehicul special – altele',
        'SH': 'Vehicul accesibil scaunelor rulante'}


def parse(path, ym):
    colspecs = [(s - 1, s - 1 + l) for _, s, l in FIELDS]
    d = pd.read_fwf(path, colspecs=colspecs, names=[f[0] for f in FIELDS], dtype=str, skiprows=1,
                    encoding='latin-1', header=None).fillna('')
    for c in d.columns:
        d[c] = d[c].str.strip()
    cat = d.cat.str.upper()
    keep = cat.str.match(r'^(N[123]|M[23]|O[1-4])')
    d = d[keep].copy()
    d['cat'] = d.cat.str.upper()
    yr = int(ym[:4])
    d['first_year'] = pd.to_numeric(d.fec_prim.str[-4:], errors='coerce')
    d['is_new'] = d.nuevo.eq('N')
    d['used_same_year'] = d.nuevo.eq('U') & d.first_year.eq(yr)
    d = d[d.is_new | d.used_same_year]
    # marca: la vehiculele completate de carosier, marca de bază (șasiul) e cea relevantă
    base = d.marca_base.str.upper()
    d['brand'] = d.marca.str.upper()
    d['bodybuilder'] = ''
    m = base.ne('') & base.ne(d.brand)
    d.loc[m, 'bodybuilder'] = d.loc[m, 'brand']
    d.loc[m, 'brand'] = base[m]
    d['mma_kg'] = pd.to_numeric(d.mma, errors='coerce').fillna(pd.to_numeric(d.peso_max, errors='coerce'))
    elec = d.cat_elec.str.upper()
    d['fuel_group'] = d.propulsion.map(PROP).fillna('Altul')
    d.loc[elec.isin(['BEV', 'REEV']), 'fuel_group'] = 'Electric'
    d.loc[elec.isin(['HEV', 'PHEV']), 'fuel_group'] = 'Hibrid'
    d.loc[d.cat.str.startswith('O'), 'fuel_group'] = 'Fara motor/N.A.'
    d['county'] = d.prov.map(PROV).fillna('Necunoscut')
    d['body_code'] = d.carroceria.str.upper().str[:2]
    d['supra'] = d.body_code.map(BODY).fillna('Altele/nespecificat')
    d.loc[d.body_code.str.startswith('C') & d.cat.str.startswith('M'), 'supra'] = 'Autobuz/autocar'
    d['fin'] = d.renting.map({'S': 'Renting'}).fillna('Fără renting')
    d['owner'] = d.persona.map({'X': 'Persoană juridică', 'D': 'Persoană fizică'}).fillna('Necunoscut')
    d['kind'] = (~d.is_new).astype(int)
    # segment, ca la România
    c = d.cat.str[:2]
    seg = pd.Series('Altele', index=d.index)
    seg[c == 'N1'] = 'N1 (<=3.5t)'
    seg[c == 'N2'] = 'N2 (3.5-12t)'
    seg[c == 'N3'] = 'N3 Rigide (>12t)'
    seg[(c == 'N3') & (d.cod_tipo.isin(['81']) | d.body_code.eq('BC'))] = 'N3 Autotractoare'
    seg[c == 'M2'] = 'Microbuze (M2)'
    seg[c == 'M3'] = 'Autobuze/autocare (M3)'
    semi = d.body_code.eq('DA') | (d.body_code.eq('') & d.cod_tipo.str.startswith('S'))
    seg[d.cat.str.match(r'^O[34]')] = 'Remorci grele (O3/O4)'
    seg[d.cat.str.match(r'^O[34]') & semi] = 'Semiremorci (O)'
    seg[d.cat.str.match(r'^O[12]')] = 'Remorci usoare (O1/O2)'
    d['segment'] = seg
    d['model'] = d.modelo.str.upper().str.replace(r'\s+', ' ', regex=True)
    d['ym'] = ym
    cols = ['ym', 'segment', 'cat', 'supra', 'kind', 'fin', 'owner', 'brand', 'bodybuilder', 'model', 'tipo_itv',
            'fuel_group', 'county', 'cod_tipo']
    g = d.groupby(cols).size().reset_index(name='count')
    g['mma_avg'] = d.groupby(cols)['mma_kg'].mean().values
    return g


if __name__ == '__main__':
    path, ym = sys.argv[1], sys.argv[2]
    g = parse(path, ym)
    os.makedirs('db', exist_ok=True)
    g.to_parquet(f'db/rec_{ym}.parquet', index=False)
    n = g[g.kind == 0]
    print(ym, 'randuri', len(g), 'noi', int(n['count'].sum()), 'uzate an curent', int(g[g.kind == 1]['count'].sum()),
          dict(n.groupby('segment')['count'].sum()))
