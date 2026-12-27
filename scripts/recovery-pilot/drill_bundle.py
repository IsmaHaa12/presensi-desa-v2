"""Bounded drill archive. Trust, receipt, wrapping key and declaration live outside the archive."""
import base64
import secrets

from pilot import META, Verifier, crypto, digest, enc, packed, require, unpack

CHUNK = 16 * 1024
MAX_BYTES = 512 * 1024


def aad(generation, purpose):
    return enc(packed(['r3c-v1', generation, purpose]))


def opened(key, envelope, context):
    return base64.b64decode(crypto('open', key=key, context=context, **unpack(envelope)), validate=True)


def archive(dirs, generation, payload, mfa):
    key = generation.key
    g = generation.generation
    require(0 < len(payload) <= MAX_BYTES, 'Capture exceeds drill limit.')
    chunks = []
    for index, start in enumerate(range(0, len(payload), CHUNK)):
        raw = packed(crypto('seal', key=key, data=enc(payload[start:start+CHUNK]), context=aad(g, index)))
        dirs['archive'].write_once(f'part-{index}', raw)
        chunks.append(digest(raw))
    wrap = enc(secrets.token_bytes(32))
    dirs['deputy'].write_once('wrap', wrap.encode())
    factor = packed(crypto('seal', key=wrap, data=enc(mfa.encode()), context=aad(g, 'factor')))
    dirs['custodian'].write_once('factor', factor)
    manifest = generation.signed(dict(generation=g, chunks=chunks, bytes=len(payload),
                                      sha256=digest(payload), factor=digest(factor)), generation.operator)
    dirs['archive'].write_once('manifest', manifest)
    target = dirs['archive']
    trust = generation.verifier.trust()
    require(trust['context']['generation'] == g, 'Generation approval mismatch.')
    signed = target.read('manifest', META)
    require(read_payload(dirs, trust, signed, complete=False) == (payload, mfa),
            'Staged capture failed authenticated readback.')
    receipt = generation.signed(dict(generation=g, manifest=digest(signed)), generation.custodian)
    dirs['custodian'].write_once('bundle-receipt', receipt)
    stored = dirs['custodian'].read('bundle-receipt', META)
    verify_receipt(stored, signed, trust)
    target.write_once('complete', packed(dict(receipt=digest(stored))))


def verify_receipt(receipt, signed, trust):
    require(Verifier.authenticated(receipt, trust['custodian']) ==
            dict(generation=trust['context']['generation'], manifest=digest(signed)), 'Independent receipt mismatch.')


def recover(dirs, verifier, approved, replacement_key=None):
    trust = verifier.trust()
    require(approved == trust['context']['generation'], 'Generation superseded or unapproved.')
    target = dirs['archive']
    receipt = dirs['custodian'].read('bundle-receipt', META)
    require(unpack(target.read('complete', META)) == dict(receipt=digest(receipt)), 'Incomplete bundle.')
    signed = target.read('manifest', META)
    verify_receipt(receipt, signed, trust)
    return read_payload(dirs, trust, signed, complete=True, replacement_key=replacement_key)


def read_payload(dirs, trust, signed, *, complete, replacement_key=None):
    g = trust['context']['generation']
    target = dirs['archive']
    manifest = Verifier.authenticated(signed, trust['operator'])
    count = (manifest['bytes'] + CHUNK - 1) // CHUNK
    require(manifest['generation'] == g and 0 < manifest['bytes'] <= MAX_BYTES
            and len(manifest['chunks']) == count and target.names(count+2) ==
            ({'manifest', *(f'part-{i}' for i in range(count))} | ({'complete'} if complete else set())), 'Invalid bundle inventory.')
    key = unpack(dirs['custodian'].read('escrow.json', META))
    require(key['version'] == trust['context']['archive_key_version'], 'Wrong escrow version.')
    payload = bytearray()
    for i, expected in enumerate(manifest['chunks']):
        raw = target.read(f'part-{i}', META)
        require(digest(raw) == expected, 'Ciphertext integrity mismatch.')
        part = opened(replacement_key or key['key'], raw, aad(g,i))
        require(len(part) == min(CHUNK, manifest['bytes'] - len(payload)), 'Invalid chunk size.')
        payload.extend(part)
    require(digest(payload) == manifest['sha256'], 'Capture digest mismatch.')
    factor = dirs['custodian'].read('factor', META)
    require(manifest['factor'] == digest(factor), 'Factor escrow mismatch.')
    mfa = opened(dirs['deputy'].read('wrap',128).decode(), factor, aad(g,'factor')).decode()
    return bytes(payload), mfa
