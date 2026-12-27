"""On-disk negative cases; only the parameterless drill creates disposable databases."""
import secrets
import unittest
from unittest.mock import patch
from contextlib import ExitStack

from drill import disk
from drill_bundle import CHUNK, archive, recover
from pilot import Generation, Rejected, Verifier, enc


class BundleChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        stack = ExitStack()
        cls.addClassCleanup(stack.close)
        cls.current, cls.older = [stack.enter_context(disk()) for _ in range(2)]
        cls.payload = secrets.token_bytes(CHUNK + 1)
        cls.factor = secrets.token_urlsafe(32)
        cls.new, cls.old = Generation(cls.current), Generation(cls.older)
        for dirs, gen in ((cls.current, cls.new), (cls.older, cls.old)):
            archive(dirs, gen, cls.payload, cls.factor)

    def test_interrupted_publication(self):
        for store, at in [('archive','part-0'), ('custodian','bundle-receipt')]:
            with self.subTest(at=at), disk() as dirs:
                gen = Generation(dirs)
                read = dirs[store].read
                def interrupted(name, limit):
                    if name == at:
                        raise OSError('Injected read failure.')
                    return read(name, limit)
                with patch.object(dirs[store], 'read', interrupted), self.assertRaises(OSError):
                    archive(dirs, gen, self.payload, self.factor)
                self.assertNotIn('complete', dirs['archive'].names(64))
                if at == 'part-0':
                    self.assertNotIn('bundle-receipt', dirs['custodian'].names(64))
                with self.assertRaises((Rejected, OSError)):
                    recover(dirs, gen.verifier, gen.generation)

    def test_authenticated_round_trip(self):
        recovered = recover(self.current, self.new.verifier, self.new.generation)
        self.assertTrue(recovered == (self.payload, self.factor))

    def test_substituted_complete_archive(self):
        with self.assertRaisesRegex(Rejected, 'Incomplete bundle'):
            recover({**self.current, 'archive': self.older['archive']}, self.new.verifier, self.new.generation)

    def test_substituted_receipt_and_archive(self):
        with self.assertRaisesRegex(Rejected, 'Signature rejected'):
            recover({**self.current, 'archive': self.older['archive'], 'custodian': self.older['custodian']},
                    self.new.verifier, self.new.generation)

    def test_stale_generation(self):
        with self.assertRaisesRegex(Rejected, 'superseded'):
            recover(self.older, self.old.verifier, self.new.generation)
        self.assertTrue(recover(self.older, self.old.verifier, self.old.generation) == (self.payload, self.factor))

    def test_external_pin(self):
        with self.assertRaisesRegex(Rejected, 'fingerprint rejected'):
            recover(self.current, Verifier(self.current, self.old.verifier.trust_digest), self.new.generation)

    def test_wrong_decryption_key(self):
        with self.assertRaisesRegex(Rejected, 'helper operation rejected'):
            recover(self.current, self.new.verifier, self.new.generation, enc(secrets.token_bytes(32)))

    def test_invalid_parent_without_release(self):
        with self.assertRaises((Rejected, FileNotFoundError)):
            recover({**self.current, 'deputy': self.current['serving']}, self.new.verifier, self.new.generation)
        self.assertFalse(self.current['serving'].names(0))


if __name__ == '__main__':
    unittest.main()
