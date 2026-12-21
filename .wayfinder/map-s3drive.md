---
id: map-s3drive
title: s3drive
label: wayfinder:map
---

## Destination

A working S3-compatible gateway in TypeScript (Bun) that stores objects in Proton Drive and deploys to Kubernetes with Helm: SigV4 auth via one ACCESS_KEY/SECRET pair, buckets as folders under a configurable Drive root, compatible with boto3, rclone, s3fs and Longhorn as a backup target.

## Notes

- Domain: S3 HTTP API semantics on top of the Proton Drive TypeScript SDK.
- SDK reference: https://github.com/ProtonDriveApps/sdk. TS client `@protontech/drive-sdk`; incubating account module `proton-drive-sdk-account` (unpublished, vendor from the repo); the repo's `cli/` is the reference wiring for auth, HTTP client, caches and crypto.
- Proton third-party rules: honest `x-pm-appversion` (`external-drive-s3drive@<semver>-<channel>`), no Proton branding, third-party credential disclosure, event-based sync. The SDK is not officially supported for third-party production use; it is aimed at personal, non-commercial projects.
- Runtime Bun, single replica, PVC for session and caches, Helm chart in the deliverable.
- Execution is in scope for this map: tickets may deliver working code, not only decisions.
- Local tracker convention: the map is `.wayfinder/map-s3drive.md`; tickets are `.wayfinder/ticket-*.md` with YAML frontmatter (`id`, `title`, `type`, `status`, `blocked_by`, `assignee`).
- Standing decisions from initial grilling: Drive root is per-instance config (two instances = two roots); a bucket is a subfolder under the root; one Proton account per deployment; exactly one S3 keypair; target clients boto3, rclone, s3fs and Longhorn; overwrite always keeps history as a new Proton revision (not configurable); delete configurable with trash default; ETag = stored MD5 with Proton SHA1 fallback.
- Build tooling (2026-12-21): mise for tools, Biome for lint/format, strict TypeScript, TDD with `bun test`, conventional commits + commitlint, git-cliff release notes, GitHub Actions releasing the container image and Helm chart to GHCR.

## Decisions so far

- [Choose Proton auth and session provisioning](ticket-001-proton-auth.md): web sign-in bootstrap (option A); the PVC session file is the source of truth because refresh tokens rotate; verified against a real account.
- [Define v1 S3 API surface for target clients](ticket-002-s3-api-surface.md): multipart is required in v1; s3fs needs ListObjects v1, path-style addressing and directory markers; rclone verifies composite multipart ETags; Longhorn uses ListObjectsV2.

## Not yet specified

- Presigned URLs: only if a target client needs them.
- Conditional requests (`If-Match`, `If-None-Match`, `If-Modified-Since`) and checksum headers: graduate with metadata work if clients use them.
- Longhorn's exact S3 call pattern: may add multi-object delete or `GetBucketLocation`.
- Root path bootstrap: auto-create the configured root when missing, or fail fast.
- Bucket-name validation vs Proton folder-name limits (case sensitivity, Unicode, length).
- Key/folder name collisions (S3 allows `a` and `a/b`; Proton Drive does not).
- Multipart staging retention and max object size on the PVC.
- Rate-limit and backpressure behavior for large Longhorn backups.
- Observability: logs, metrics, health endpoints.
- Implementation tickets for the S3 router, bucket/object handlers and multipart once the surface and mapping are pinned.

## Out of scope

- S3 versioning, ACLs, bucket policies, lifecycle rules, notifications, Object Lock, Select, SSE-C/SSE-KMS, website hosting, transfer acceleration.
- Multiple Proton accounts, multiple S3 keypairs, multi-tenant deployments.
- Proton Drive Photos, sharing/invitations, devices, public links.
- Proton branding or any UI beyond the HTTP API and operational endpoints.
