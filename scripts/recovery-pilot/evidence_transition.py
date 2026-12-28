"""Quiesced, copy-only cutover. No application or database configuration changes."""
import csv
import hashlib
import os
import re
import sys
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
from evidence_reader import JPEG, LIMIT, parent_directory, publish
from safe_files import require


def copy_store(parent, target, rows):
    require(re.fullmatch(r'attendance-evidence-private-[a-z0-9-]{1,32}',target),'Invalid destination.')
    expected = {}
    for key, size, digest in rows:
        require(JPEG.fullmatch(key) and key not in expected and len(expected)<100000 and
                0<int(size)<=LIMIT and re.fullmatch('[a-f0-9]{64}',digest),'Invalid inventory.')
        expected[key] = int(size),digest
    with parent_directory(parent) as base, base.child('attendance-evidence',private=False) as src:
        require(src.names(100000)==set(expected),'Unreconciled source directory.')
        with base.child(target,create=True) as dst:
            for key,(size,digest) in expected.items():
                data = src.read(key,size)
                require(len(data)==size and hashlib.sha256(data).hexdigest()==digest,'Source mismatch.')
                publish(dst,key,data)
                require(dst.read(key,size)==data,'Copy mismatch.')
            require(src.names(100000)==dst.names(100000)==set(expected),'Inventory changed.')
    return len(expected)


if __name__=='__main__':
    try:
        require(os.name=='nt' and len(sys.argv)==3 and sys.argv[1]=='--confirmed-quiesced-copy',
                'Explicit Windows cutover approval required.')
        parent = Path(__file__).resolve().parents[2]/'.local'
        count = copy_store(parent,sys.argv[2],csv.reader(sys.stdin))
        print(f'Verified private copy: {count} objects. Configuration switch is manual.')
    except Exception:
        sys.exit('Copy refused or incomplete. Keep the previous configuration and quarantine any partial copy.')
