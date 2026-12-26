# Changelog

All notable changes to `@blocklog/sdk` will be documented in this file.

## [Unreleased]

## [2.0.0] - 2026-12-26

### Upgrading from 1.x
- `shutdown()` now resolves to a `ShutdownResult`. Check `ok` and `pending`:
  undelivered events are kept (and persisted when persistence is on) instead of
  being dropped. It waits at most `shutdownTimeout` (default 10 s).
- A failed `flush()` rejects with `BlocklogDeliveryError` and keeps the events
  queued. Catch it where you call `flush()`; events no longer move to the
  dead-letter queue on a transport failure.
- `enqueue` throws `BlocklogQueueFullError` once `maxQueueSize` (default 10000)
  events are undelivered. Raise the limit or flush more often.
- `verify.log` and `verify.batch` reject with `ConflictError` (409) when
  verification ran and failed; `NotFoundError` now means only an unknown id.
- `verifyReceipt` results gain `unsignedFields`; treat those receipt fields as
  unauthenticated.
- No adapter ships. For a policy you run yourself, use `executeCustomerAction`;
  the records it produces are self-reported and never authoritative receipts.
- 1.1.0 changes also apply if you are coming from 1.0.x: the default API base is
  `https://api.blocklogsecurity.com`, and `decisions.update`, `replay.verify` and
  `replay.replay` are deprecated.

### Added
- Customer-executed actions: `client.executeCustomerAction({ run, idempotencyKey, ... })`
  authorizes, waits for or returns a pending approval, consumes the permission,
  runs `run` at most once and reports the outcome. Errors and timeouts are
  reported as `OUTCOME_UNKNOWN`; `ActionNotPerformed` reports `FAILED` or
  `CANCELLED`. A failed report is retried without rerunning `run`, otherwise
  the result is `REPORT_PENDING`.
- `executionGateway.reportCustomerOutcome`, `issueSelfReportedRecord`,
  `listSelfReportedRecords`, `getSelfReportedRecord`, `exportSelfReportedRecord`
  and `verifySelfReportedRecordOnline`; `execution_mode` on `verify` and
  `consume`; `external_reference` and `evidence_hash` on `recordOutcome`; new
  response fields (`execution_mode`, `report_deadline`, `self_reported_record_id`, ...).
- `verifySelfReportedRecord` and `trustRootsFromJwks`: offline verification of
  `blocklog-self-reported-record/1.0`, checked against the shared
  cross-language vectors. Results always say `authoritative: false` and
  `outcome_independently_verified: false`.

### Changed
- `ReceiptVerificationClient` rejects a self-reported record by name.

### Fixed
- With a backend that has the matching fix, `verify.log` and `verify.batch`
  reject with `ConflictError` (409, the verification result in the message) when
  verification ran and failed, for example on a tampered payload. They rejected
  with `NotFoundError` (404), which looked like an unknown id.
- Queued events could be lost. `flush()` and `shutdown()` cleared the memory,
  persistent and dead-letter queues, discarding events that failed to send or
  were enqueued while a flush ran. Events now leave the queue only once the
  backend acknowledges them (`ingested` and `log_ids` match the batch).
- Idempotency keys are random per event. Two events of the same type, trace and
  session within one millisecond shared a key and the backend stored only one.
- A `flush()` called while another was running returned `{ ingested: 0 }` at
  once; it now waits for the flush in progress.
- `enqueue` flushes when `batchSize` events are queued.
- `persistenceEnabled: true` was ignored by config resolution.
- A batch the backend refused because of one event (409 for a reused
  idempotency key, 400/422 validation, 413) blocked the queue. The SDK now
  resends that batch one event at a time with the same keys: events already
  stored deduplicate, the rejected event moves to the dead-letter queue with
  the backend's reason (and an `event:rejected` emitter event), and the rest
  are delivered.

### Changed
- `shutdown()` returns a `ShutdownResult` (`ok`, `pending`, `rejected`,
  `persisted`, `error`) and keeps undelivered events instead of discarding them.
  It waits at most `shutdownTimeout` (default 10 s) for the final flush.
- A failed flush rejects with `BlocklogDeliveryError` and keeps the events
  queued; it no longer moves them to the dead-letter queue.

### Added
- `maxQueueSize` (default 10000): `enqueue` throws `BlocklogQueueFullError`
  when that many events are undelivered, instead of growing without bound.
- `verifyReceipt` returns `unsignedFields`: the receipt fields present that the
  Ed25519 signature does not cover (for example `metadata`, `created_at`,
  `attestations`), with a warning naming them. Those values are not
  authenticated; a receipt can verify while they have been altered.

## [1.1.0] - 2026-12-24

### Added
- Support for Contextra, Agent Mesh, Managed Runtime, Model Gateway, Operations APIs, and client event attestation.
- `authorize` resumes an action approved by a reviewer through `approval_id`.

### Changed
- The default API base is `https://api.blocklogsecurity.com`.
- Private requests refuse redirects and never echo response bodies in errors.

### Deprecated
- `decisions.update`, `replay.verify` and `replay.replay`. The API has no such routes.

### Fixed
- `approvals.status` and `executionGateway.listReceipts` call the routes the API serves.
- `approvals.create` accepts `executionId`, which the API requires.
- The approval, decision and replay guides and examples describe the real flows.
- The User-Agent header reports the package version (it was fixed at 1.0.0).
- Canonical JSON matches the Python reference numeric profile.
- Dependency advisories, including the semver ReDoS (GHSA-rfgr-cjwv-66j6).
