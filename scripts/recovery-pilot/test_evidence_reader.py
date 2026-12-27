"""Small disposable namespace and concurrent-file tests for the live reader."""
import hashlib
import os
import subprocess
import unittest
from unittest.mock import patch

from drill import disk
from evidence_reader import access
from safe_files import Rejected


class EvidenceReaderTests(unittest.TestCase):
    def setUp(self):
        context = disk()
        dirs = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.root = dirs['serving'].path
        self.key = 'attendance-'+'1'*32+'.jpg'
        self.path = self.root/self.key
        dirs['serving'].write_once(self.key, b'jpeg')
        self.args = [access(self.root,['init']).decode(),self.key,'4',hashlib.sha256(b'jpeg').hexdigest()]

    def test_valid_and_corrupt(self):
        self.assertEqual(access(self.root,self.args), b'jpeg')
        for field,value in [(3,'0'*64),(2,'2'),(2,'1500001'),(1,'../file'),(0,'1:0')]:
            args = self.args.copy()
            args[field] = value
            with self.assertRaises((Rejected,OSError)):
                access(self.root,args)

    def test_link_and_nonregular(self):
        alias = self.root/'fixture-link'
        os.link(self.path,alias)
        try:
            with self.assertRaises(Rejected):
                access(self.root,self.args)
        finally:
            alias.unlink()
        self.path.unlink()
        self.path.mkdir()
        try:
            with self.assertRaises((OSError,Rejected)):
                access(self.root,self.args)
        finally:
            self.path.rmdir()

    def test_parent_alias(self):
        alias = self.root.parent/'alias'
        if os.name == 'nt':
            subprocess.run(['cmd','/d','/c','mklink','/J',str(alias),str(self.root)],check=True,capture_output=True)
        else:
            alias.symlink_to(self.root, target_is_directory=True)
        try:
            with self.assertRaises((OSError,Rejected)):
                access(alias,self.args)
        finally:
            alias.rmdir() if os.name == 'nt' else alias.unlink()

    def test_root_permissions(self):
        # Use a separate disposable child. A fresh inherited Windows DACL is
        # deliberately different from the required protected service-owner DACL.
        other = self.root.parent/'ordinary'
        other.mkdir(mode=0o755)
        try:
            if os.name != 'nt':
                other.chmod(0o755)
            with self.assertRaises(Rejected):
                access(other,['init'])
        finally:
            other.rmdir()

    def test_mutation_between_open_and_read(self):
        original = os.fstat
        for operation in ('grow','substitute'):
            self.path.write_bytes(b'jpeg')
            moved = self.root/'moved'
            attempted = False
            def observe(fd):
                nonlocal attempted
                info = original(fd)
                if not attempted and info.st_ino == self.path.stat().st_ino:
                    attempted = True
                    try:
                        if operation == 'grow':
                            with self.path.open('ab') as file:
                                file.write(b'x'*32)
                        else:
                            self.path.rename(moved)
                            self.path.write_bytes(b'jpeg')
                    except PermissionError as error:
                        if os.name != 'nt' or error.errno != 13:
                            raise
                return info
            with patch('os.fstat',observe):
                if os.name == 'nt':
                    self.assertEqual(access(self.root,self.args),b'jpeg')
                else:
                    with self.assertRaises(Rejected):
                        access(self.root,self.args)
            self.assertTrue(attempted)
            if moved.exists():
                moved.unlink()


if __name__ == '__main__':
    unittest.main()
