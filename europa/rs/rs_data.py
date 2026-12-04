"""Serbia – RZS (Republički zavod za statistiku), comunicatele trimestriale „Prvi put registrovana drumska motorna
i priključna vozila”. Site-ul RZS blochează serverele GitHub, așa că cifrele se introduc aici, din comunicate,
o dată pe trimestru (comunicatul apare la ~2 luni după trimestru). „nou” = fabricat în anul curent.
Usage: python europa/rs/rs_data.py  -> data/eu_rs.json
"""
import json, datetime, os

TYPES = {'Teretna vozila': 'Camioane și autoutilitare (inclusiv autotractoare)', 'Autobusi': 'Autobuze și microbuze',
         'Priključna vozila': 'Remorci și semiremorci', 'Specijalna vozila': 'Vehicule speciale'}
# trimestru: {tip: (total, din care fabricate în anul curent sau None)}
Q = {
    '2025-T2': {'Teretna vozila': (6284, 1037), 'Autobusi': (342, 141)},
    '2025-T3': {'Teretna vozila': (5884, None), 'Autobusi': (168, None), 'Priključna vozila': (2591, None), 'Specijalna vozila': (246, None)},
    '2026-T1': {'Teretna vozila': (5243, None)},
    '2026-T2': {'Teretna vozila': (5923, 995), 'Autobusi': (201, 74)},
    '2026-T3': {'Teretna vozila': (5432, 1288), 'Autobusi': (166, 63), 'Priključna vozila': (2670, 1760), 'Specijalna vozila': (296, 110)},
}
SURSE = ['https://publikacije.stat.gov.rs/G2026/HtmlE/G20261333.html (T3 2026 și T3 2025)',
         'Comunicatul RZS pentru T2 2026 (11.09.2026), cifre preluate din presa de specialitate (balkanfleet.com)']
qs = sorted(Q)
out = dict(meta=dict(tara='Serbia', cod='rs', simple=True, bloc='total',
                     sursa='RZS – Republički zavod za statistiku, comunicate trimestriale (date de la Ministerul de Interne)',
                     url='https://www.stat.gov.rs/sr-Latn/oblasti/saobracaj-i-telekomunikacije/registrovana-vozila',
                     nota='Vehicule înmatriculate prima dată în Serbia. „Noi” = fabricate în anul curent; restul (inclusiv cele fabricate '
                          'în anul anterior) apar la „uzate”. RZS publică doar totaluri pe tip, fără mărci; cifrele se completează manual '
                          'din comunicate, iar unde lipsește un comunicat apare „—”.',
                     surse=SURSE, generat=datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d %H:%M UTC')),
           quarters=qs, types=list(TYPES), typeLabel=TYPES,
           total={t: [Q[q].get(t, (None, None))[0] for q in qs] for t in TYPES},
           nou={t: [Q[q].get(t, (None, None))[1] for q in qs] for t in TYPES},
           uzat={t: [(Q[q][t][0] - Q[q][t][1]) if t in Q[q] and Q[q][t][1] is not None else None for q in qs] for t in TYPES})
os.makedirs('data', exist_ok=True)
json.dump(out, open('data/eu_rs.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('eu_rs.json', qs)
