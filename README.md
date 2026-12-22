# s3drive

An S3-compatible gateway backed by [Proton Drive](https://proton.me/drive).

The service speaks the S3 HTTP API, stores objects in Proton Drive and exposes a
configurable Drive root (default `s3/`). Every S3 bucket is a folder below that
root, so two deployments with different roots are isolated from each other.

> [!WARNING]
> Early development. Core S3 operations (bucket lifecycle, object CRUD, range
> reads, listing, copy and multipart upload) are implemented and tested against
> Proton Drive. Advanced S3 features are not supported; see
> [Supported S3 API](#supported-s3-api). The remaining design work is tracked in
> the [wayfinder map](.wayfinder/map-s3drive.md).

## Design

- **Runtime**: TypeScript on [Bun](https://bun.sh), packaged as a container.
- **Backend**: the official Proton Drive TypeScript SDK (`@protontech/drive-sdk`)
  with the incubating account module vendored from the SDK repository.
- **Auth (S3 side)**: AWS Signature V4 with one `ACCESS_KEY`/`SECRET` pair.
- **Auth (Proton side)**: one-time browser sign-in; the session lives on a PVC
  because Proton rotates refresh tokens.
- **Deployment**: Kubernetes, single replica, one PVC for session and caches,
  installed with the Helm chart in [`helm/s3drive`](helm/s3drive).

## Supported S3 API

Path-style addressing only (`http://host:8080/bucket/key`), one S3 keypair, one
Proton account per deployment.

**Buckets**

| Operation                                                   | Notes                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| `ListBuckets`, `CreateBucket`, `HeadBucket`, `DeleteBucket` | Buckets are folders under the Drive root; delete requires an empty bucket |
| `GetBucketLocation`                                         | Returns the configured region                                             |
| `GetBucketVersioning`                                       | Always reports an unversioned bucket                                      |
| `GetBucketAcl`                                              | Owner with `FULL_CONTROL`; there is a single identity                     |
| `ListObjects` (v1), `ListObjectsV2`                         | Prefix, delimiter, marker/continuation token, `max-keys`                  |
| `ListMultipartUploads`                                      | Prefix and key/upload-id markers                                          |
| `DeleteObjects`                                             | Multi-object delete                                                       |

**Objects**

| Operation                                              | Notes                                                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PutObject`, `GetObject`, `HeadObject`, `DeleteObject` | GET/HEAD support `Range`                                                                                                                                            |
| `CopyObject`                                           | `x-amz-metadata-directive: COPY` (default) or `REPLACE`                                                                                                             |
| `GetObject` / `HeadObject` conditions                  | `If-Match`, `If-None-Match`, `If-Modified-Since`, `If-Unmodified-Since`                                                                                             |
| Checksums                                              | Request `x-amz-checksum-crc32/crc32c/sha1/sha256` and `Content-MD5` are validated; full-object GET/HEAD return stored checksums when `x-amz-checksum-mode: ENABLED` |

**Multipart uploads**

`CreateMultipartUpload`, `UploadPart`, `UploadPartCopy`, `ListParts`,
`CompleteMultipartUpload`, `AbortMultipartUpload`.

**Authentication**

AWS Signature V4 with the `Authorization` header or presigned query
parameters, including `aws-chunked` streaming payloads and their trailers.
Chunk signatures are not re-verified individually; the outer signature
authenticates the request.

**Not supported**

- Bucket versioning (`PUT ?versioning` returns `NotImplemented`; no object
  version IDs, delete markers or `ListObjectVersions`).
- ACL and policy changes (`PUT ?acl` returns `NotImplemented`), bucket policies,
  Object Lock, retention and legal hold.
- Lifecycle rules, notifications, replication, website hosting, CORS, logging,
  tagging and SSE-C/SSE-KMS encryption.
- `SelectObjectContent`, `POST Object` (browser form uploads) and virtual-hosted
  style addressing.
- Multiple S3 keypairs, multiple Proton accounts and multi-tenant deployments.
- Multipart checksum responses; checksums are stored for single-part uploads.
- Automatic cleanup of abandoned multipart uploads (use
  `AbortMultipartUpload`).

## Quickstart

Requirements: [mise](https://mise.jdx.dev) and a Proton account.

```bash
mise install        # install bun and the dev tools pinned in mise.toml
bun install         # install dependencies
bun run login       # browser sign-in, writes .s3drive/auth-session.json
bun run serve       # start the gateway on :8080
```

The login flow works with 2FA, passkeys and hardware keys because the browser
completes the authentication. The session file contains the access token, the
rotating refresh token and the derived user key password; keep it private.

## Configuration

All configuration is environment based:

| Variable                | Default                              | Purpose                                |
| ----------------------- | ------------------------------------ | -------------------------------------- |
| `PORT`                  | `8080`                               | HTTP listen port                       |
| `S3DRIVE_ROOT`          | `s3/`                                | Drive path used as the service root    |
| `S3DRIVE_ACCESS_KEY`    | –                                    | S3 access key                          |
| `S3DRIVE_SECRET_KEY`    | –                                    | S3 secret key                          |
| `S3DRIVE_SESSION_PATH`  | `.s3drive/auth-session.json`         | Proton session file (must be writable) |
| `S3DRIVE_CACHE_DIR`     | `.s3drive/cache`                     | Drive entity and crypto caches         |
| `S3DRIVE_LOG_LEVEL`     | `info`                               | `debug`, `info`, `warn` or `error`     |
| `S3DRIVE_APP_VERSION`   | `external-drive-s3drive@0.1.0-alpha` | Honest `x-pm-appversion` identifier    |
| `PROTON_DRIVE_BASE_URL` | `drive-api.proton.me`                | Proton API host                        |
| `PROTON_ACCOUNT_URL`    | `account.proton.me`                  | Proton web login host                  |

## Kubernetes

```bash
helm install s3drive helm/s3drive \
  --set s3drive.credentialsSecretName=s3drive-s3 \
  --set s3drive.root=s3/
```

The chart creates a Deployment (one replica, `Recreate`), a Service, a PVC and
optionally the S3 credentials Secret. The readiness probe reports `503` until a
Proton session exists. Create it once inside the pod:

```bash
kubectl exec -it deploy/s3drive -- bun src/login.ts
```

## Metrics

`GET /metrics` exposes Prometheus metrics: HTTP requests and latency, S3
operations by name, Proton Drive API calls and process/runtime metrics. The Helm
chart can create a ServiceMonitor with `metrics.serviceMonitor.enabled=true`;
see the [chart README](helm/s3drive/README.md) for the metric list.

## Development

The project follows TDD: new behavior gets a failing test first.

```bash
mise run fmt          # format
mise run lint         # biome
mise run typecheck    # tsc --noEmit (strict)
mise run test         # bun test
mise run check        # all of the above
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org) and are
checked in CI. Release notes and the changelog are generated with
[git-cliff](https://git-cliff.org) from those commits.

## Releases

Pushing a `v*` tag runs the release workflow: it creates a GitHub release with
generated notes, builds and pushes the multi-arch container image to GHCR, and
packages and pushes the Helm chart to `oci://ghcr.io/<owner>/charts`.

## Notice

This is an unofficial third-party project, not affiliated with or supported by
Proton. It must not use Proton branding. The Proton Drive SDK is currently aimed
at personal, non-commercial use and its interface may change.
