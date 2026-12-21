# S3 client API surface for s3drive v1

Research for [wf-2](../ticket-002-s3-api-surface.md): which S3 REST operations the target clients
actually issue. Method: shallow clones under `/tmp/opencode/research/`, source grep, and git history
for older Longhorn backupstore releases. No docs were needed where source was conclusive; AWS API
docs are cited only for standard REST shapes.

## Versions inspected

| Repo | Commit |
|---|---|
| rclone/rclone | `d4681ad` |
| s3fs-fuse/s3fs-fuse | `06a31e0` |
| longhorn/backupstore | `3d0a93f` |
| longhorn/longhorn-manager | `938bc8a` (pins backupstore `v0.0.0-20261126014319-1a59e1ebb9d9`, `go.mod:70`) |
| boto/boto3 | `235f997` |
| boto/botocore | `4def816` |
| boto/s3transfer | `207bf50` |

## TL;DR

- All three concrete clients need the same small core: `ListObjects` (v1 **and** v2), `HeadObject`,
  `GetObject` (s3fs and boto3 also send `Range`), `PutObject`, `DeleteObject`, and the full
  multipart set. rclone and s3fs additionally need `CopyObject` with
  `x-amz-metadata-directive` and `UploadPartCopy` for large server-side copies.
- Multipart is **not** deferrable in practice: s3fs switches to multipart at **25 MiB**
  (`src/s3fs.cpp:92`), rclone at **200 MiB** (`backend/s3/s3.go:1008`), Longhorn's uploader at
  **5 MiB** (`vendor/.../manager/upload.go:29-33`).
- None of the three concrete clients uses `DeleteObjects` (batch `POST ?delete`); boto3 scripts
  commonly do. None uses `GetBucketLocation` on a normal path.
- Longhorn's current backupstore uses `ListObjectsV2`; Longhorn releases before Nov 2025 used
  `ListObjects` (v1) via AWS SDK v1 (`git show cb342d9^:s3/s3_service.go:107-117`), so both list
  versions are required in any case.
- The sharpest traps: **rclone verifies the multipart ETag by default**, boto3 can send
  **aws-chunked trailer checksums**, both boto3 and s3fs use **`Expect: 100-continue`**, and
  s3fs/Longhorn depend on **directory-marker objects** (`key/`, zero bytes).

---

## 1. rclone (S3 backend)

rclone uses the AWS SDK for Go v2 (`backend/s3/s3.go`). Defaults with `provider = Other`:
path-style addressing, `ListObjectsV2`, multipart ETag verification on.

### Operations

| Operation (REST) | Evidence | Why | Path |
|---|---|---|---|
| `ListObjectsV2` (`GET /b?list-type=2`) | `s3.go:1790-1796` (default list version 2), `2546-2551` (prefix, delimiter, max-keys 1000), `2261-2277` (continuation token) | directory listing (`ls`, `sync`, `copy`) | **normal** |
| `ListObjects` v1 (`GET /b?marker=`) | `s3.go:2212-2213`, opt-in `--s3-list-version 1` (`s3.go:464-478`) | fallback for servers with broken V2 | edge (config) |
| `ListObjectVersions` (`GET /b?versions`) | `s3.go:2405` | only `--s3-versions` / `--s3-version-at` | edge |
| `ListBuckets` (`GET /`) | `s3.go:2753-2757` | root listing (`rclone lsd remote:`) | edge (root ops) |
| `HeadBucket` (`HEAD /b`) | `s3.go:2908-2923`, called from `Mkdir` `s3.go:3030` | bucket existence check on `mkdir`; disabled by `--s3-no-check-bucket` | normal for mkdir |
| `CreateBucket` / `DeleteBucket` | `s3.go:2997-3008`, `3056-3060` | `rclone mkdir` / `rclone rmdir` | edge |
| `GetBucketLocation` (`GET /b?location`) | `s3.go:2153-2158` via `manager.GetBucketRegion`; only invoked after a 301 (`s3.go:1327-1336`) | region auto-detection | edge (never with correct endpoint) |
| `HeadObject` (`HEAD /b/k`) | `s3.go:4265-4296`; `s3.go:2137-2138` when metadata not in listing | stat, size, mtime, metadata, existence | **normal** (disable with `--s3-no-head`) |
| `GetObject` (`GET /b/k`) | `s3.go:4586-4632` | download / read | **normal** |
| `GetObject` + `Range` | `s3.go:4614-4618` (`fs.RangeOption`/`SeekOption` → `req.Range`) | partial reads (`cat --offset`, mount, seek) | edge/M |
| `PutObject` (`PUT /b/k`) | `s3.go:5011-5031`, `5360-5364`; used when `size >= 0 && size < upload_cutoff` (`5339-5344`) | upload small objects, empty files | **normal** |
| `CreateMultipartUpload` (`POST ?uploads`) | `s3.go:4754-4756` | large uploads | multipart-only |
| `UploadPart` (`PUT ?partNumber&uploadId`) | `s3.go:4874`; requires ETag in response (`4885-4893`) | large uploads | multipart-only |
| `CompleteMultipartUpload` (`POST ?uploadId`) | `s3.go:4933-4947`; ETag is verified (`5406-5411`) | large uploads | multipart-only |
| `AbortMultipartUpload` (`DELETE ?uploadId`) | `s3.go:4910`, `3202`, `3947` | abort on error; `cleanup` command | multipart-only + edge |
| `UploadPartCopy` (`PUT ?partNumber&uploadId` + copy source) | `s3.go:3233-3243`, range via `calculateRange` `3146`, `3241` | server-side copy > copy cutoff | multipart-only |
| `CopyObject` (`PUT` + `x-amz-copy-source`) | `s3.go:3141` (copy), `3311-3339` (metadata update, `x-amz-metadata-directive: REPLACE` at `3339`), `4451-4454` | server-side copy, chmod/chmod-time updates | **normal** (copy/move) |
| `DeleteObject` (`DELETE /b/k`) | `s3.go:5430-5442` | delete / move source | **normal** |
| `ListMultipartUploads` (`GET /b?uploads`) | `s3.go:3878-3888`, reached from `CleanUp` `s3.go:3781` | `rclone cleanup` | edge |
| `PutBucketVersioning` / `GetBucketVersioning` | `s3.go:4007-4024` | only `--s3-versions` | edge |
| `RestoreObject` (`POST ?restore`) | `s3.go:3707-3766` | `rclone backend restore` (Glacier) | edge |
| `PutObjectRetention` / `PutObjectLegalHold` | `s3.go:5457-5500` | object lock options | edge |
| Presigned `GET`/`PUT` | `s3.go:3400` (`link`), `5054` (`--s3-use-presigned-request`) | share links; legacy single-part upload | edge |

### Thresholds and part sizes

- `--s3-upload-cutoff` default **200 MiB** (`s3.go:1008`); above it (or unknown size) rclone uses multipart.
- `--s3-chunk-size` default **5 MiB**, minimum 5 MiB (`s3.go:1007`, `265`); auto-increased to stay under 10 000 parts (`s3.go:277-278`).
- `--s3-max-upload-parts` default **10 000** (`s3.go:280`, `1006`).
- `--s3-copy-cutoff` default **4768 MiB** (`s3.go:1005`): copies larger than that go through `CreateMultipartUpload` + `UploadPartCopy` (`s3.go:3137`, `3213`).
- Checksums are **disabled by default**: `RequestChecksumCalculationWhenRequired` (`s3.go:1615-1616`), so rclone does not send aws-chunked bodies.
- `Content-MD5` is sent on `UploadPart` when the MD5 is known (`s3.go:4856`) and on `PutObject` when possible (`s3.go:5248`).

### Notes for the gateway

- rclone's default `use_multipart_etag = true` (`s3.go:1819`, `5406-5411`) means the ETag returned by
  `CompleteMultipartUpload` (or the following `HEAD`) **must** equal
  `MD5(concat(binary MD5 of each part)) + "-<partCount>"` (`s3.go:4977-4978`), or rclone fails with
  "multipart upload corrupted". Alternative: users pass `--s3-use-multipart-etag=false`.
- The bucket list version default is V2, so v1 is only needed for the s3fs/Longhorn legacy cases.

---

## 2. s3fs-fuse

s3fs is a libcurl-based client; it hand-builds requests and XML. It defaults to the **v1 flavour of
ListObjects**, virtual-host addressing, SigV4 with a real payload hash.

### Operations

| Operation (REST) | Evidence | Why | Path |
|---|---|---|---|
| `GET /b` or `GET /b?list-type=2` at mount | `src/curl.cpp:3241-3325` (`CheckBucket`), `src/s3fs.cpp:5059-5075`, `4845` | bucket existence/permission check | **normal** (mount) |
| `ListObjects` v1 (`GET /b?prefix&marker&max-keys&delimiter`) | default `src/curl.cpp:126` (`listobjectsv2 = false`); query build `src/s3fs.cpp:4014-4055`; `marker` `4050-4052` | readdir, stat of dirs, recursive rename | **normal** (default) |
| `ListObjectsV2` (`list-type=2`) | `src/s3fs.cpp:4047-4049`, `src/curl.cpp:3254-3258`; opt-in `-o listobjectsv2` (`src/s3fs.cpp:6013`) | same, when enabled | edge (config) |
| `ListObjects` no delimiter | `src/s3fs.cpp:1940` (rename dir) | enumerate all keys under a directory | normal for rename |
| `ListObjects` `max-keys=2` | `src/s3fs.cpp:4031` | cheap "has children" probe | normal |
| `HeadObject` (`HEAD /b/k`) | `src/curl.cpp:2886-2929` | stat, metadata (`x-amz-meta-*`), dir-marker check | **normal** |
| `GetObject` (`GET`) | `src/curl.cpp:3215-3239` | read file data | **normal** |
| `GetObject` + `Range` | `src/curl.cpp:3181-3186` (`Range: bytes=start-end`) | random access reads through the page cache | **normal** |
| `PutObject` (`PUT /b/k`) | `src/curl.cpp:3029-3165` (`PutRequest`) | write file data, small files | **normal** |
| `PUT` empty body (`Content-Length: 0`) | `src/curl.cpp:2932-3026` (`PutHeadRequest`), `3004-3013` | directory markers, metadata-only updates | **normal** |
| `CopyObject` (`PUT` + `x-amz-copy-source`) | `src/curl.cpp:2960-2961`; callers `src/s3fs.cpp:1676`, `2245`, `2499`, `2773`, `2885` | rename/chmod/chown/utimens without download | **normal** |
| `x-amz-metadata-directive: REPLACE` | `src/s3fs.cpp:1676`, `2245`, `2499`, `2773`, `2885`; `src/fdcache_entity.cpp:2565` | metadata updates on copy | **normal** |
| `CreateMultipartUpload` (`POST ?uploads`) | `src/curl.cpp:3386-3465` | files ≥ 25 MiB | multipart-only |
| `UploadPart` (`PUT ?partNumber&uploadId`) | `src/curl.cpp:3490-3547`, `3753-3812` | files ≥ 25 MiB | multipart-only |
| `CompleteMultipartUpload` (`POST ?uploadId`, XML body) | `src/curl.cpp:3548-3650` | finish multipart | multipart-only |
| `AbortMultipartUpload` (`DELETE ?uploadId`) | `src/curl.cpp:3699-3721` | abort on error/close | multipart-only |
| `ListMultipartUploads` (`GET /b?uploads`) | `src/curl.cpp:3652-3697`; `src/mpu_util.cpp:107` | `s3fs -u` utility to list/abort stale MPUs | edge |
| `UploadPartCopy` (`PUT ?partNumber&uploadId` + copy source, `x-amz-copy-source-range`) | `src/curl.cpp:3813-3930`, range at `3844`; loop `src/s3fs_threadreqs.cpp:1278-1355` (`1332-1334`) | rename/metadata update of large files, "mixmultipart" unchanged ranges | multipart-only |
| `DeleteObject` (`DELETE /b/k`) | `src/curl.cpp:2522-2554` | unlink, rmdir, rename cleanup | **normal** |
| Parallel `HEAD`s for stat | `src/s3fs_threadreqs.cpp:703-726` (`multi_head_request`) | stat cache fill for a directory listing | normal (optimization) |

Not used by s3fs: `ListBuckets`, `HeadBucket` (it uses a `GET` on the bucket instead),
`DeleteObjects`, `GetBucketLocation` (except region-redirect diagnostics, `src/s3fs.cpp:5146`),
versioning, object lock, `ListParts`.

### Thresholds and part sizes

- `multipart_threshold` default **25 MiB** (`src/s3fs.cpp:92`); files at/above it use multipart.
- `multipart_size` default **10 MiB** (`src/curl.cpp:58`); minimum 5 MiB (`src/common.h:35`).
- `multipart_copy_size` default **512 MiB** (`src/curl.cpp:122`, `src/s3fs_help.cpp:267-268`).
- `max-keys` per list request default **1000** (`src/s3fs.cpp:98`).
- `-o nomultipart` disables multipart; `-o nocopyapi` disables server-side copy
  (`src/s3fs_help.cpp:365-366`, `447-449`) - useful escape hatches when testing the gateway.

### Notes for the gateway

- s3fs defaults to **virtual-host style**; for a custom endpoint it needs `-o url=...` and usually
  `-o use_path_request_style` (`src/s3fs.cpp:6005`, `src/s3fs_help.cpp:479`).
- It expects a well-formed XML body even for an empty listing; an empty body is a hard error
  (`src/s3fs.cpp:4074-4077`).
- It parses `NextContinuationToken` first, then `NextMarker`, and falls back to the last key when
  neither is present (`src/s3fs.cpp:4096-4117`) - a v1 listing without `NextMarker` still works.
- It treats a 200 response with an `<Error>` body on PUT/COPY as failure
  (`src/curl.cpp:1091-1114`), and specifically handles `UploadPartCopy` returning 200 with an error
  body instead of an ETag (`src/s3fs_threadreqs.cpp:466-481`). The gateway should never do that, but
  it shows ETag parsing from the XML body is required for copy-part.
- It stores POSIX attributes in `x-amz-meta-mode/uid/gid/atime/mtime/ctime` (`src/metaheader.cpp:77-424`),
  so metadata must round-trip through PUT/HEAD/GET and through `CopyObject` with `REPLACE`.

---

## 3. Longhorn (S3 backup target)

The S3 client is `longhorn/backupstore` (`s3/s3.go`, `s3/s3_service.go`), using AWS SDK for Go v2.
The target URL is `s3://bucket@region/prefix`; when `AWS_ENDPOINTS` is set (normal for a gateway),
path-style addressing is used (`s3_service.go:151-159`, `166-167`).

### Operations

| Operation (REST) | Evidence | Why | Path |
|---|---|---|---|
| `ListObjectsV2` (prefix + delimiter, paginator) | `s3/s3_service.go:214-243` (`222-226` params, `232-241` pagination) | list backups/volumes/blocks | **normal** |
| `ListObjects` v1 (older releases) | `git show cb342d9^:s3/s3_service.go:107-117` (`ListObjectsPages`) | same, SDK v1 era | normal on old Longhorn |
| `HeadObject` | `s3/s3_service.go:246-261`; `s3/s3.go:145-165` (`FileExists`, `FileSize`, `FileTime`) | existence/size/timestamp | **normal** |
| `GetObject` | `s3/s3_service.go:369-393`; `s3/s3.go:172-179` (Read), `206-234` (Download) | read config and block data | **normal** |
| `PutObject` (single) | `s3/s3_service.go:321-367` (`PutObjectAsSinglePart`), used by `s3/s3.go:181-192` for metadata and blocks | write backup config/block | **normal** |
| `PutObject` via `manager.Uploader` (multipart when > 5 MiB) | `s3/s3_service.go:263-308` (`281-283` uploader), `s3/s3.go:194-204` (`Upload`) | single-file backups and config uploads | multipart-only |
| `CreateMultipartUpload` / `UploadPart` / `CompleteMultipartUpload` | SDK `manager.Uploader` (`vendor/.../manager/upload.go:181-190`, `454-470`) | objects > 5 MiB on the `Upload` path | multipart-only |
| `AbortMultipartUpload` | SDK uploader failure path (`vendor/.../manager/upload.go:217`, `823-828`) | abort failed upload | multipart-only |
| `DeleteObject` (per object; no batch) | `s3/s3_service.go:395-424` (`410-413`), exposed as `s3/s3.go:167-170` | delete backup / prune blocks; implemented as list-then-delete-one-by-one | **normal** |

Not used by Longhorn: `DeleteObjects` (batch), `CopyObject`, `HeadBucket`, `CreateBucket`,
`DeleteBucket`, `GetBucketLocation`, `Range` GETs, versioning, object lock, `ListMultipartUploads`.

### Thresholds and block size

- `manager.Uploader` default part size **5 MiB**, max **10 000** parts
  (`vendor/github.com/aws/aws-sdk-go-v2/feature/s3/manager/upload.go:25-33`, `293-297`).
- Backup block size is a Longhorn setting, default **2 MiB**, choices 2 or 16 MiB
  (`longhorn-manager/types/setting.go:45-48`, `1743-1753`), carried in backup metadata as
  `backup-block-size` (`vendor/github.com/longhorn/go-common-libs/backup/types.go:7`). Each block is
  one object written by `Write` → single `PutObject`, so block objects are ≤ ~16 MiB (normally
  2 MiB) and never multipart.
- Checksums are only calculated when required (`s3_service.go:139-140`), so no aws-chunked bodies.

### Notes for the gateway

- Longhorn treats the store as a plain object namespace with `/`-delimited prefixes; `ListObjects`
  must return both `Contents` and `CommonPrefixes` (`s3/s3.go:108-143`).
- `GetObject` for a missing key must produce `NoSuchKey` so `isObjectNotFound` works
  (`s3/s3_service.go:207-212`, `384-389`).
- Errors are surfaced through `parseAwsError` (`s3/s3_service.go:195-205`), so proper S3 error XML
  with `Code` matters for diagnosis.
- `virtual_hosted_style` can force virtual-host style (`s3_service.go:151-159`), but path style is
  the default for an endpoint.

---

## 4. boto3-based scripts (standard core API)

boto3 has no fixed call pattern: botocore's S3 model exposes **119 operations**
(`botocore/data/s3/2006-03-01/service-2.json`). What matters for a gateway is the subset that normal
scripts and the high-level transfer manager use.

### Typical operations

| Operation (REST) | Evidence | Why | Path |
|---|---|---|---|
| `ListObjectsV2` / `ListObjects` | `botocore/data/s3/.../service-2.json` | the standard listing call; paginator uses `ContinuationToken` | **normal** |
| `PutObject` | `s3transfer/upload.py:796` | upload | **normal** |
| `GetObject` | `s3transfer/download.py` | download | **normal** |
| `GetObject` + `Range` | `s3transfer/download.py:393-407`, `588`, `708-712`, `886-918` | `download_file` for objects ≥ 8 MiB; validates `Content-Range` |
| `HeadObject` | transfer manager determines size when not given (`download.py:380-391`) | stat | **normal** |
| `DeleteObject` | botocore model | delete | **normal** |
| `DeleteObjects` (`POST /b?delete`) | botocore model; used by `aws s3 rm --recursive` | bulk cleanup | edge/common |
| `CreateMultipartUpload`, `UploadPart`, `CompleteMultipartUpload`, `AbortMultipartUpload` | `s3transfer/upload.py:249`, `825`; botocore model | `upload_file` > 8 MiB | multipart-only |
| `CopyObject` | `s3transfer/copies.py:174`, `553-554` | `copy()`/`copy_object` | edge |
| `UploadPartCopy` (+ `CopySourceRange`) | `s3transfer/copies.py:272`, `602-603` | `copy()` > 8 MiB | multipart-only |
| `ListMultipartUploads`, `ListParts` | botocore model | cleanup / resume | edge |
| `CreateBucket`, `HeadBucket`, `ListBuckets`, `DeleteBucket` | botocore model | setup/teardown scripts | edge |
| `GetBucketLocation` | botocore model | `aws s3api get-bucket-location`, some SDK setup | edge |
| `PutBucketVersioning`, `ListObjectVersions` | botocore model | some scripts | edge |
| Presigned URLs (`generate_presigned_url`) | botocore model | share/download links; same GET/PUT semantics with query auth | edge |

### Transfer defaults

- `TransferConfig` defaults: `multipart_threshold = 8 MiB`, `multipart_chunksize = 8 MiB`
  (`s3transfer/s3transfer/manager.py:57-58`).
- `download_file` ranged download threshold is the same 8 MiB; it requests
  `Range: bytes=0-8388607` with `IfMatch: <etag>` and parses `Content-Range`
  (`s3transfer/download.py:588`, `590-591`, `708-712`, `886-918`).
- `upload_file` uses `put_object` below 8 MiB and `upload_part` (8 MiB parts) above
  (`s3transfer/upload.py:249`, `709-732`).

### boto3 semantics that hit the gateway

- **Default checksums**: botocore defaults `request_checksum_calculation` to `when_supported`
  (`botocore/configprovider.py:181-184`), so uploads get a CRC32 checksum
  (`botocore/httpchecksum.py:367-369`). For streaming bodies over HTTPS it uses a **trailer**,
  i.e. `Content-Encoding: aws-chunked` (`botocore/httpchecksum.py:385-394`, `470-478`,
  `botocore/handlers.py:1383-1389`).
- **`Expect: 100-continue`** is added for file-like bodies (`botocore/handlers.py:396-399`).
- **Path style with custom endpoint**: `endpoint_url` forces path-style unless configured otherwise
  (`botocore/utils.py:2698-2712`).

---

## Consolidated matrix

Legend: **R** = required on the normal path · **M** = multipart/large-object path only ·
**E** = edge path (optional command, config flag, cleanup, or feature) · **–** = not used.

| Operation (REST) | rclone | s3fs | Longhorn | boto3 typical |
|---|---|---|---|---|
| `ListBuckets` (`GET /`) | E | – | – | E |
| `HeadBucket` (`HEAD /b`) | R (mkdir) | – | – | E |
| `CreateBucket` (`PUT /b`) | E | – | – | E |
| `DeleteBucket` (`DELETE /b`) | E | – | – | E |
| `GetBucketLocation` (`GET /b?location`) | E | – | – | E |
| `ListObjects` v1 (`GET /b`) | E | **R** (default) | E (old releases) | E |
| `ListObjectsV2` (`GET /b?list-type=2`) | **R** (default) | E (`-o listobjectsv2`) | **R** | **R** |
| `ListObjectVersions` (`GET /b?versions`) | E | – | – | E |
| `ListMultipartUploads` (`GET /b?uploads`) | E (cleanup) | E (utility) | – | E |
| `Put/GetBucketVersioning` | E | – | – | E |
| `PutObject` (`PUT /b/k`) | **R** | **R** | **R** | **R** |
| `GetObject` (`GET /b/k`) | **R** | **R** | **R** | **R** |
| `GetObject` + `Range` | E (seeks) | **R** | – | M (`download_file`) |
| `HeadObject` (`HEAD /b/k`) | **R** | **R** | **R** | **R** |
| `DeleteObject` (`DELETE /b/k`) | **R** | **R** | **R** | **R** |
| `DeleteObjects` (`POST /b?delete`) | – | – | – | E (common) |
| `CopyObject` (`PUT` + copy-source) | **R** | **R** | – | E |
| `CreateMultipartUpload` (`POST ?uploads`) | M | M | M | M |
| `UploadPart` (`PUT ?partNumber&uploadId`) | M | M | M | M |
| `UploadPartCopy` (same + copy-source) | M | M | – | M |
| `CompleteMultipartUpload` (`POST ?uploadId`) | M | M | M | M |
| `AbortMultipartUpload` (`DELETE ?uploadId`) | M | M | M | M |
| `ListParts` (`GET ?uploadId`) | – | – | – | E |
| `RestoreObject` (`POST ?restore`) | E | – | – | E |
| `PutObjectRetention` / `PutObjectLegalHold` | E | – | – | E |

Every client that lists sends `prefix`, `delimiter` (only for one-level listings), `max-keys`
(1000) and paginates; rclone and boto3 can also send `encoding-type=url`.

---

## Must implement in v1

Core, exercised by at least one target client (normal path unless noted):

1. `PutObject` - `PUT /{bucket}/{key}`, including empty bodies (`Content-Length: 0`) and
   `x-amz-meta-*` metadata.
2. `GetObject` - `GET /{bucket}/{key}`, with `Range` (inclusive end, open-ended `bytes=N-`),
   `206` + `Content-Range`, and conditional `If-Match` (s3transfer sends it; s3fs always ranges).
3. `HeadObject` - `HEAD /{bucket}/{key}`; same headers as GET (`Content-Length`, `ETag`,
   `Last-Modified`, `Content-Type`, `x-amz-meta-*`) with no body; `404` when missing.
4. `DeleteObject` - `DELETE /{bucket}/{key}`; idempotent `204` even for a missing key.
5. `ListObjects` v1 - `prefix`, `delimiter`, `marker`, `max-keys`, `encoding-type`, `IsTruncated`,
   `NextMarker` (s3fs default; old Longhorn).
6. `ListObjectsV2` - `prefix`, `delimiter`, `continuation-token`, `start-after`, `max-keys`,
   `encoding-type`, `IsTruncated`, `NextContinuationToken`, `CommonPrefixes` (rclone default,
   Longhorn, boto3).
7. `HeadBucket` - `HEAD /{bucket}` (rclone mkdir).
8. `ListBuckets` - `GET /` (rclone root listing).
9. `CopyObject` - `PUT /{bucket}/{key}` with `x-amz-copy-source` (URL-encoded `/bucket/key`),
   `x-amz-metadata-directive: COPY|REPLACE`, source == destination metadata updates, and
   `x-amz-copy-source-if-*` accepted/ignored.
10. `DeleteObjects` - `POST /{bucket}?delete` with the XML body (boto3 scripts; cheap to add).

## Multipart-only

Required as soon as an object crosses the client threshold; the list version is also needed by
cleanup tooling.

1. `CreateMultipartUpload` - `POST /{bucket}/{key}?uploads` → `UploadId`.
2. `UploadPart` - `PUT ?partNumber=N&uploadId=ID`; response **must** carry the part `ETag`.
3. `UploadPartCopy` - same with `x-amz-copy-source` and optional `x-amz-copy-source-range:
   bytes=start-end`; response XML `<CopyPartResult><ETag>..</ETag><LastModified>..</LastModified>`.
4. `CompleteMultipartUpload` - `POST ?uploadId=ID` with `<CompleteMultipartUpload><Part>...`;
   response ETag should be the AWS composite `MD5(part-md5s)-N` (rclone verifies it).
5. `AbortMultipartUpload` - `DELETE ?uploadId=ID`.
6. `ListMultipartUploads` - `GET /{bucket}?uploads` (`key-marker`, `upload-id-marker`,
   `max-uploads`, `IsTruncated`, `NextKeyMarker`, `NextUploadIdMarker`) for `rclone cleanup` and
   `s3fs -u`.
7. `ListParts` - `GET ?uploadId=ID`; no target client needs it, add with the multipart work.

## Safe to reject with an S3 error

Return a proper S3 error document (`<Error><Code>…</Code><Message>…</Message></Error>`) with HTTP
`501` and code `NotImplemented` (or `MethodNotAllowed` for unsupported verbs). These are not used
by any target client on a normal path, and are explicitly out of scope in the map
(`map-s3drive.md:36-40`):

- Versioning: `ListObjectVersions`, `PutBucketVersioning`, `GetBucketVersioning` (rclone only with
  `--s3-versions`; it tolerates `GetBucketVersioning` failure, `s3.go:4059`).
- Object Lock: `PutObjectRetention`, `PutObjectLegalHold`, `GetObjectLockConfiguration`,
  `PutObjectLockConfiguration`.
- Glacier: `RestoreObject`.
- `SelectObjectContent`, `WriteGetObjectResponse`, `CreateSession`, `RenameObject`,
  `GetObjectTorrent`, `GetObjectAttributes`.
- Bucket configuration: ACL, policy, CORS, lifecycle, website, tagging, encryption, replication,
  notification, logging, request-payment, accelerate, analytics/metrics/inventory, ownership
  controls, public-access-block, object-lock configuration.
- Object sub-resources: ACL, tagging, retention, legal hold.
- `CreateBucket` / `DeleteBucket` may be rejected with `NotImplemented` if buckets are provisioned
  as Drive folders; note that `rclone mkdir`/`rmdir` then fail. `HeadBucket` must still work.
- `GetBucketLocation` may be rejected, but returning `<LocationConstraint>us-east-1</LocationConstraint>`
  (or `""` for us-east-1) is cheaper and avoids rclone's 301-retry path
  (`s3.go:1327-1336`; with an endpoint set, a differing region is a hard error `s3.go:2168-2169`).

Do **not** reject: `HeadBucket`, `HeadObject`, `CopyObject`, `UploadPartCopy`, `ListObjects` v1,
`ListObjectsV2`, `ListMultipartUploads` if cleanup commands matter.

---

## Semantics traps

### 1. Multipart ETag is verified by rclone

rclone computes the expected composite ETag from its own part MD5s
(`s3.go:4977-4978`) and compares it to the ETag returned by `CompleteMultipartUpload` (or the
follow-up HEAD, `s3.go:5387-5388`, `5406-5411`) by default (`s3.go:1819`). If the gateway returns a
random or plain whole-object ETag for multipart uploads, every large rclone upload fails with
"multipart upload corrupted". Either implement the AWS composite ETag or document
`--s3-use-multipart-etag=false`. Part ETags from `UploadPart` must also be present
(`s3.go:4885-4893`) and should be the MD5 hex of the part.

### 2. aws-chunked and streaming signatures

boto3 (botocore ≥ 1.36 defaults) sends `x-amz-content-sha256: STREAMING-UNSIGNED-PAYLOAD-TRAILER`
with `Content-Encoding: aws-chunked`, `x-amz-decoded-content-length`, and a CRC32 trailer for
streaming bodies over HTTPS (`botocore/httpchecksum.py:385-394`, `470-478`,
`botocore/handlers.py:1383-1389`). The older signed form
`STREAMING-AWS4-HMAC-SHA256-PAYLOAD` (chunk-signature per chunk) is also possible from other SDKs.
The gateway must either decode aws-chunked (strip chunk framing and trailers, use
`x-amz-decoded-content-length` as the object size) or reject it clearly with `NotImplemented` -
silently storing the chunk framing would corrupt objects. rclone avoids it
(`RequestChecksumCalculationWhenRequired`, `s3.go:1615-1616`), s3fs avoids it (real SHA256 payload
hash or `UNSIGNED-PAYLOAD`, `src/curl.cpp:2415-2462`), Longhorn avoids it
(`s3_service.go:139-140`).

### 3. `Expect: 100-continue`

botocore adds it for file-like bodies (`botocore/handlers.py:396-399`) and libcurl does it for
s3fs PUT/POST bodies (s3fs only clears it for the IAM token request, `src/curl.cpp:2574-2577`). The
HTTP layer must send `100 Continue` (or simply read the body) before the final response, and must
not deadlock waiting for a body the client is withholding.

### 4. Range GET semantics

- `Range: bytes=start-end` is inclusive; `bytes=start-` is open-ended; `bytes=-N` suffix is possible
  from boto3 users.
- Return `206 Partial Content` with `Content-Range: bytes start-end/total` (s3transfer parses the
  total from it: `s3transfer/download.py:708-712`, `886-918`).
- A range beyond EOF should return `416 Requested Range Not Satisfiable` with
  `Content-Range: bytes */total` (s3transfer handles `InvalidRange`, `download.py:852-855`).
- `If-Match` on ranged GET must at least be accepted; returning `412` on mismatch is correct
  (`s3transfer/download.py:590-591`).

### 5. URL encoding

- Object keys arrive percent-encoded in the path; `+` must **not** be decoded as space in the path
  (only in query strings). rclone has a dedicated `%2B` workaround (`s3.go:3078`).
- `encoding-type=url` on listings: when requested, `Key`, `Prefix`, `CommonPrefixes`, `NextMarker`
  and `ContinuationToken` must be URL-encoded in the XML; rclone enables it and URL-decodes results
  (`s3.go:2282-2288`, `2609-2620`), and retries with it if the XML is not well-formed
  (`s3.go:2576-2583`). s3fs does not send it and expects raw keys.
- `x-amz-copy-source` is a URL-encoded `/bucket/key`; s3fs encodes it itself
  (`src/s3fs.cpp:1674`), rclone's SDK does the same. Decode before lookup.
- `uploadId` may contain characters that need encoding; s3fs encodes it
  (`src/curl.cpp:3588`, `3715`, `3781`), so the gateway must accept percent-encoded upload IDs.

### 6. Path-style vs virtual-host addressing

| Client | Default with a custom endpoint | Evidence |
|---|---|---|
| rclone | path-style | `force_path_style` default true, `s3.go:396-399`, `1605` |
| s3fs | virtual-host unless `-o use_path_request_style` | `src/s3fs.cpp:6005`, `src/s3fs_help.cpp:479` |
| Longhorn | path-style when `AWS_ENDPOINTS` is set | `s3_service.go:151-159`, `166-167` |
| boto3 | path-style when `endpoint_url` is set | `botocore/utils.py:2698-2712` |

The gateway should parse both `Host: bucket.endpoint` and `/bucket/key`, or document that s3fs
users must pass `use_path_request_style`.

### 7. HEAD responses

`HEAD` must return the same headers as `GET` - including `Content-Length`, `ETag`,
`Last-Modified`, `Content-Type` and `x-amz-meta-*` - with no body. rclone reads the size from HEAD
(`s3.go:4265-4296`), s3fs builds its stat from HEAD (`src/curl.cpp:2886-2929`), Longhorn uses
`ContentLength`/`LastModified` (`s3/s3.go:149-165`). `HEAD` on a missing key/bucket must be `404`
with no body.

### 8. Directory markers and trailing slashes

s3fs creates and relies on zero-byte objects whose key ends in `/` for directories
(`src/curl.cpp:2932-3026` with `Content-Length: 0`), rclone treats zero-size `*/` entries from a
listing as directories (`s3.go:2654`), and Longhorn uses trailing-slash prefixes
(`s3/s3.go:108-143`). Listings must return these as `Contents` (and/or `CommonPrefixes` for
children), and `HEAD dir/` must find the marker. Decide how a bucket subfolder with no marker
object is represented - clients that stat before listing will see 404 and fall back to listing,
but s3fs also creates the marker itself.

### 9. ListObjects details

- v1: `NextMarker` is only guaranteed when `delimiter` is set; s3fs falls back to the last key
  otherwise (`src/s3fs.cpp:4104-4117`). Always set `IsTruncated` correctly.
- v2: `NextContinuationToken` must be present when `IsTruncated` is true; rclone errors otherwise
  (`s3.go:2274-2276`).
- `max-keys=2` probes are normal (`src/s3fs.cpp:4031`); do not ignore `max-keys`.
- Return `KeyCount` for v2 (some SDKs read it), and keep `Delimiter`/`Prefix`/`MaxKeys` in the
  response echo.
- Empty result must still be valid XML (`<ListBucketResult ...></ListBucketResult>`); s3fs fails
  on an empty body (`src/s3fs.cpp:4074-4077`).

### 10. Never return 200 with an error body

s3fs explicitly handles the AWS quirk that `CopyObject`/`UploadPartCopy` can return 200 with an
`<Error>` body (`src/curl.cpp:1091-1114`, `src/s3fs_threadreqs.cpp:466-481`). The gateway should
always use a real 4xx/5xx status; clients may still parse the body, so include a proper error XML.

### 11. ETags, quoting and metadata

- Return quoted ETags (`ETag: "abc"`); clients trim quotes (`s3.go:4180`, s3fs `peeloff`).
- Preserve `x-amz-meta-*` case-insensitively through PUT → HEAD/GET → CopyObject (`COPY` and
  `REPLACE`). s3fs stores POSIX attributes there (`src/metaheader.cpp:77-424`), rclone stores
  `mtime` (`s3.go:1001`).
- `Content-MD5` may arrive on `UploadPart` (rclone, `s3.go:4856`; s3fs with `-o enable_content_md5`,
  `src/curl.cpp:3772`) and on `PutObject` (s3fs, `src/curl.cpp:3084`). Accept it; validate only if
  cheap.

### 12. Miscellaneous

- `DeleteObject` must be idempotent (`204 No Content`) - AWS semantics - because clients delete
  directory markers and renamed sources without checking existence.
- Unknown `x-amz-*` headers (`x-amz-acl`, `x-amz-storage-class`, `x-amz-content-sha256`,
  `x-amz-checksum-*`, SSE headers) must be ignored, not rejected.
- `Transfer-Encoding: chunked` (HTTP-level) is distinct from `Content-Encoding: aws-chunked`
  (application-level); handle both or reject the latter explicitly.
- XML namespace: emit the standard `xmlns="http://s3.amazonaws.com/doc/2006-03-01/"`; s3fs has a
  `noxmlns` option precisely because some servers omit it (`src/s3fs_help.cpp:440`).
- Presigned URLs (query-string SigV4) are just `GET`/`PUT` with auth in the query; support them if
  `generate_presigned_url` or `rclone link` is in scope (map defers this:
  `map-s3drive.md:27`).
- `If-None-Match: *` on `PutObject` (create-only) is not used by the three clients, but some boto3
  scripts use it; treat as optional.

---

## Bottom line for v1 scope

Implement the bucket/object core plus the complete multipart set (including `UploadPartCopy` and
`ListMultipartUploads`), both list versions, `CopyObject` with metadata directives, and batch
`DeleteObjects`. Versioning, object lock, restore, bucket configuration, ACLs and `Select` can be
rejected with `NotImplemented` without affecting any target client. The two things most likely to
break clients silently are the multipart ETag contract (rclone) and aws-chunked request bodies
(boto3).
