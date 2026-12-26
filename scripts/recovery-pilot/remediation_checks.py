"""Focused remediation checks. No persistent database, live DSN, or external evidence."""
import json
import os
import subprocess
import sys
from unittest.mock import patch

import bounded
import safe_files
from pilot import (Generation, approved_fixture, disposable, fixture, local_rows)
from postgres_fixture import PGDATA, guarded_clone
from safe_files import Directory, Rejected


def extra(case, rejected, dirs, generation, rows, tamper, marker):
    def database(fault):
        # Replay read-only command observations through the actual guard and clone entry point.
        # A sentinel counts every write reaching the Docker command boundary.
        writes = []
        def observe(args, statement=None):
            field = args[-1]
            if statement and 'CREATE' in statement:
                writes.append(1)
                return ''
            if statement:
                if fault in ('directory', 'tablespace', 'endpoint'):
                    raise Rejected('Disposable endpoint rejected.')
                return '1000'
            if args[0] == 'inspect':
                field = args[args.index('--format') + 1]
                if '.HostConfig.Tmpfs' in field:
                    return json.dumps({PGDATA: 'rw,size=512m'})
                if '.HostConfig' in field:
                    return '{}'
                return json.dumps([{'Type': 'volume' if fault == 'volume' else 'tmpfs', 'Destination': PGDATA}])
            if 'cat' in args:
                line = '1 0 0:1 / ' + PGDATA + ' rw - tmpfs tmpfs rw'
                if fault == 'unexpected mount':
                    return line + '\n' + line.replace(PGDATA, '/archive')
                return line + ('\n' + line.replace(PGDATA, PGDATA+'/base') if fault == 'nested' else '')
            if 'stat' in args:
                return 'tmpfs 4096 ' + ('9999999' if fault == 'size' else '131072')
            if 'head' in args:
                return f'42\n{PGDATA}\n12345\n5432'
            if 'readlink' in args:
                return 'mnt:[7]' if '/ns/mnt' in field else field
            if 'find' in args:
                return ''
            if 'pg_controldata' in args:
                return 'Database system identifier: 12345'
            raise AssertionError()
        rejected(lambda: guarded_clone(observe, 'synthetic', 'r3b_' + 'a'*24))
        if writes:
            raise AssertionError()
    for fault in ('volume', 'nested', 'unexpected mount', 'size', 'directory', 'tablespace', 'endpoint'):
        case('pre-write database rejection ' + fault, lambda f=fault: database(f))

    def bounded_child(mode):
        launched = []
        original = subprocess.Popen
        def launch(*args, **kwargs):
            p = original(*args, **kwargs)
            launched.append(p)
            return p
        script = ("import time; time.sleep(10)" if mode == 'timeout' else
                  f"import sys; sys.{mode}.write({marker!r}*10000); sys.{mode}.flush()")
        with patch.object(bounded.subprocess, 'Popen', launch):
            try:
                bounded.capture([sys.executable, '-c', script], limit=128, timeout=0.5)
            except Rejected as exc:
                if str(exc) != 'Bounded helper operation rejected.':
                    raise AssertionError()
            else:
                raise AssertionError()
        if len(launched) != 1 or launched[0].returncode is None or launched[0].poll() is None:
            raise AssertionError()
    for mode in ('stdout', 'stderr', 'timeout'):
        case('bounded and reaped child ' + mode, lambda m=mode: bounded_child(m))

    def reader_failure():
        # Real zero-exit process plus deterministic pipe failure after a partial read.
        import contextlib
        import io
        original = subprocess.Popen
        processes = []
        class BrokenReader:
            def __init__(self, pipe):
                self.pipe = pipe
                self.first = True
            def __enter__(self):
                return self
            def __exit__(self, *_):
                self.pipe.close()
            def read(self, _):
                if self.first:
                    self.first = False
                    return self.pipe.read(1)
                raise OSError(marker)
        def launch(*args, **kwargs):
            process = original(*args, **kwargs)
            process.wait(timeout=5)
            process.stdout = BrokenReader(process.stdout)
            processes.append(process)
            return process
        error_output = io.StringIO()
        with patch.object(bounded.subprocess, 'Popen', launch), contextlib.redirect_stderr(error_output):
            try:
                bounded.capture([sys.executable, '-c', "print('partial')"])
            except Rejected as exc:
                if str(exc) != 'Bounded helper operation rejected.':
                    raise AssertionError()
            else:
                raise AssertionError()
        if error_output.getvalue() or len(processes) != 1 or processes[0].returncode != 0:
            raise AssertionError()
    case('reader exception rejects partial output from zero-exit child', reader_failure)

    parent = dirs['records-authority']
    def race():
        # Replace a real newly created directory between identity sampling and handle acquisition.
        path = parent.path / 'race'
        replacement = parent.path / 'replacement'
        before = Directory.written
        def swap():
            path.rename(parent.path / 'original')
            replacement.rename(path)
        with parent.child('replacement', create=True):
            pass
        if os.name == 'nt':
            original = safe_files.win_handle
            def hook(p, *args):
                if p == path:
                    swap()
                return original(p, *args)
            intercept = patch.object(safe_files, 'win_handle', hook)
        else:
            original = os.open
            def hook(name, *args, **kwargs):
                if name == 'race':
                    swap()
                return original(name, *args, **kwargs)
            intercept = patch.object(os, 'open', hook)
        with intercept:
            def acquire():
                with parent.child('race', create=True) as child:
                    child.write_once('sentinel', b'forbidden')
            rejected(acquire)
        if Directory.written != before or (path / 'sentinel').exists():
            raise AssertionError()
    case('pre-acquisition substitution rejects before write', race)

    with parent.child('inputs', create=True) as d:
        file = d.path / 'synthetic.jpg'
        for title, payload in [('oversized', b'x'*388), ('digest mismatch', b'x'*387)]:
            file.write_bytes(payload)
            case('fixture ' + title, lambda: rejected(lambda: approved_fixture(d)))
            file.unlink()
        # Valid content ensures an unsafe alias cannot pass this test via a digest failure.
        from safe_files import checkout
        with checkout() as repo, repo.child('scripts', private=False) as scripts, \
                scripts.child('recovery-pilot', private=False) as checked:
            legitimate = approved_fixture(checked)
        d.write_once('copy', legitimate)
        os.link(d.path / 'copy', file)
        case('linked fixture', lambda: rejected(lambda: approved_fixture(d)))
        file.unlink()
        def substitution():
            file.write_bytes(legitimate)
            replacement = d.path / 'changed'
            replacement.write_bytes(bytes(len(legitimate)))
            real_read = d.read
            def changed(*args):
                replacement.replace(file)
                return real_read(*args)
            with patch.object(d, 'read', changed):
                rejected(lambda: approved_fixture(d))
        case('substituted fixture bytes', substitution)

    with disposable() as other:
        newer = Generation(other)
        new_rows = local_rows(fixture(other['source']))
        newer.publish(new_rows)
        for name, key in [('manifest.json', 'destination'), ('receipt.json', 'custodian')]:
            alternate = other[key].read(name, 65536)
            case('cross-generation rejection ' + name, lambda: tamper(dirs[key], name, lambda _: alternate))
        def older():
            if generation.verify() != rows or newer.verify() != new_rows:
                raise AssertionError()
        case('older intact generation verifies with original trust', older)
