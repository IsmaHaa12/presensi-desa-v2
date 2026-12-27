# Phase 7D-R3C coordinated recovery drill

**Decision requested:** independent review of the isolated synthetic drill. The replacement PostgreSQL instance runs on the same Docker host. Its data directory, server identity, ports, passwords and runtime binding differ from the source. The source is stopped before the target starts. All four custody roles are simulated by one OS principal.

## Operator procedure

1. Start with the R3B baseline `c74c1d2ce6e6fe2980c848981f30a4f872792913`, a trusted checkout, cached Node/Python/Prisma tools, built API and the reviewed Linux amd64 Alpine image. Windows requires a D: checkout and the existing Docker Desktop Linux engine. The harness accepts no URL, path, generation, image or container selector. It refuses an expired image exception or missing image. If prerequisites are missing, stop. Do not supply a development DSN or MFA key.
2. From the repository root run `python -B scripts/recovery-pilot/test_drill.py`, then `python -B scripts/recovery-pilot/drill.py` (use `python3` on the Linux runner). Use a private terminal. Do not redirect private helper IPC, inspect container environments or publish staging. The normal result is a small JSON record with timings, sizes, counts and cleanup status.
3. The harness creates fresh private directories and labeled containers on a dedicated Docker bridge. The database port is published only on loopback. Inter-container communication and IP masquerading are disabled. There is no HTTP listener. The database runs under UID 70 on bounded tmpfs, with a read-only root, all capabilities dropped and no host volume. Before database writes, the harness checks mount backing, tablespaces, postmaster and system identity. Socket SQL checks identity inside the same connection. The migration role gets a new password. The app probe checks both the restricted role and a per-cluster database marker.
4. Freeze application and migration logins, verify zero other client connections and keep the evidence writer and sweeper stopped. The backup reader takes a custom-format dump. The operator reconciles both directions of the JPEG inventory and seals the dump, evidence and configuration. The custodian signs a receipt. The deputy holds the trust record and MFA wrapping key outside the archive. Completion requires a final marker and authenticated readback. The phase simulates key release locally.
5. After capture, apply the synthetic disablement, session revocation, recovery-code use, deletion and hold to the source. The records authority signs the decisions through the simulated declaration. Keep the approval fingerprint, generation selector and signed-decision digest available independently of the archive. Start the recovery clock at declaration, stop the source and allocate a fresh target. Verify the independent receipt, manifest, chunks, factor escrow, inventory, target identity and approved decisions before restoring.
6. Restore in a single transaction using the restore login assuming the non-login owner. Keep runtime and migration logins disabled. Compare the full logical dump, role matrix and inventory to the capture before authorized differences. Replay the security decisions, invalidate restored sessions, pending challenges, grants and QR access, and preserve the audit trail. Publish just the permitted evidence; put held evidence in the separate private hold directory. Restore login eligibility only after file reconciliation, then run the restricted-runtime functional probes with the recovered synthetic key. The environment stays isolated throughout and is destroyed after verification.
7. Require a successful exit and cleanup marker. Independently check `docker ps -aq --filter label=sipdes.r3c` and `docker network ls -q --filter label=sipdes.r3c` on the same engine, and check for remaining checkout-local `r3c-synthetic-*` directories. An interrupted run without a completion marker is ineligible. If the host or harness dies during cleanup, quarantine and identify the exact run resources before any operator action. Never prune or recursively delete unrelated resources. Keep secrets, dumps, evidence, keys and token digests out of review artifacts.

## Acceptance matrix

| Gate | Observed Windows result |
|---|---|
| Disposable source/destination and migrations | Two distinct server identities, fresh target, loopback-only bindings; all eight migrations deployed on the disposable source, verified before capture. Source or occupied target rejected. |
| Schema, privileges, rows and evidence | Full plain logical dump fingerprint matched before reconciliation, including restored schema, rows, sequence state and object ACLs. Role capabilities, owner membership and database CONNECT/CREATE matched. Three signed evidence entries matched size, SHA-256 and files. |
| Broken or stale generation | Seven focused archive tests passed. Genuine cross-generation substitutions, foreign pin and wrong key rejected. An older intact archive verified only under its original approval. Missing completion, altered chunk and empty serving root rejected by the live drill. |
| Interrupted restore | Closing a restore-role connection with uncommitted DDL and attempting a truncated custom restore each left the target schema empty. The verified complete restore then succeeded. |
| Authentication and MFA | A valid source admin session and recovery code worked after capture. The restored runtime rejected the now-disabled account, previously used code, post-capture revoked session, already-revoked session and expired session. The admin passed a new TOTP challenge using the recovered factor key. |
| Application access | The active employee retrieved three attendance history records and their leave detail. The verified admin retrieved the same leave and a two-day individual report. A second authenticated employee saw an empty leave list and received 404 for the other employee's request. |
| Deletion and hold | Of three synthetic JPEGs, one remained in serving storage, one was preserved with its reference and matching bytes under hold, and one was excluded from restored references and files. Both roots reconciled separately. Historical attendance remained readable. |
| Cleanup | Harness verified removal of each created container, network and private directory. A separate Windows inspection found no drill-labeled containers, networks or volumes, matching helpers or staging directories. |

## Measured Windows result

| Measurement | Observed |
|---|---:|
| Capture boundary through authenticated readback | 3.078 s |
| Age of captured state at declared outage (provisional RPO ≤24 h) | 5.437 s |
| Declaration through fresh target and passing application probes (provisional RTO ≤8 h) | 7.078 s |
| End-to-end execution through cleanup | 21.937 s |
| Source database / used source PGDATA tmpfs | 9,377,459 / 49,778,688 bytes |
| Custom dump / total private file payload written, including negative fixtures | 112,145 / 413,853 bytes |

The approved cap was 2 GiB. The primary data tmpfs is limited to 256 MiB per container, scratch tmpfs to 20 MiB combined, container memory to 512 MiB, and harness file writes to 16 MiB per process. Source and replacement run sequentially. File payload measures bytes written; it excludes filesystem allocation overhead. Docker engine metadata and layer storage were not measured as an exact peak. These timings describe a small, recently captured fixture on a warm host. They do not establish a backup frequency or a production recovery time.

## Remaining limits and release gates

- The fixture checks object-level authorization through actual application services, including the database-side leave permission check. Browser, HTTP, camera, direct file retrieval through a deployed server and operator response times are outside this drill. The existing foundation CI covers separate application regressions.
- Archive, deputy trust, escrow and signed decisions are in separate private locations on the same host. Off-host survivability, physical replacement, institutional custody, a durable latest-generation register, transfer times and completeness of a real post-backup disposition register remain unverified. Real approval of RPO, RTO, retention, deletion and holds is pending.
- This is a bounded harness for known synthetic records. The disposition format is not a general recovery tool. Reconcile real password resets, factor revocations, TOTP replay watermarks and other post-boundary security changes before any future operational release. No production key portability or secure erasure claim follows from local cleanup.
- The isolated bridge has no public listener. Docker/OS administrators retain access to this host. Bounded helpers, container-side command timeouts and disposable container cleanup do not establish generic Docker exec cancellation.
- All eight tracked migration blobs match the baseline. The pre-existing Windows copies of migrations seven and eight have CRLF line endings; the corresponding Git blobs use LF. This phase left those files untouched. No migration was deployed to the persistent database.
- Issue #6 stays open. The Alpine synthetic-only exception expires January 19, 2027 UTC. Trixie remains rejected. Production, real credentials and real employee data remain **NO-GO**.
