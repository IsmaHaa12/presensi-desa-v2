"""Bound each child stream as it arrives and always reap the immediate helper."""
import subprocess
import threading
import time

from safe_files import Rejected


def capture(argv, *, data=b'', env=None, limit=65536, timeout=10):
    if len(data) > 2**20:
        raise Rejected('Helper input exceeds limit.')
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, env=env, bufsize=0)
    result = bytearray()
    failed = threading.Event()

    def worker(operation, *args):
        try:
            operation(*args)
        except BaseException:
            failed.set()

    def drain(pipe, retain):
        total = 0
        with pipe:
            while chunk := pipe.read(8192):
                total += len(chunk)
                if total > limit:
                    raise Rejected('Helper output exceeds limit.')
                if retain:
                    result.extend(chunk)

    def feed():
        try:
            with proc.stdin:
                view = memoryview(data)
                while view:
                    view = view[proc.stdin.write(view):]
        except (BrokenPipeError, OSError):
            failed.set()

    threads = [threading.Thread(target=worker, args=(drain, proc.stdout, True), daemon=True),
               threading.Thread(target=worker, args=(drain, proc.stderr, False), daemon=True),
               threading.Thread(target=worker, args=(feed,), daemon=True)]
    deadline = time.monotonic() + timeout
    try:
        for thread in threads:
            thread.start()
        while proc.poll() is None and not failed.is_set():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                failed.set()
                break
            failed.wait(min(remaining, 0.02))
    finally:
        try:
            if proc.poll() is None:
                proc.kill()
            proc.wait(timeout=1)
        except (OSError, subprocess.TimeoutExpired):
            failed.set()
        for thread in threads:
            thread.join(max(0, deadline - time.monotonic()) + 0.1)
            if thread.is_alive():
                failed.set()
    if failed.is_set() or proc.returncode:
        raise Rejected('Bounded helper operation rejected.')
    return bytes(result)
