# Synthetic recovery inventory pilot

This increment implements the inventory portion of the [coordinated recovery design](phase-7d-r3a-coordinated-recovery.md) on main baseline `648c5be2bbbf5f3c00bca07730c0e7941910dc00`. The archive contains encrypted evidence metadata. The JPEG, database dump, application credentials and enrolled factors are outside the archive. This is a same-host simulation. Off-host resilience, replacement-host MFA recovery, retention, the provisional 24-hour RPO and 8-hour RTO still require separate approvals and evidence.

## Operator procedure

From the trusted checkout on D: with the existing Node 22 and Python toolchain, use:

```powershell
python -B scripts/recovery-pilot/test_pilot.py
python -B scripts/recovery-pilot/pilot.py demo
```

Each command claims a fresh, exclusive numbered slot in the repository. A slot is never adopted for writing. The demo creates its own small synthetic JPEG copy and in-memory SQLite source. The CI-only mode checks the disposable container identity, run label, image pin, tmpfs and source size before cloning the runner database. It seeds the clone and reconciles a repeatable-read, read-only PostgreSQL projection of object key, MIME, byte length and SHA-256. The pilot accepts no DSN, file selection, evidence root or destination path.

Record the two values printed after **Public verification selector** with the simulated deputy outside the archive. Verify from a fresh process with `python -B scripts/recovery-pilot/pilot.py verify SLOT FINGERPRINT`, substituting the recorded values. Accept only exit zero. Use the independently recorded fingerprint even when a copied archive offers a replacement. Keep all generated files private. For cleanup, close the verifier, identify the exact slots created, confirm their absolute paths within this checkout and inspect for unexpected entries or reparse points. Remove only those verified disposable fixtures. An interrupted slot is consumed. Investigate unexpected objects before cleanup. No automated retention job is included.

## Integrity and custody

Slots now live under `r3b-synthetic-private` within the checkout. Acquisition pins the parent and checks current ownership plus a protected user/SYSTEM ACL on Windows or owner-only 0700 permissions on Linux. Child identity is compared across acquisition. Fail closed if a parent is untrusted; do not relax checkout ACLs. Use the same numbered selector with the verifier. Remove only inspected disposable slots and their empty pilot parent.

The external fingerprint authenticates the selected generation. It does **not** establish freshness. An older intact set intentionally verifies with its original independently held pin. A trusted latest-generation register and rollback policy remain future owner decisions.

The operator signs a manifest binding the format, synthetic scope, generation, archive key version, ciphertext digest and length. The custodian verifies sealed inventory bytes before issuing a separately signed receipt binding that generation to the signed manifest. The destination creates an exclusive completion marker last. Readers verify the external trust fingerprint, both signatures, receipt, marker, ciphertext, authenticated decryption and strict inventory grammar. A partial write or missing artifact fails verification. The trust record and synthetic escrow key are in separate directories outside the archive. Signing keys live in memory. The records-authority fixture has an empty disposition list. All four roles share one OS principal in this simulation.

The installed Node native Web Crypto provider performs single-use-generation AES-256-GCM encryption with a random 96-bit nonce and authenticated context, and Ed25519 signatures. Python invokes a fixed helper over private pipes. No encryption package, service, host certificate or persistent MFA secret is required. This covers aggregate inventory authentication, not durable escrow management or compromised-host protection.

Reconciliation checks both the database projection and the entire flat serving directory, rejecting aliases, unrecognized names, duplicates, missing files, byte discrepancies and extra entries. POSIX uses directory descriptors and no-follow opens; Windows pins directory handles against rename, checks reparse attributes on opened handles, and creates private directories with protected ACLs. Single-link regular files are checked by identity, size and modification state around reads. Inputs must be quiescent. These checks are not a coordinated snapshot of a hostile or externally writable source.

## Resource limits and evidence

Eight exclusive slots, 16 MiB charged writes per invocation, at most 32 records, 256 KiB per evidence object and 4 MiB total referenced bytes. The CI clone requires a template at or below 32 MiB inside the existing 512 MiB tmpfs. No additional image or dependency installation is part of the pilot. Windows verification passed 38 focused checks, including fresh-process verification, directory substitution, NTFS junctions, partial completion, independent trust and private failure diagnostics. Linux additionally exercises a file symlink. Five Windows development slots, including interrupted test fixtures, held 36 files totalling 8,422 logical bytes at the cleanup inventory; this measures payload bytes, not NTFS allocation.

Do not use the pilot against development data or for service restoration. Production release, real credentials and real employee data remain NO-GO. Issue #6 stays open. The Alpine exception expires January 19, 2027 UTC; Trixie remains rejected.

### Remediation evidence

Starting from `8805ee962abfdb3957ac4b30991558f5f2a2822d`, the Docker guard checks effective server data directory, built-in tablespaces, mount declarations, mount namespace, filesystem type and actual capacity before cloning. It refuses links under the disposable data directory. The CI probe projects bounded field sizes before JSON conversion. Six rejection cases feed captured-format command observations through the clone entry point and count attempted writes. Only CI exercises the live disposable server.

Both Docker and Web Crypto helpers use bounded concurrent stdout/stderr reads, a deadline and child reaping. Tests run real helpers for stdout overflow, stderr overflow and timeout. Fixed fixture acquisition checks a single regular file through pinned ancestors, a 387-byte read ceiling and the approved SHA-256. Directory replacement during acquisition must result in zero charged writes. Two independently sealed generations test manifest and receipt substitution and intentional older-set verification.

The final Windows suite passed 55 checks and charged 4,755 write bytes. The cleanup inventory across development attempts contained 57 files and 13,861 logical bytes. Exact-head Linux, PostgreSQL and cleanup outcomes are recorded in Draft PR #12. These safeguards assume a trusted checkout, toolchain, OS principal and Docker daemon. The physical host, independent custody and recovery objectives remain unverified.

### Endpoint identity and helper failures

The second remediation starts from `cab4a5f49842d7ac740ee769f9467a5c93928485`. The CI probe verifies the postmaster mount namespace and reads the cluster system identifier from the inspected tmpfs. Privileged SQL clears the container environment, pins the Unix socket, port, role and database, and rechecks the cluster ID, postmaster PID and start marker, storage path and tablespaces in the same connection that performs each write. CI deliberately supplies conflicting libpq environment settings outside the cleared environment and checks that a rejected endpoint leaves no clone or seed table. This fixture assumes an isolated, trusted CI Docker daemon.

The helper propagates reader failures to the caller and discards partial output even after a zero exit. No captured exception detail is published. A container-side deadline and PostgreSQL statement and lock limits bound the disposable database operations independently of the host-side Docker client. This does not establish generic Docker exec cancellation.

Windows passed 57 focused checks and charged 4,755 write bytes. Cleanup removed 20 generated files totaling 5,136 logical bytes. The draft PR records exact-head CI and disposable cleanup evidence.
