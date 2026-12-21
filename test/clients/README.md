# Real-client tests

These scripts drive real S3 clients against the fake-backed endpoint
(`src/dev/fake-server.ts`), so the S3 protocol implementation can be exercised
without Proton Drive credentials.

Start the endpoint first (state is in memory; restart it for a clean run):

```bash
bun src/dev/fake-server.ts
# [s3drive] WARN fake s3drive listening on http://127.0.0.1:19000
```

## boto3

```bash
UV_CACHE_DIR=/tmp/opencode/uv-cache uv run --with boto3 python test/clients/boto3_s3_test.py
```

Covers: bucket lifecycle, PUT/GET/HEAD, range GET, content type and user
metadata, ListObjects v1/v2 with prefix and delimiter, CopyObject, a 12 MiB
multipart upload with the composite ETag, and deletes.

## rclone

```bash
export RCLONE_CONFIG_FAKE_TYPE=s3
export RCLONE_CONFIG_FAKE_PROVIDER=Other
export RCLONE_CONFIG_FAKE_ACCESS_KEY_ID=test
export RCLONE_CONFIG_FAKE_SECRET_ACCESS_KEY=test
export RCLONE_CONFIG_FAKE_ENDPOINT=http://127.0.0.1:19000
export RCLONE_CONFIG_FAKE_REGION=us-east-1
export RCLONE_CONFIG_FAKE_FORCE_PATH_STYLE=true

rclone mkdir fake:bucket
rclone copy big.bin fake:bucket/multi/ --s3-upload-cutoff 5M --s3-chunk-size 5M
rclone cat fake:bucket/multi/big.bin | sha256sum
sha256sum big.bin
```

The two checksums must match. Forcing the cutoff makes rclone use multipart,
which exercises `CreateMultipartUpload`, `UploadPart` (concurrently) and
`CompleteMultipartUpload`.

## Proton (live)

With a real session (`bun run login`) and the server running locally:

```bash
S3DRIVE_ACCESS_KEY=test S3DRIVE_SECRET_KEY=test PORT=18080 bun src/server.ts
UV_CACHE_DIR=/tmp/opencode/uv-cache uv run --with boto3 python test/clients/proton_bucket_test.py
```

Covers bucket create/head/list/delete against the real Drive. Object upload
additionally needs the Proton block storage host to be reachable.

`proton_object_test.py` goes further: it exercises the whole gateway against
the real Drive (put/get/head, range, list, copy, an 11 MiB multipart upload and
deletes) and requires the Proton block storage host to be reachable.
