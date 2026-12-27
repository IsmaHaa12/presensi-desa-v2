"""Private evidence read boundary. Invoked in Python isolated mode, no site imports."""
import hashlib
import os
import re
import sys
from contextlib import ExitStack
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import safe_files as fs

LIMIT = 1_500_000


def access(root, request):
    with fs.checkout() as repo, ExitStack() as stack:
        parent = root.parent
        fs.require(parent.parent == repo.path and (parent.name == '.local' or
                   re.fullmatch(r'r3c-synthetic-[0-9a-f]{24}', parent.name)), 'Invalid location.')
        if os.name == 'nt':
            stack.callback(fs.kernel.CloseHandle, fs.win_handle(parent, True))
            base = fs.Directory(parent)
        elif sys.platform == 'linux':
            fd = os.open(parent.name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=repo.fd)
            stack.callback(os.close, fd)
            base = fs.Directory(parent, fd)
        else:
            raise fs.Rejected('Unsupported filesystem.')
        create = request == ['init'] and not os.path.lexists(root)
        with base.child(root.name, create=create) as directory:
            def identity():
                info = os.stat(root, follow_symlinks=False)
                if directory.fd is not None:
                    fs.require(os.path.samestat(os.fstat(directory.fd), info), 'Directory changed.')
                fs.require(info.st_ino != 0, 'Unknown identity.')
                return f'{info.st_dev}:{info.st_ino}'

            pinned = identity()
            if request == ['init']:
                return pinned.encode('ascii')
            expected, key, size, digest = request
            fs.require(expected == pinned and re.fullmatch(r'attendance-[a-f0-9]{32}\.jpg', key)
                       and 0 < int(size) <= LIMIT and re.fullmatch('[a-f0-9]{64}', digest), 'Invalid metadata.')
            data = directory.read(key, int(size))
            fs.require(identity() == pinned and len(data) == int(size)
                       and hashlib.sha256(data).hexdigest() == digest, 'Evidence mismatch.')
            return data


if __name__ == '__main__':
    try:
        sys.stdout.buffer.write(access(Path(sys.argv[1]), sys.argv[2:]))
    except Exception:
        sys.exit('Evidence unavailable.')
