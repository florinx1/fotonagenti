"""Manage logins for market/index.html (English market analysis).

Each user gets the same private key, wrapped with a key derived from their own
password (PBKDF2-SHA256 + AES-256-GCM). Usernames are stored only as hashes.
Passwords are never stored in the repo.

  python market/users.py init  <user>               # first time: new key pair + first user
  python market/users.py add   <existing> <new>     # add a user (asks the existing user's password)
  python market/users.py remove <user>
  python market/users.py list                       # number of users

Passwords are asked interactively; press Enter on the new-user prompt to get a
generated one. After any change, commit market/keys.json.
"""
import base64, getpass, hashlib, json, os, secrets, sys
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

KEYS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'keys.json')
ITER = 310000
b64 = lambda b: base64.b64encode(b).decode()
ub64 = base64.b64decode


def uid(user):
    return hashlib.sha256(('icg-market|' + user.strip().lower()).encode()).hexdigest()


def kek(password, salt):
    return PBKDF2HMAC(hashes.SHA256(), 32, salt, ITER).derive(password.encode('utf-8'))


def wrap(pkcs8, password):
    salt, iv = os.urandom(16), os.urandom(12)
    return {'s': b64(salt), 'i': ITER, 'iv': b64(iv), 'w': b64(AESGCM(kek(password, salt)).encrypt(iv, pkcs8, None))}


def unwrap(entry, password):
    return AESGCM(kek(password, ub64(entry['s']))).decrypt(ub64(entry['iv']), ub64(entry['w']), None)


def gen_password():
    a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    return '-'.join(''.join(secrets.choice(a) for _ in range(5)) for _ in range(4))


def ask_new(user):
    p = os.environ.get('MARKET_NEW_PASSWORD') or getpass.getpass(f'Password for {user} (Enter = generate): ')
    if not p:
        p = gen_password()
        print(f'Generated password for {user}: {p}')
    if len(p) < 10:
        sys.exit('Password must have at least 10 characters.')
    return p


def load():
    return json.load(open(KEYS))


def save(k):
    with open(KEYS, 'w') as f:
        json.dump(k, f, indent=1)
    print('market/keys.json updated – commit it.')


def main(a):
    if not a:
        sys.exit(__doc__)
    cmd = a[0]
    if cmd == 'init':
        if os.path.exists(KEYS):
            sys.exit('keys.json exists already; use "add".')
        priv = ec.generate_private_key(ec.SECP256R1())
        pkcs8 = priv.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        pub = priv.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        save({'v': 1, 'pub': b64(pub), 'users': {uid(a[1]): wrap(pkcs8, ask_new(a[1]))}})
    elif cmd == 'add':
        k = load()
        e = k['users'].get(uid(a[1]))
        if not e:
            sys.exit('Unknown existing user.')
        pw = os.environ.get('MARKET_ADMIN_PASSWORD') or getpass.getpass(f'Password of {a[1]}: ')
        pkcs8 = unwrap(e, pw)
        k['users'][uid(a[2])] = wrap(pkcs8, ask_new(a[2]))
        save(k)
    elif cmd == 'remove':
        k = load()
        if k['users'].pop(uid(a[1]), None) is None:
            sys.exit('Unknown user.')
        save(k)
    elif cmd == 'list':
        print(len(load()['users']), 'user(s)')
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
