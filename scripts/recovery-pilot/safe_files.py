"""Small private pilot filesystem. All operations are relative to a pinned directory."""
import os
import re
import stat
from contextlib import ExitStack, contextmanager
from pathlib import Path


class Rejected(Exception):
    """Arguments must be fixed operator diagnostics."""


def require(ok, message):
    if not ok:
        raise Rejected(message)


def component(name):
    require(type(name) is str and re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,79}', name)
            and not name.endswith('.') and name.split('.')[0] not in
            {'con', 'nul', 'aux', 'prn', *(f'com{i}' for i in range(10)), *(f'lpt{i}' for i in range(10))},
            'Unsafe pilot name.')
    return name


if os.name == 'nt':
    import ctypes as c
    from ctypes import wintypes as w
    import msvcrt
    import subprocess
    from functools import cache

    kernel = c.WinDLL('kernel32', use_last_error=True)
    adv = c.WinDLL('advapi32', use_last_error=True)
    kernel.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, c.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
    kernel.CreateFileW.restype = w.HANDLE
    kernel.CloseHandle.argtypes = [w.HANDLE]
    kernel.GetFileInformationByHandleEx.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    kernel.LocalFree.argtypes = [c.c_void_p]

    @cache
    def sid():
        command = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
        result = subprocess.run([command, '-NoProfile', '-NonInteractive', '-Command',
                                 '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value'],
                                capture_output=True, timeout=10, check=True)
        value = result.stdout.decode().strip()
        require(re.fullmatch(r'S-1-[0-9-]+', value), 'Private directory identity unavailable.')
        return value

    def private_mkdir(path):
        class Security(c.Structure):
            _fields_ = [('length', w.DWORD), ('descriptor', c.c_void_p), ('inherit', w.BOOL)]

        descriptor = c.c_void_p()
        acl = f'O:{sid()}D:P(A;OICI;FA;;;{sid()})(A;OICI;FA;;;SY)'
        ok = adv.ConvertStringSecurityDescriptorToSecurityDescriptorW(acl, 1, c.byref(descriptor), None)
        require(ok, 'Private directory policy unavailable.')
        try:
            security = Security(c.sizeof(Security), descriptor, False)
            require(kernel.CreateDirectoryW(str(path), c.byref(security)), 'Disposable directory unavailable.')
        finally:
            kernel.LocalFree(descriptor)

    def verify_acl(handle):
        descriptor, owner, dacl = c.c_void_p(), c.c_void_p(), c.c_void_p()
        rc = adv.GetSecurityInfo(w.HANDLE(handle), 1, 5, c.byref(owner), None,
                                 c.byref(dacl), None, c.byref(descriptor))
        require(rc == 0, 'Cannot verify private ownership.')
        try:
            value = w.LPWSTR()
            require(adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(
                descriptor, 1, 5, c.byref(value), None), 'Cannot verify private ACL.')
            try:
                require(value.value == f'O:{sid()}D:P(A;OICI;FA;;;{sid()})(A;OICI;FA;;;SY)',
                        'Untrusted private owner or ACL.')
            finally:
                kernel.LocalFree(c.cast(value, c.c_void_p))
        finally:
            kernel.LocalFree(descriptor)

    def win_handle(path, directory, private=False):
        # No delete sharing. Inspect the opened reparse point itself, never its target.
        access = (0x20081 if private else 0x81) if directory else 0x80000000
        handle = kernel.CreateFileW(str(path), access,
                                    3 if directory else 1, None, 3, 0x02200000, None)
        require(handle != c.c_void_p(-1).value, 'Pilot object unavailable.')
        attrs = (w.DWORD * 2)()
        if (not kernel.GetFileInformationByHandleEx(handle, 9, c.byref(attrs), c.sizeof(attrs))
                or attrs[0] & 0x400 or bool(attrs[0] & 0x10) != directory):
            kernel.CloseHandle(handle)
            raise Rejected('Unsafe pilot filesystem object.')
        return handle


class Directory:
    written = 0

    def __init__(self, path, fd=None):
        self.path, self.fd = path, fd

    @contextmanager
    def child(self, name, *, create=False, private=True):
        component(name)
        path = self.path / name
        if os.name == 'nt':
            if create:
                private_mkdir(path)
            before = os.stat(path, follow_symlinks=False)
            handle = win_handle(path, True, private)
            try:
                require(os.path.samestat(before, os.stat(path, follow_symlinks=False)), 'Directory identity changed.')
                if private:
                    verify_acl(handle)
                yield Directory(path)
            finally:
                kernel.CloseHandle(handle)
        else:
            if create:
                os.mkdir(name, mode=0o700, dir_fd=self.fd)
            before = os.stat(name, dir_fd=self.fd, follow_symlinks=False)
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=self.fd)
            try:
                opened = os.fstat(fd)
                require(os.path.samestat(before, opened), 'Directory identity changed.')
                if private:
                    require(opened.st_uid == os.geteuid() and stat.S_IMODE(opened.st_mode) == 0o700,
                            'Untrusted private owner or permissions.')
                yield Directory(path, fd)
            finally:
                os.close(fd)

    def names(self, maximum):
        names = set()
        with os.scandir(self.path if self.fd is None else self.fd) as entries:
            for item in entries:
                require(len(names) < maximum, 'Directory exceeds pilot limit.')
                names.add(item.name)
        return names

    def read(self, name, limit):
        component(name)
        if os.name == 'nt':
            handle = win_handle(self.path / name, False)
            try:
                fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
            except OSError:
                kernel.CloseHandle(handle)
                raise
        else:
            fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=self.fd)
        try:
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and before.st_size <= limit,
                    'Invalid pilot file or size.')
            with os.fdopen(fd, 'rb', buffering=0, closefd=False) as file:
                data = file.read(limit + 1)
            after = os.fstat(fd)
            entry = os.stat(name if self.fd is not None else self.path / name,
                            dir_fd=self.fd, follow_symlinks=False)
            require(os.path.samestat(before, entry) and len(data) == before.st_size == after.st_size
                    and before.st_mtime_ns == after.st_mtime_ns and before.st_ctime_ns == after.st_ctime_ns,
                    'Pilot file changed during capture.')
            return data
        finally:
            os.close(fd)

    def write_once(self, name, data):
        component(name)
        require(len(data) <= 2**20, 'Pilot write exceeds limit.')
        Directory.written += len(data)
        require(Directory.written <= 16 * 1024**2, 'Pilot run storage limit exceeded.')
        fd = os.open(name if self.fd is not None else self.path / name,
                     os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_BINARY', 0),
                     0o600, dir_fd=self.fd)
        with os.fdopen(fd, 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(fd)
        if self.fd is not None:
            os.fsync(self.fd)


@contextmanager
def checkout():
    # Fixed code-relative root; never resolve symlinks or accept an operator path.
    repo = Path(__file__).absolute().parents[2]
    with ExitStack() as stack:
        if os.name == 'nt':
            require(repo.drive.upper() == 'D:', 'The local pilot requires drive D.')
            for ancestor in [*reversed(repo.parents), repo]:
                stack.callback(kernel.CloseHandle, win_handle(ancestor, True))
            directory = Directory(repo)
        else:
            fd = os.open('/', os.O_RDONLY | os.O_DIRECTORY)
            stack.callback(os.close, fd)
            for part in repo.parts[1:]:
                fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                stack.callback(os.close, fd)
            directory = Directory(repo, fd)
        # Fixed, exclusive new top-level directory: no reuse of .local or prior sets.
        yield directory


@contextmanager
def workspace(create=False):
    with checkout() as repo:
        name = 'r3b-synthetic-private'
        with repo.child(name, create=create and not os.path.lexists(repo.path / name)) as parent:
            yield parent
