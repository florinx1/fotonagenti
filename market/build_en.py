"""English, encrypted copy of the DGPCI market data for market/index.html.

Reads data/dgpci.json, translates the Romanian labels, gzips it and encrypts it
to the public key in market/keys.json (ECDH P-256 + HKDF-SHA256 + AES-256-GCM).
No secret is needed here: only a viewer whose password unwraps the private key
(see market/users.py) can decrypt market/data.bin in the browser.

Run:  python market/build_en.py
"""
import base64, gzip, hashlib, json, os, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'data', 'dgpci.json')
KEYS = os.path.join(ROOT, 'market', 'keys.json')
OUT = os.path.join(ROOT, 'market', 'data.bin')
INFO = b'icg-market-v1'

SEG = {
    'N1 (<=3.5t)': 'N1 · LCV ≤3.5 t', 'N2 (3.5-12t)': 'N2 · trucks 3.5–12 t',
    'N3 Rigide (>12t)': 'N3 · rigid trucks >12 t', 'N3 Autotractoare': 'N3 · tractor units',
    'Microbuze (M2)': 'M2 · minibuses', 'Autobuze/autocare (M3)': 'M3 · buses/coaches',
    'Speciale': 'Special vehicles', 'Semiremorci (O)': 'Semi-trailers',
    'Remorci grele (O3/O4)': 'Heavy trailers O3/O4', 'Remorci usoare (O1/O2)': 'Light trailers O1/O2',
}
FUEL = {'Diesel': 'Diesel', 'Electric': 'Electric', 'Hibrid': 'Hybrid', 'Benzina': 'Petrol',
        'Gaz (GPL/GNC/GNL)': 'Gas (LPG/CNG/LNG)', 'Hidrogen': 'Hydrogen', 'Altul': 'Other',
        'Fara motor/N.A.': 'No engine / N.A.'}
BODY = {'Furgon (van)': 'Van', 'Pick-up': 'Pick-up', 'Platformă/prelată': 'Flatbed/curtain',
        'Frigorific/izoterm': 'Refrigerated/insulated', 'Basculantă': 'Tipper',
        'Transport auto': 'Car transporter', 'Altele': 'Other'}
FIN = {'Achiziție directă': 'Direct purchase', 'Leasing': 'Leasing', 'Altele': 'Other'}
COMB = {'MOTORINA': 'DIESEL', 'ELECTRIC': 'ELECTRIC', 'BENZINA': 'PETROL'}
OWNER = {'COMPANIE': 'Company', 'PERSOANA FIZICA': 'Private person'}
SUPRA = {
    'Alte activități': 'Other activities', 'Ambulanță': 'Ambulance', 'Apicola': 'Beekeeping',
    'Articulat, fara etaj': 'Articulated, single-deck',
    'Articulat, podea coborata, fara': 'Articulated, low-floor, single-deck',
    'Articulat, podea coborata, fara etaj': 'Articulated, low-floor, single-deck',
    'Autoremorcher': 'Tow truck', 'Autorulantă': 'Mobile shop', 'Autorulotă': 'Motor caravan',
    'Autotractor': 'Tractor unit', 'Autoșasiu': 'Chassis cab', 'Basculantă': 'Tipper',
    'Berlina': 'Saloon', 'Betonieră': 'Concrete mixer', 'Blindat': 'Armoured', 'Break': 'Estate',
    'Camion': 'Truck', 'Camion cu macara': 'Truck with crane', 'Camionetă pick-up': 'Pick-up',
    'Carlig ridicator': 'Hook lift', 'Caroserie amovibilă': 'Swap body',
    'Cisternă': 'Tanker', 'Cisternă mărfuri periculoase': 'Tanker, dangerous goods',
    'Compresor': 'Compressor', 'Cu caroserie amovibila': 'With swap body',
    'Cu cârlig ridicător': 'With hook lift', 'Cu etaj': 'Double-deck',
    'Cu podea coborata': 'Low-floor', 'Cu podea coborata fara etaj': 'Low-floor, single-deck',
    'Cu podea coborata, cu etaj': 'Low-floor, double-deck',
    'Cu podea coborata, fara etaj': 'Low-floor, single-deck', 'Cu prelată': 'Curtainsider',
    'Cu temperatură controlată': 'Temperature-controlled', 'Dispozitiv de forare': 'Drilling rig',
    'Dolly': 'Dolly', 'Electro': 'Electric equipment', 'Fara acoperis, cu etaj': 'Open-top, double-deck',
    'Fara acoperis, fara etaj': 'Open-top, single-deck', 'Fara etaj': 'Single-deck',
    'Frigorifica': 'Refrigerated', 'Funerar': 'Hearse', 'Furgon': 'Box van',
    'Gunoieră': 'Refuse collector', 'Izotermă': 'Insulated', 'Laborator': 'Laboratory',
    'Macara': 'Crane', 'Macara mobilă': 'Mobile crane', 'Magazin': 'Shop', 'Nespecificat': 'Not specified',
    'Obloane rabatabile': 'Drop-side', 'Platformă': 'Platform', 'Platformă de lucru aeriană': 'Aerial work platform',
    'Podea coborata': 'Low-floor', 'Podea flotanta': 'Walking floor', 'Pompa pentru beton': 'Concrete pump',
    'Pompieră': 'Fire engine', 'Pompă': 'Pump', 'Rulota': 'Caravan',
    'Semiremorca de legatura': 'Link semi-trailer', 'Sondare': 'Survey/drilling',
    'Specializata in alte transporturi': 'Other specialised transport', 'Standard': 'Standard',
    'Stropitoare': 'Water sprinkler', 'Suprastructura inchisa': 'Closed body',
    'Suprastructură deschisă': 'Open body', 'Transport ambarcatiuni': 'Boat transporter',
    'Transport animale': 'Livestock transporter', 'Transport auto': 'Car transporter',
    'Transport butelii': 'Gas cylinder transporter', 'Transport ciment': 'Cement transporter',
    'Transport containere': 'Container carrier', 'Transport echipamente multiple': 'Multi-equipment transporter',
    'Transport furaje': 'Feed transporter', 'Transport geamuri': 'Glass transporter',
    'Transport incarcaturi indivizibile': 'Indivisible loads', 'Transport lemn': 'Timber transporter',
    'Transport materiale lungi': 'Long loads', 'Transport planoare': 'Glider transporter',
    'Transport vehicule': 'Vehicle transporter', 'Turn': 'Tower', 'Utilitara camion': 'Utility truck',
    'Vehicul accesibil scaunelor rul': 'Wheelchair-accessible',
    'Vehicul accesibil scaunelor rulante': 'Wheelchair-accessible',
    'Vehicul curatare strazi/canal': 'Street/sewer cleaner',
    'Vehicul curățare străzi/canalizări': 'Street/sewer cleaner', 'Vehicul de recuperare': 'Recovery vehicle',
    'Vehicul incomplet': 'Incomplete vehicle', 'Vehicul scara': 'Ladder truck', 'Vehicul-scara': 'Ladder truck',
    'Vidanjă': 'Vacuum tanker', 'Încărcături excepționale': 'Exceptional loads',
}
META = {
    'source': 'DGPCI (Romanian Directorate for Driving Licences and Vehicle Registration) – detailed list of registered vehicles',
    'note': ('New vehicles (first registration as new) plus vehicles registered as used but first registered '
             'abroad in the same year as their Romanian registration (practically new, e.g. brought in via '
             'another EU importer); these can be filtered separately. Segmentation by EU vehicle category '
             '(N1/N2/N3, M2/M3, O). Passenger cars (M1) are not included in the commercial-vehicle market.'),
}


def tr(m, v, missing):
    if v in m:
        return m[v]
    missing.add(v)
    return v


def translate(d):
    miss = set()
    d['segLabel'] = {k: tr(SEG, k, miss) for k in d['seg']}
    d['fuels'] = [tr(FUEL, x, miss) for x in d['fuels']]
    d['bodies'] = [tr(BODY, x, miss) for x in d['bodies']]
    d['fins'] = [tr(FIN, x, miss) for x in d['fins']]
    d['supras'] = [SUPRA.get(x, x) for x in d['supras']]
    miss |= {x for x in d['supras'] if x not in SUPRA.values()}
    for r in d['foton']:
        r['comb'] = COMB.get(r.get('comb', ''), r.get('comb', ''))
        r['supra'] = SUPRA.get(r.get('supra') or '', r.get('supra') or '')
        r['fin'] = FIN.get(r.get('fin') or '', r.get('fin') or '')
        r['detinator'] = OWNER.get(r.get('detinator') or '', r.get('detinator') or '')
    d['meta'] = dict(d['meta'], **META)
    if miss:  # a new DGPCI label: shown in Romanian until added above
        print('build_en: untranslated labels kept as is:', sorted(miss), file=sys.stderr)
    return d


def b64(b):
    return base64.b64encode(b).decode()


def main():
    keys = json.load(open(KEYS))
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), base64.b64decode(keys['pub']))
    data = translate(json.load(open(SRC, encoding='utf-8')))
    plain = gzip.compress(json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), 9, mtime=0)
    h = hashlib.sha256(plain + keys['pub'].encode()).hexdigest()
    if os.path.exists(OUT) and json.load(open(OUT)).get('h') == h:
        print('build_en: market/data.bin already up to date')
        return
    eph = ec.generate_private_key(ec.SECP256R1())
    shared = eph.exchange(ec.ECDH(), pub)
    key = HKDF(hashes.SHA256(), 32, b'\x00' * 32, INFO).derive(shared)
    iv = os.urandom(12)
    ct = AESGCM(key).encrypt(iv, plain, None)
    epk = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    out = {'v': 1, 'h': h, 'last': data['meta']['last'], 'epk': b64(epk), 'iv': b64(iv), 'ct': b64(ct)}
    with open(OUT, 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    print('build_en: market/data.bin written, data up to', data['meta']['last'], f'({len(ct)//1024} KB)')


if __name__ == '__main__':
    main()
