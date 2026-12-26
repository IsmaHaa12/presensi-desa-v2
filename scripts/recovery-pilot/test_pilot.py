"""Focused synthetic negative cases. Never render observed secrets, paths or subprocess output."""
import os
import secrets
import subprocess
import sys

from pilot import (HERE, Generation, Rejected, diagnostic, disposable, fixture, local_rows,
                   packed, reconcile, unpack, validate)
from safe_files import Directory, component


def rejected(operation):
    try:
        operation()
    except (Rejected, OSError, ValueError):
        return
    raise AssertionError()


def run():
    passed = 0

    def case(title, operation):
        nonlocal passed
        try:
            operation()
        except Exception:
            raise Rejected('Failed synthetic test: ' + title) from None
        passed += 1
        print('PASS', title)

    marker = 'synthetic-' + secrets.token_hex(12)
    with disposable() as dirs:
        source, target = dirs['source'], dirs['destination']
        row = fixture(source)
        rows = local_rows(row)
        generation = Generation(dirs)
        case('valid two-way inventory', lambda: reconcile(source, rows))
        case('missing reference', lambda: rejected(lambda: reconcile(source, [dict(row, object_key='attendance-'+'0'*32+'.jpg')])))
        case('unexpected serving file', lambda: rejected(lambda: reconcile(source, [])))
        case('corrupted bytes', lambda: rejected(lambda: reconcile(source, [dict(row, sha256='0'*64)])))
        case('length mismatch', lambda: rejected(lambda: reconcile(source, [dict(row, byte_size=row['byte_size']+1)])))
        case('duplicate destination', lambda: rejected(lambda: validate(rows * 2)))
        case('case-insensitive collision', lambda: rejected(lambda: validate(rows + [dict(row, object_key=row['object_key'].upper())])))
        case('malformed metadata', lambda: rejected(lambda: validate([dict(row, confidential=marker)])))
        case('malformed length type', lambda: rejected(lambda: validate([dict(row, byte_size=True)])))
        case('oversized inventory', lambda: rejected(lambda: validate(rows * 33)))
        case('duplicate JSON field', lambda: rejected(lambda: unpack(b'{"rows":[],"rows":[]}')))
        for index, unsafe in enumerate(('../private', '/tmp/archive', 'D:/data', r'..\outside', 'a:b', 'nul.txt')):
            case('unsafe component ' + str(index), lambda: rejected(lambda: component(unsafe)))

        def aliases():
            key = 'attendance-' + '1'*32 + '.jpg'
            link = target.path / key
            os.link(source.path / row['object_key'], link)
            try:
                rejected(lambda: target.read(key, 4096))
            finally:
                link.unlink()
        case('hard link rejected', aliases)

        def redirected_directory():
            path = target.path / 'redirect'
            if os.name == 'nt':
                subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(path), str(source.path)],
                               check=True, capture_output=True, timeout=10)
            else:
                path.symlink_to(source.path, target_is_directory=True)
            try:
                def enter():
                    with target.child('redirect'):
                        pass
                rejected(enter)
            finally:
                if os.name == 'nt':
                    path.rmdir()
                else:
                    path.unlink()
        case('junction or directory symlink rejected', redirected_directory)

        def directory_race():
            with target.child('pinned', create=True) as pinned:
                pinned.write_once('probe', b'owned')
                moved = target.path / 'moved'
                if os.name == 'nt':
                    rejected(lambda: pinned.path.rename(moved))
                else:
                    pinned.path.rename(moved)
                    pinned.path.symlink_to(source.path, target_is_directory=True)
                try:
                    if pinned.read('probe', 16) != b'owned':
                        raise AssertionError()
                finally:
                    if os.name != 'nt':
                        pinned.path.unlink()
                        moved.rename(pinned.path)
            (target.path / 'pinned/probe').unlink()
            (target.path / 'pinned').rmdir()
        case('pinned directory survives path substitution attempt', directory_race)

        if os.name != 'nt':
            def symlink_file():
                path = target.path / 'linked'
                path.symlink_to(source.path / row['object_key'])
                try:
                    rejected(lambda: target.read('linked', 4096))
                finally:
                    path.unlink()
            case('file symlink rejected', symlink_file)

        case('incomplete generation', lambda: rejected(generation.verify))
        case('seal and receipt', lambda: generation.publish(rows))
        case('write-once publication', lambda: rejected(lambda: generation.publish(rows)))
        case('exclusive marker creation', lambda: rejected(lambda: target.write_once('complete.json', b'x')))

        def tamper(directory, name, change):
            # Deliberately corrupt only the exclusive, newly created test fixture.
            path = directory.path / name
            original = path.read_bytes()
            try:
                path.write_bytes(change(original))
                rejected(generation.verify)
            finally:
                path.write_bytes(original)

        def changed(field, value):
            return lambda data: packed(dict(unpack(data), **{field: value}))

        case('altered signed manifest', lambda: tamper(target, 'manifest.json', changed('body', {})))
        case('wrong signature', lambda: tamper(target, 'manifest.json', changed('signature', 'AAAA')))
        case('altered ciphertext digest', lambda: tamper(target, 'inventory.enc', lambda data: data + b' '))
        case('partial marker', lambda: tamper(target, 'complete.json', lambda data: data[:4]))
        case('invalid independent receipt', lambda: tamper(dirs['custodian'], 'receipt.json', changed('signature', 'AAAA')))
        case('wrong external trust anchor', lambda: tamper(dirs['deputy'], 'trust.json', changed('operator', generation.custodian['public'])))
        case('wrong escrow version', lambda: tamper(dirs['custodian'], 'escrow.json', changed('version', 'other')))
        case('wrong decryption key', lambda: tamper(dirs['custodian'], 'escrow.json', changed('key', 'A'*43+'=')))

        def final_parity():
            if generation.verify() != rows:
                raise AssertionError()
            reconcile(source, rows)
        case('verified inventory and original source intact', final_parity)
        def independent_reader():
            slot = target.path.parent.name[-1]
            args = [sys.executable, '-B', HERE / 'pilot.py', 'verify', slot]
            for pin, status in ((generation.verifier.trust_digest, 0), ('0'*64, 1)):
                p = subprocess.run([*args, pin], capture_output=True, timeout=10)
                if p.returncode != status or marker.encode() in p.stderr + p.stdout:
                    raise AssertionError()
        case('fresh verifier accepts only independently pinned trust', independent_reader)

        def private_failure(args, message, env=None):
            p = subprocess.run([sys.executable, '-B', *args], cwd=HERE, capture_output=True, timeout=10,
                               env={**os.environ, 'PILOT_TEST_MARKER': marker, **(env or {})})
            output = p.stdout + p.stderr
            if p.returncode != 1 or marker.encode() in output or message not in output or b'Traceback' in output:
                raise AssertionError()
        case('unauthorized source selection', lambda: private_failure(['pilot.py', '--source', marker], b'approved disposable'))
        case('unauthorized target selection', lambda: private_failure(['pilot.py', '--target', marker], b'approved disposable'))
        case('private exception diagnostics', lambda: private_failure(['-c',
            "import os,sys,pilot; sys.exit(pilot.diagnostic(lambda: int(os.environ['PILOT_TEST_MARKER'])))"],
            b'operation rejected'))
        case('private inventory diagnostics', lambda: private_failure(['-c',
            "import os,sys,pilot; sys.exit(pilot.diagnostic(lambda: pilot.validate([{'secret':os.environ['PILOT_TEST_MARKER']}])))"],
            b'Invalid inventory fields'))
        from remediation_checks import extra
        extra(case, rejected, dirs, generation, rows, tamper, marker)
    print(f'{passed} synthetic checks passed. Generated file payload bytes charged: {Directory.written}.')


if __name__ == '__main__':
    sys.exit(diagnostic(run))
