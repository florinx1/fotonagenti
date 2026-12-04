"""Spania: descarcă lunile lipsă din DGT (microdatos), le parsează în db/, apoi reconstruiește data/eu_es.json.
Rulează din rădăcina repo-ului (GitHub Actions). Variabile: ES_FROM (implicit 202301), ES_FORCE=1 reia tot.
"""
import os, subprocess, zipfile, glob, datetime, sys, shutil
sys.path.insert(0, os.path.dirname(__file__))
from es_parse import parse

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'db'); os.makedirs(DB, exist_ok=True)
start = os.environ.get('ES_FROM', '202301'); force = os.environ.get('ES_FORCE') == '1'
today = datetime.date.today()
months = []
y, m = int(start[:4]), int(start[4:])
while (y, m) < (today.year, today.month):
    months.append(f'{y}{m:02d}'); m += 1
    if m == 13: y, m = y + 1, 1
done, missing = [], []
for ym in months:
    out = f'{DB}/rec_{ym}.parquet'
    if os.path.exists(out) and not force:
        continue
    y, m = ym[:4], int(ym[4:])
    tmp = f'/tmp/es_{ym}'; shutil.rmtree(tmp, ignore_errors=True); os.makedirs(tmp)
    ok = False
    for mm in (str(m), f'{m:02d}'):
        url = f'https://www.dgt.es/microdatos/salida/{y}/{mm}/vehiculos/matriculaciones/export_mensual_mat_{ym}.zip'
        r = subprocess.run(['curl', '-sS', '-f', '-m', '900', '-o', f'{tmp}/f.zip', url])
        if r.returncode == 0 and zipfile.is_zipfile(f'{tmp}/f.zip'):
            ok = True; break
    if not ok:
        missing.append(ym); continue
    with zipfile.ZipFile(f'{tmp}/f.zip') as z:
        z.extractall(f'{tmp}/x')
    txt = [p for p in glob.glob(f'{tmp}/x/**/*', recursive=True) if os.path.isfile(p)]
    g = parse(max(txt, key=os.path.getsize), ym)
    g.to_parquet(out, index=False)
    n = int(g[g.kind == 0]['count'].sum())
    done.append(f'{ym}:{n}')
    shutil.rmtree(tmp, ignore_errors=True)
print('::notice::Spania luni noi: ' + (' '.join(done) or 'niciuna') + ' | indisponibile încă: ' + (' '.join(missing) or '-'))
