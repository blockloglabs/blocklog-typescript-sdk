# Changelog

All notable changes to `@blocklog/sdk` will be documented in this file.

## [1.1.0] - Unreleased

### Added
- Support for Contextra, Agent Mesh, Managed Runtime, Model Gateway, Operations APIs, and client event attestation.
- `authorize` resumes an action approved by a reviewer through `approval_id`.

### Changed
- The default API base is `https://api.blocklogsecurity.com`.
- Private requests refuse redirects and never echo response bodies in errors.

### Fixed
- The User-Agent header reports the package version (it was fixed at 1.0.0).
- Canonical JSON matches the Python reference numeric profile.
- Dependency advisories, including the semver ReDoS (GHSA-rfgr-cjwv-66j6).
