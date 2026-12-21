# Work in progress

Updated: 2026-12-21

## Status

- [x] Project scaffold: Bun, strict TypeScript, Biome, mise toolchain, conventional commits, git-cliff.
- [x] Proton web sign-in (`bun run login`) with a session file on disk, verified against a real account.
- [x] Drive SDK wiring: account module, crypto endpoint, HTTP client, SQLite entity cache, Drive client.
- [x] S3 core: SigV4 verification, bucket lifecycle, object PUT/GET/HEAD/DELETE, range GET, list v1/v2, copy, batch delete, multipart upload, aws-chunked decoding.
- [x] 46 unit/integration tests with an in-memory Drive backend (TDD for the S3 layer).
- [x] Real-client tests against the fake-backed endpoint: full boto3 suite and rclone multipart upload round-trip.
- [x] Live Proton test for bucket operations (boto3: create/head/list/delete through the S3 API) - the root folder `s3/` was created on the Drive.
- [x] Helm chart, Dockerfile, CI and release workflows (container + chart to GHCR).
- [x] Local checks pass: `mise run check` (Biome, `tsc --noEmit`, 46 tests), `helm lint`, `kubeconform`, `actionlint`, `hadolint`.
- [ ] Container build: blocked locally (Docker Hub is not allowed); the CI workflow builds it on GitHub.
- [ ] Live Drive upload/download smoke test: blocked on network approval for the block storage host.
- [ ] End-to-end test with s3fs and Longhorn (boto3 and rclone already pass against the fake backend).

## Blockers

1. **Storage host not allowed.** Uploads go to `fra-storage.proton.me` (block storage), which the sandbox still blocks (`403 Approval required`). `drive-api.proton.me` and `account.proton.me` are already allowed.
   - Fix: approve the host in the sandbox policy, e.g. `sbx policy allow network --sandbox workspace fra-storage.proton.me`.
   - Then rerun: `S3DRIVE_ROOT=s3drive-smoke/ bun src/dev/smoke-backend.ts`.
   - Storage hosts are region-specific; `*.proton.me` may be needed if the account moves.
2. **Docker Hub not allowed.** `docker build` fails resolving `oven/bun:1.5.0` / `docker/dockerfile`. The release workflow builds on GitHub Actions instead.
3. **mise.lock cannot be generated here.** `mise lock` needs helm checksums from `get.helm.sh`, which is blocked. Run `mise lock` in an unrestricted environment and commit the result.

## Open questions / decisions

- **Key collisions.** S3 allows an object `a` and `a/b` at the same time; Proton Drive cannot have a file and a folder with the same name. Current behavior: HTTP 409. Decide whether to encode object names, keep a flat namespace, or accept the limitation.
- **List performance.** `ListObjects` walks the bucket tree on every request (the SDK cache helps, but it is O(tree)). For large buckets, decide whether to maintain a SQLite key index.
- **Virtual-host addressing.** s3fs defaults to virtual-host style; it needs `use_path_request_style` today. Decide whether to support `bucket.host` (needs a configured suffix).
- **Multipart staging space.** Completing an upload writes a second copy of the object on the PVC before uploading. Decide retention, max object size and cleanup for abandoned uploads.
- **Chunk signatures.** `aws-chunked` framing is decoded, but per-chunk signatures are not verified (the outer SigV4 signature is). Decide if that is acceptable.
- **Copy semantics.** `x-amz-metadata-directive: REPLACE` is ignored and `UploadPartCopy` is not implemented.
- **Crypto cache.** Entity cache is on the PVC; the crypto cache is in memory (material is re-derived after restart). Decide whether to persist it.
- **Event resume.** Latest event ids are in memory; a restart does a full refresh. Decide whether to persist them.
- **ETag fallback.** Files uploaded outside the gateway have no stored MD5 and use Proton's SHA1 as ETag.
- **Bucket delete.** Always moves to Proton trash, regardless of the object delete mode.

## Decisions

- Path-style S3 addressing for v1.
- One Proton account, one S3 key pair, one deployment.
- Bucket = folder under the configured Drive root.
- Overwrite keeps history: a new Proton revision is uploaded. Not configurable.
- Object delete defaults to Proton trash (SDK `trashNodes`).
- Multipart is part of v1 (research showed s3fs/rclone/Longhorn all use it).
- Uploads are staged to disk first, so size, MD5, SHA1 and SHA256 are known before the Proton upload.
- Web sign-in is the only Proton auth flow; the session file is the source of truth because refresh tokens rotate.

## Known limitations

- No S3 versioning, ACLs, bucket policies, lifecycle, notifications, Object Lock, SSE or website hosting.
- `ListObjects` returns keys sorted in memory; no URL-encoded listing (`encoding-type=url` is echoed but not applied).
- Zero-byte directory markers are synthesized from real Proton folders in flat listings.
- Single replica only: two pods must not share a session file or cache.
