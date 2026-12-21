# Work in progress

Updated: 2026-12-21

## Status

- [x] Project scaffold: Bun, strict TypeScript, Biome, mise toolchain, conventional commits, git-cliff.
- [x] Proton web sign-in (`bun run login`) with a session file on disk, verified against a real account.
- [x] Drive SDK wiring: account module, crypto endpoint, HTTP client, SQLite entity cache, Drive client.
- [x] S3 core: SigV4 verification, bucket lifecycle, object PUT/GET/HEAD/DELETE, range GET, list v1/v2, copy, batch delete, multipart upload, aws-chunked decoding.
- [x] 46 unit/integration tests with an in-memory Drive backend (TDD for the S3 layer).
- [x] Real-client tests against the fake-backed endpoint: full boto3 suite and rclone multipart upload round-trip.
- [x] Live Proton backend smoke test: upload, download, range download, new revision, copy, trash.
- [x] Live end-to-end S3 test through the gateway against Proton Drive (boto3): create bucket, put/get/head, range, list, copy, 11 MiB multipart upload, delete objects, delete bucket.
- [x] Helm chart, Dockerfile, CI and release workflows (container + chart to GHCR); `helm lint`, `kubeconform`, `actionlint`, `hadolint` pass.
- [x] `mise run check` passes locally (Biome, `tsc --noEmit`, 46 tests) and `mise.lock` is committed.
- [x] Container image and Helm chart released by GitHub Actions (`v0.1.0`): multi-arch image at `ghcr.io/kbudde/s3drive:0.1.0`, chart at `oci://ghcr.io/kbudde/charts/s3drive:0.1.0`. A local `docker build` is still blocked by the Docker Hub CDN.
- [ ] End-to-end test with s3fs and Longhorn (boto3 and rclone already pass).

## Blockers

1. **Docker Hub CDN not reachable (local builds only).** `docker build` fails downloading `docker/dockerfile` / `oven/bun` blobs from `production.cloudfront.docker.com` (403). The release workflow builds on GitHub Actions, where this works. To build locally, allow `production.cloudfront.docker.com` and `auth.docker.io` / `registry-1.docker.io`.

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
- `ListObjects` returns keys sorted in memory; URL-encoded listing (`encoding-type=url`) is echoed but not applied.
- Zero-byte directory markers are synthesized from real Proton folders in flat listings.
- Single replica only: two pods must not share a session file or cache.
