# s3drive

An S3-compatible gateway backed by [Proton Drive](https://proton.me/drive).

The service speaks the S3 HTTP API, stores objects in Proton Drive and exposes a
configurable Drive root (default `s3/`). Every S3 bucket is a folder below that
root, so two deployments with different roots are isolated from each other.

> [!WARNING]
> Early development. Core S3 operations (bucket lifecycle, object CRUD, range
> reads, listing, copy and multipart upload) are implemented and tested against
> Proton Drive. Advanced S3 features are not supported; the remaining work is
> tracked in the [wayfinder map](.wayfinder/map-s3drive.md).

## Design

- **Runtime**: TypeScript on [Bun](https://bun.sh), packaged as a container.
- **Backend**: the official Proton Drive TypeScript SDK (`@protontech/drive-sdk`)
  with the incubating account module vendored from the SDK repository.
- **Auth (S3 side)**: AWS Signature V4 with one `ACCESS_KEY`/`SECRET` pair.
- **Auth (Proton side)**: one-time browser sign-in; the session lives on a PVC
  because Proton rotates refresh tokens.
- **Deployment**: Kubernetes, single replica, one PVC for session and caches,
  installed with the Helm chart in [`helm/s3drive`](helm/s3drive).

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
