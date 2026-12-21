# s3drive Helm chart

Deploys the s3drive S3 gateway backed by Proton Drive.

## Credentials

There are two independent credential sets:

| Credential | Used for | Configured by |
| --- | --- | --- |
| `ACCESS_KEY` / `SECRET` | Authenticating S3 clients against the gateway (SigV4) | Helm values / a Secret |
| Proton Drive session | Accessing the Drive as your Proton account | One-time browser login into the PVC |

### S3 access key and secret

The gateway needs one S3 key pair. Pick one of these options.

**Option A - existing Secret (recommended).** Create the Secret yourself and
tell the chart its name:

```bash
kubectl create secret generic s3drive-s3-credentials \
  --from-literal=S3DRIVE_ACCESS_KEY=my-access-key \
  --from-literal=S3DRIVE_SECRET_KEY=my-secret-key
```

```yaml
s3drive:
  credentialsSecretName: s3drive-s3-credentials
```

The Secret must contain exactly the keys `S3DRIVE_ACCESS_KEY` and `S3DRIVE_SECRET_KEY`.

**Option B - inline values.** The chart creates the Secret for you:

```yaml
s3drive:
  accessKey: my-access-key
  secretKey: my-secret-key
```

Inline values end up in the Helm release Secret and its history, so they are
best used for local testing. With `credentialsSecretName` set, the inline
values are ignored.

If neither option is set, the env vars are omitted and the service exits at
startup with `S3DRIVE_ACCESS_KEY and S3DRIVE_SECRET_KEY are required`.

### Proton Drive session

The chart does not accept Proton credentials as values. The service stores its
session in `auth-session.json` on the PVC (`/data/auth-session.json`), because
Proton rotates the refresh token on every refresh and the file must stay
writable.

1. Install the chart with persistence enabled.
2. Sign in once inside the running pod:

```bash
kubectl exec -it deploy/s3drive -- bun src/login.ts
```

3. Open the printed `account.proton.me` URL in a browser (2FA, passkeys and
   hardware keys work; it can be opened on another device). The command waits
   until you approve it, then stores the session on the PVC.
4. The readiness probe (`/readyz`) turns healthy once the session exists.

The session contains an access token, a rotating refresh token and the derived
user key password. Protect the PVC accordingly (encryption, RBAC) and keep
`replicaCount: 1` with the `Recreate` strategy: two pods must not write the same
session.

A lost PVC means you have to run the login again. `persistence.enabled: false`
uses an `emptyDir`, so a pod restart would also lose the session.

## Metrics

The gateway exposes Prometheus metrics at `GET /metrics` on the HTTP port:

| Metric | Type | Labels | Meaning |
| --- | --- | --- | --- |
| `s3drive_http_requests_total` | counter | `method`, `status` | HTTP requests handled by the S3 endpoint |
| `s3drive_http_request_duration_seconds` | histogram | `method` | HTTP request duration |
| `s3drive_http_requests_in_flight` | gauge | - | Requests currently being handled |
| `s3drive_s3_requests_total` | counter | `operation`, `status` | S3 operations (e.g. `PutObject`, `ListObjectsV2`) |
| `s3drive_s3_request_duration_seconds` | histogram | `operation` | S3 operation duration |
| `s3drive_drive_api_requests_total` | counter | `method`, `status` | Requests to the Proton Drive API |
| `s3drive_drive_api_request_duration_seconds` | histogram | `method` | Proton Drive API request duration |

Process and runtime metrics (`process_cpu_seconds_total`, `process_resident_memory_bytes`, ...)
are included as well.

With the Prometheus Operator, enable the bundled ServiceMonitor:

```yaml
metrics:
  serviceMonitor:
    enabled: true
    labels:
      release: kube-prometheus-stack
```

Without the operator, annotate the pod instead:

```yaml
podAnnotations:
  prometheus.io/scrape: "true"
  prometheus.io/port: "8080"
  prometheus.io/path: /metrics
```

## Minimal install

```bash
helm install s3drive helm/s3drive \
  --set s3drive.credentialsSecretName=s3drive-s3-credentials \
  --set s3drive.root=s3/
```

Then run the Proton login step above.

## Useful values

| Value | Default | Description |
| --- | --- | --- |
| `s3drive.root` | `s3/` | Drive path used as the service root; buckets are folders below it |
| `s3drive.credentialsSecretName` | `""` | Existing Secret with the S3 key pair |
| `s3drive.accessKey` / `secretKey` | `""` | Inline S3 key pair (chart creates the Secret) |
| `s3drive.logLevel` | `info` | `debug`, `info`, `warn` or `error` |
| `persistence.enabled` | `true` | PVC for session and caches |
| `persistence.size` | `5Gi` | PVC size (multipart staging also lives here) |
| `persistence.storageClass` | `""` | Default storage class when empty |
| `service.type` | `ClusterIP` | Service type |
| `ingress.enabled` | `false` | Optional Ingress |
| `metrics.serviceMonitor.enabled` | `false` | Create a Prometheus Operator ServiceMonitor |
| `metrics.serviceMonitor.interval` | `30s` | Scrape interval |
| `metrics.serviceMonitor.labels` | `{}` | Extra ServiceMonitor labels |
