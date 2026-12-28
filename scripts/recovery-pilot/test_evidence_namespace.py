import hashlib
import json
import os
import secrets
import shutil
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

import evidence_reader as reader
from evidence_transition import copy_store
from safe_files import Rejected

REPO = Path(__file__).resolve().parents[2]
KEY = 'attendance-'+'1'*32+'.jpg'
DATA = b'synthetic legacy object'
DIGEST = hashlib.sha256(DATA).hexdigest()


class NamespaceTests(unittest.TestCase):
    def setUp(self):
        self.parent = REPO/('r3c-synthetic-'+secrets.token_hex(12))
        self.parent.mkdir()
        self.addCleanup(shutil.rmtree,self.parent)
        self.root = self.parent/'serving'
        self.binding = reader.access(self.root,['init']).decode()
        self.pub = [self.binding,'publish',KEY,str(len(DATA)),DIGEST]

    def test_replacement_after_initialization(self):
        for level in ('leaf','parent'):
            current = self.root if level=='leaf' else self.parent
            moved = current.with_name(current.name+'-displaced')
            current.rename(moved)
            try:
                self.root.mkdir(parents=True)
                # Use a genuine new private leaf so rejection does not depend on its ACL.
                self.root.rmdir()
                reader.access(self.root,['init'])
                for request in (self.pub,[self.binding,'remove']):
                    with self.assertRaises(Rejected):
                        reader.access(self.root,request,DATA)
                self.assertEqual(list(self.root.iterdir()),[])
            finally:
                shutil.rmtree(current)
                moved.rename(current)

    def test_replacement_while_mutation_is_acquired(self):
        original = reader.operation
        for level in ('parent','leaf'):
            current = self.parent if level=='parent' else self.root
            moved = current.with_name(current.name+'-displaced')
            for op in ('publish','remove'):
                if op=='remove':
                    os.utime(self.root/KEY,(1,1))
                    _, rows = json.loads(reader.access(self.root,[self.binding,'scan','']))
                request = self.pub if op=='publish' else [self.binding,'remove']
                payload = DATA if op=='publish' else json.dumps(rows).encode()
                def race(directory,command,body):
                    if os.name=='nt':
                        with self.assertRaises(PermissionError):
                            current.rename(moved)
                    else:
                        current.rename(moved)
                        self.root.mkdir(parents=True)
                        if op=='remove':
                            (self.root/KEY).write_bytes(b'decoy')
                    return original(directory,command,body)
                with patch.object(reader,'operation',race):
                    if os.name=='nt':
                        reader.access(self.root,request,payload)
                    else:
                        try:
                            with self.assertRaises(Rejected):
                                reader.access(self.root,request,payload)
                            if op=='publish':
                                self.assertEqual(list(self.root.iterdir()),[])
                            else:
                                self.assertEqual((self.root/KEY).read_bytes(),b'decoy')
                        finally:
                            shutil.rmtree(current)
                            moved.rename(current)
                self.assertEqual((self.root/KEY).exists(),op=='publish')

    def test_copy_transition_and_runtime(self):
        source = self.parent/'attendance-evidence'
        source.mkdir(mode=0o755)
        (source/KEY).write_bytes(DATA)
        if os.name=='nt':
            with self.assertRaises(Rejected):
                reader.access(source,['init'])
        inventory = [(KEY,str(len(DATA)),DIGEST)]
        target = 'attendance-evidence-private-trial'
        self.assertEqual(copy_store(self.parent,target,inventory),1)
        with self.assertRaises((FileExistsError,Rejected)):
            copy_store(self.parent,target,inventory)
        root = self.parent/target
        binding = reader.access(root,['init']).decode()
        subprocess.run(['node',str(REPO/'apps/api/test/evidence-transition.mjs'),str(root),binding],
                       cwd=REPO,timeout=60,check=True)
        self.assertEqual((root/KEY).read_bytes(),DATA)
        self.assertEqual(list(source.iterdir()),[source/KEY])
        self.assertEqual((source/KEY).read_bytes(),DATA)

    def test_failed_copy_preserves_source(self):
        source = self.parent/'attendance-evidence'
        source.mkdir()
        (source/KEY).write_bytes(DATA)
        with self.assertRaises(Rejected):
            copy_store(self.parent,'attendance-evidence-private-incomplete',[(KEY,str(len(DATA)),'0'*64)])
        self.assertEqual((source/KEY).read_bytes(),DATA)


if __name__=='__main__':
    unittest.main()
