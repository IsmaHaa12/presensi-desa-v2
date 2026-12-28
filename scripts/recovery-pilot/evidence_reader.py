"""Pinned operations for the private attendance evidence store."""
import hashlib
import heapq
import json
import os
import re
import stat
import sys
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import safe_files as fs

LIMIT = 1_500_000
BATCH = 200
JPEG = re.compile(r'attendance-[a-f0-9]{32}\.jpg')
MANAGED = re.compile(r'attendance-[a-f0-9]{32}\.(jpg|part)')


@contextmanager
def parent_directory(parent, create=False):
    with fs.checkout() as repo, ExitStack() as stack:
        fs.require(parent.parent == repo.path and (parent.name == '.local' or
                   re.fullmatch(r'r3c-synthetic-[0-9a-f]{24}', parent.name)), 'Invalid location.')
        if create and not os.path.lexists(parent):
            os.mkdir(parent if repo.fd is None else parent.name, 0o700, dir_fd=repo.fd)
        if os.name == 'nt':
            stack.callback(fs.kernel.CloseHandle, fs.win_handle(parent, True))
            yield fs.Directory(parent)
        elif sys.platform == 'linux':
            fd = os.open(parent.name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=repo.fd)
            stack.callback(os.close, fd)
            yield fs.Directory(parent, fd)
        else:
            raise fs.Rejected('Unsupported filesystem.')


def identity(directory):
    info = os.stat(directory.path, follow_symlinks=False)
    if directory.fd is not None:
        fs.require(os.path.samestat(os.fstat(directory.fd), info), 'Directory changed.')
    fs.require(info.st_ino != 0, 'Unknown identity.')
    return f'{info.st_dev}:{info.st_ino}'


def entry(directory, name):
    return directory.path/name if directory.fd is None else name


def publish(directory, name, data):
    # The original stage and published link share one inode. Never overwrite a key.
    fs.require(JPEG.fullmatch(name) and 0 < len(data) <= LIMIT, 'Invalid object.')
    part = entry(directory, name[:-4]+'.part')
    final = entry(directory, name)
    fd = os.open(part, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os,'O_BINARY',0),
                 0o600, dir_fd=directory.fd)
    try:
        with os.fdopen(fd,'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.link(part,final,src_dir_fd=directory.fd,dst_dir_fd=directory.fd)
    finally:
        os.unlink(part,dir_fd=directory.fd)


def old_object(directory, name):
    if not MANAGED.fullmatch(name):
        return None
    try:
        info = os.stat(entry(directory,name),dir_fd=directory.fd,follow_symlinks=False)
    except FileNotFoundError:
        return None
    if (not stat.S_ISREG(info.st_mode) or getattr(info,'st_file_attributes',0) & 0x400
            or info.st_mtime_ns >= time.time_ns()-3600*10**9):
        return None
    return f'{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}'


def operation(directory, request, payload):
    if request[0] == 'publish':
        _, name, size, digest = request
        fs.require(len(payload) == int(size) and hashlib.sha256(payload).hexdigest() == digest,'Invalid payload.')
        publish(directory,name,payload)
        return b''
    if request[0] == 'scan':
        _, cursor = request
        with os.scandir(directory.fd if directory.fd is not None else directory.path) as entries:
            names = heapq.nsmallest(BATCH,(e.name for e in entries if e.name > cursor and MANAGED.fullmatch(e.name)))
        candidates = [(name, stamp) for name in names if (stamp := old_object(directory,name))]
        return json.dumps([names[-1] if len(names)==BATCH else '',candidates]).encode()
    if request == ['remove']:
        candidates = json.loads(payload)
        fs.require(isinstance(candidates,list) and len(candidates)<=BATCH,'Invalid batch.')
        for name, stamp in candidates:
            if isinstance(stamp,str) and old_object(directory,name)==stamp:
                os.unlink(entry(directory,name),dir_fd=directory.fd)
        return b''
    key, size, digest = request
    fs.require(JPEG.fullmatch(key) and 0 < int(size) <= LIMIT and re.fullmatch('[a-f0-9]{64}', digest),
               'Invalid metadata.')
    data = directory.read(key, int(size))
    fs.require(len(data) == int(size) and hashlib.sha256(data).hexdigest() == digest, 'Evidence mismatch.')
    return data


def access(root, request, payload=b''):
    init = request == ['init']
    with parent_directory(root.parent,create=init) as base:
        with base.child(root.name, create=init and not os.path.lexists(root)) as directory:
            def binding():
                return identity(base)+'/'+identity(directory)
            pinned = binding()
            if init:
                return pinned.encode('ascii')
            fs.require(request[0] == pinned,'Directory changed.')
            result = operation(directory,request[1:],payload)
            fs.require(binding()==pinned,'Directory changed.')
            return result


if __name__ == '__main__':
    try:
        data = sys.stdin.buffer.read(LIMIT+1)
        fs.require(len(data)<=LIMIT,'Payload limit.')
        sys.stdout.buffer.write(access(Path(sys.argv[1]), sys.argv[2:],data))
    except Exception:
        sys.exit('Evidence unavailable.')
