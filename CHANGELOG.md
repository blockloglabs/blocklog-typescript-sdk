# Changelog

All notable changes to `@blocklog/sdk` will be documented in this file.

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
