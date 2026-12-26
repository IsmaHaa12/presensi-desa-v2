"""One-generation synthetic inventory pilot. No live database or recovery credentials."""
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import sys
from contextlib import ExitStack, contextmanager
from pathlib import Path

from safe_files import Rejected, require, workspace, checkout
from bounded import capture

HERE = Path(__file__).absolute().parent
OBJECT = re.compile(r'attendance-[0-9a-f]{32}\.jpg')
HASH = re.compile(r'[0-9a-f]{64}')
MAX_ROWS, MAX_FILE, MAX_TOTAL = 32, 256 * 1024, 4 * 1024**2
META = 64 * 1024
FORMAT = 'sipdes.synthetic.inventory.v1'
LIMIT = 16 * 1024**2  # Per run, including fixtures; well below the owner ceiling.


def packed(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('ascii')


def unpack(data):
    def unique(pairs):
        result = dict(pairs)
        require(len(result) == len(pairs), 'Duplicate JSON field.')
        return result
    require(len(data) <= META, 'Inventory exceeds pilot limit.')
    return json.loads(data, object_pairs_hook=unique)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def enc(data):
    return base64.b64encode(data).decode('ascii')


def crypto(op, **args):
    # Private, bounded IPC. Never inherit application secrets or Node debug/preload settings.
    node = shutil.which('node')
    env = {k: os.environ[k] for k in ('SystemRoot', 'SYSTEMROOT', 'PATH') if k in os.environ}
    return unpack(capture([node, '--disable-warning=ExperimentalWarning', HERE / 'crypto.mjs'],
                          data=packed(dict(op=op, **args)), env=env, limit=META))


def validate(rows):
    require(type(rows) is list and len(rows) <= MAX_ROWS, 'Invalid inventory size.')
    expected = {}
    total = 0
    for row in rows:
        require(type(row) is dict and set(row) == {'object_key', 'mime', 'byte_size', 'sha256'},
                'Invalid inventory fields.')
        key, size = row['object_key'], row['byte_size']
        require(type(key) is str and OBJECT.fullmatch(key) and key not in expected, 'Unsafe or duplicate evidence key.')
        require(type(size) is int and 0 < size <= MAX_FILE and row['mime'] == 'image/jpeg'
                and type(row['sha256']) is str and HASH.fullmatch(row['sha256']), 'Invalid evidence metadata.')
        total += size
        require(total <= MAX_TOTAL, 'Inventory exceeds pilot limit.')
        expected[key] = row
    return expected


def reconcile(source, rows):
    expected = validate(rows)
    require(source.names(MAX_ROWS) == expected.keys(), 'Serving root and database differ.')
    for name, row in expected.items():
        data = source.read(name, row['byte_size'])
        require(len(data) == row['byte_size'] and digest(data) == row['sha256'], 'Evidence integrity mismatch.')
    require(source.names(MAX_ROWS) == expected.keys(), 'Serving root changed during capture.')


def approved_fixture(directory):
    data = directory.read('synthetic.jpg', 387)
    require(digest(data) == 'f64c78cf7bc1a98ed3dd9ac19eab263cb2d3e81521ba4e37dfe8bb743d7f8205',
            'Unapproved synthetic fixture.')
    return data


def fixture(source):
    with checkout() as repo, repo.child('scripts', private=False) as scripts, \
            scripts.child('recovery-pilot', private=False) as directory:
        data = approved_fixture(directory)
    key = 'attendance-' + secrets.token_hex(16) + '.jpg'
    source.write_once(key, data)
    return dict(object_key=key, mime='image/jpeg', byte_size=len(data), sha256=digest(data))


def local_rows(row):
    # A fresh, in-memory relational fixture. There is deliberately no path/DSN parameter.
    with sqlite3.connect(':memory:') as db:
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE attendance_evidence(object_key TEXT, mime TEXT, byte_size INT, sha256 TEXT)')
        db.execute('INSERT INTO attendance_evidence VALUES (:object_key,:mime,:byte_size,:sha256)', row)
        db.execute('PRAGMA query_only = ON')
        return [dict(r) for r in db.execute(
            'SELECT object_key, mime, byte_size, sha256 FROM attendance_evidence ORDER BY object_key LIMIT 33')]


@contextmanager
def disposable():
    with ExitStack() as stack:
        repo = stack.enter_context(workspace(create=True))
        # Refuse accumulation of earlier runs, including concurrent processes: exclusive slots.
        # Each slot is single-use. Unknown directories are never adopted or removed.
        require(shutil.disk_usage(repo.path).free >= LIMIT, 'Insufficient free pilot storage.')
        for slot in range(8):
            name = f'r3b-synthetic-{slot}'
            if not os.path.lexists(repo.path / name):
                break
        else:
            raise Rejected('Disposable pilot slots exhausted.')
        root = stack.enter_context(repo.child(name, create=True))
        dirs = {name: stack.enter_context(root.child(name, create=True)) for name in
                ('source', 'destination', 'operator', 'custodian', 'deputy', 'records-authority')}
        yield dirs


class Generation:
    def __init__(self, dirs):
        self.dirs = dirs
        self.generation = secrets.token_hex(16)
        self.key = enc(secrets.token_bytes(32))
        self.operator = crypto('identity')
        self.custodian = crypto('identity')
        self.context = dict(format=FORMAT, generation=self.generation, environment='same-host-synthetic',
                            archive_key_version='synthetic-' + self.generation)
        # External public anchors, independent receipt and per-generation synthetic escrow.
        trust = dict(context=self.context, operator=self.operator['public'], custodian=self.custodian['public'])
        dirs['deputy'].write_once('trust.json', packed(trust))
        self.verifier = Verifier(dirs, digest(packed(trust)))
        dirs['operator'].write_once('identity.json', packed(dict(identity='synthetic-operator',
                                                                 public=self.operator['public'])))
        dirs['custodian'].write_once('escrow.json', packed(dict(key=self.key, version=self.context['archive_key_version'])))
        dirs['records-authority'].write_once('scope.json', packed(dict(identity='synthetic-records-authority',
                                                    purpose='inventory-only', dispositions=[])))

    def signed(self, body, identity):
        return packed(dict(body=body, signature=crypto('sign', key=identity['private'], data=enc(packed(body)))))

    def publish(self, rows):
        reconcile(self.dirs['source'], rows)
        target = self.dirs['destination']
        require(not target.names(0), 'Generation already occupied.')
        inventory = dict(format=FORMAT, rows=sorted(rows, key=lambda row: row['object_key']))
        cipher = packed(crypto('seal', key=self.key, data=enc(packed(inventory)), context=enc(packed(self.context))))
        target.write_once('inventory.enc', cipher)
        manifest = dict(**self.context, ciphertext_sha256=digest(cipher), ciphertext_bytes=len(cipher))
        signed = self.signed(manifest, self.operator)
        target.write_once('manifest.json', signed)
        # Re-read independent bytes before the simulated custodian issues its receipt.
        trust = self.verifier.trust()
        _, stored_cipher = self.verifier.check_manifest(target, trust)
        require(self.verifier.inventory(stored_cipher, trust) == inventory['rows'], 'Pre-completion inventory mismatch.')
        receipt = self.signed(dict(kind='custodian-receipt-v1', generation=self.generation,
                                   manifest_sha256=digest(signed)), self.custodian)
        self.dirs['custodian'].write_once('receipt.json', receipt)
        target.write_once('complete.json', packed(dict(receipt_sha256=digest(receipt))))

    def verify(self):
        return self.verifier.verify()


class Verifier:
    def __init__(self, dirs, trust_digest):
        self.dirs, self.trust_digest = dirs, trust_digest

    def trust(self):
        raw = self.dirs['deputy'].read('trust.json', META)
        require(digest(raw) == self.trust_digest, 'Independent trust fingerprint rejected.')
        trust = unpack(raw)
        context = trust['context']
        require(set(trust) == {'context', 'operator', 'custodian'} and trust['operator'] != trust['custodian']
                and re.fullmatch('[a-f0-9]{32}', context['generation'])
                and context == dict(format=FORMAT, generation=context['generation'], environment='same-host-synthetic',
                                    archive_key_version='synthetic-' + context['generation']), 'Invalid trust record.')
        return trust

    @staticmethod
    def authenticated(raw, key):
        signed = unpack(raw)
        require(type(signed) is dict and set(signed) == {'body', 'signature'} and
                crypto('verify', key=key, data=enc(packed(signed['body'])), signature=signed['signature']) is True,
                'Signature rejected.')
        return signed['body']

    def check_manifest(self, target, trust):
        signed = target.read('manifest.json', META)
        body = self.authenticated(signed, trust['operator'])
        cipher = target.read('inventory.enc', META)
        require(body == dict(**trust['context'], ciphertext_sha256=digest(cipher), ciphertext_bytes=len(cipher)),
                'Manifest binding rejected.')
        return signed, cipher

    def verify(self):
        target = self.dirs['destination']
        require(target.names(3) == {'inventory.enc', 'manifest.json', 'complete.json'}, 'Incomplete generation.')
        trust = self.trust()
        signed, cipher = self.check_manifest(target, trust)
        receipt = self.dirs['custodian'].read('receipt.json', META)
        require(self.authenticated(receipt, trust['custodian']) == dict(kind='custodian-receipt-v1',
                generation=trust['context']['generation'], manifest_sha256=digest(signed)), 'Receipt binding rejected.')
        require(unpack(target.read('complete.json', META)) == dict(receipt_sha256=digest(receipt)),
                'Invalid completion marker.')
        return self.inventory(cipher, trust)

    def inventory(self, cipher, trust):
        escrow = unpack(self.dirs['custodian'].read('escrow.json', META))
        require(escrow['version'] == trust['context']['archive_key_version'], 'Escrow version rejected.')
        envelope = unpack(cipher)
        require(set(envelope) == {'data', 'iv'}, 'Invalid ciphertext envelope.')
        clear = crypto('open', key=escrow['key'], context=enc(packed(trust['context'])), **envelope)
        inventory = unpack(base64.b64decode(clear, validate=True))
        require(set(inventory) == {'format', 'rows'} and inventory['format'] == FORMAT, 'Invalid inventory.')
        validate(inventory['rows'])
        return inventory['rows']


def run(args):
    if len(args) == 3 and args[0] == 'verify':
        require(re.fullmatch('[0-7]', args[1]) and HASH.fullmatch(args[2]), 'Invalid disposable verification selector.')
        with ExitStack() as stack:
            repo = stack.enter_context(workspace())
            root = stack.enter_context(repo.child('r3b-synthetic-' + args[1]))
            dirs = {k: stack.enter_context(root.child(k)) for k in ('deputy', 'custodian', 'destination')}
            rows = Verifier(dirs, args[2]).verify()
            print('Independent synthetic inventory verification passed. Verified rows:', len(rows))
        return
    require(args in (['demo'], ['ci-postgres']), 'Choose an approved disposable pilot mode.')
    if args == ['ci-postgres']:
        require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('RUNNER_OS') == 'Linux'
                and sys.platform == 'linux', 'Disposable CI identity required.')
    with disposable() as dirs:
        row = fixture(dirs['source'])
        if args == ['ci-postgres']:
            from postgres_fixture import postgres_rows
            rows = postgres_rows(row)
        else:
            rows = local_rows(row)
        generation = Generation(dirs)
        generation.publish(rows)
        require(generation.verify() == rows, 'Inventory round trip failed.')
        total = sum(len(d.read(n, META)) for d in dirs.values() for n in d.names(32))
        print(f'Same-host synthetic inventory verified. Evidence rows: {len(rows)}. Fixture and artifact bytes: {total}.')
        print('Public verification selector:', dirs['destination'].path.parent.name[-1], generation.verifier.trust_digest)


def diagnostic(operation):
    try:
        operation()
    except Exception as exc:
        print(str(exc) if isinstance(exc, Rejected) else 'Synthetic pilot operation rejected.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(diagnostic(lambda: run(sys.argv[1:])))
