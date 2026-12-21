---
id: wf-4
title: Scaffold Bun service and wire the Proton SDK client
type: task
status: open
blocked_by: []
assignee: opencode
---

## Question

Stand up the project skeleton and prove the SDK wiring works in Bun.

- Bun workspace, TypeScript strict config, lint/format, Dockerfile.
- Vendor `proton-drive-sdk-account` from the SDK repo (or pin a git submodule/commit).
- Minimal wiring: HTTP client, SRP and OpenPGP crypto modules, memory caches, account adapter.
- A smoke script that constructs `ProtonDriveClient` and lists the root folder with a real or recorded session.
- Config skeleton: root path, ACCESS_KEY/SECRET, Proton session path, cache path.

Deliverable: `bun run check` plus a documented local smoke run.

## Progress

- 2026-12-21: Bun workspace, strict tsconfig, Biome, mise tasks and Dockerfile created.
- Account module vendored from SDK commit `c283f75`; crypto endpoint, HTTP client and SQLite entity cache wired.
- `bun run login` verified against a real account; `src/dev/smoke-drive.ts` lists MyFiles.
- S3 service implemented and covered by 46 tests with a fake backend; boto3 and rclone pass against it.
- Live boto3 bucket lifecycle (create/head/list/delete) verified against the real Proton account; the root folder `s3/` was created. Object upload smoke test is blocked on network approval for `fra-storage.proton.me`.
