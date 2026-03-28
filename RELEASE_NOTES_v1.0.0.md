# v1.0.0 Release Notes

Release date: 2026-03-28
Tag: `v1.0.0`
Commit: `98b1a23`

## Summary

This release stabilizes the verification pipeline for both backend API tests and frontend E2E tests, and aligns documentation with the current runnable state.

## What Changed

- Fixed backend Jest baseline setup to avoid local `.env` pollution during test runs.
- Added dedicated Jest setup file for deterministic test environment variables.
- Aligned deployment route behavior to auto-generate office ingress host when ingress is enabled without explicit host.
- Updated backend API tests to match current security constraints (avatar allowlist and invitation password policy).
- Refactored Playwright test runtime wiring for reliable frontend/backend startup in local E2E runs.
- Hardened E2E selectors and auth bootstrap logic to reduce flaky failures.
- Updated project README and test report to reflect current verified outcomes.

## Verification

- Backend API tests: `76 passed, 76 total`
- Frontend E2E tests: `27 passed, 27 total`

## Scope

Files included in this release commit:

- `README.md`
- `TEST_REPORT.md`
- `playwright.config.ts`
- `server/jest.config.js`
- `server/jest.setup.js`
- `server/src/routes/deployments.ts`
- `server/src/tests/api.test.ts`
- `tests/e2e.spec.ts`
