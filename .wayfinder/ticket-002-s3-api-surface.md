---
id: wf-2
title: Define v1 S3 API surface for target clients
type: research
status: closed
blocked_by: []
assignee: null
---

## Question

Which S3 operations must v1 implement so boto3, rclone, s3fs and Longhorn work as intended, and which are deferred?

Produce a matrix with evidence (source file:line or docs) per client, classifying each operation as required in v1, required only for multipart, or optional/later.

Starting list: `ListBuckets`, `CreateBucket`, `HeadBucket`, `DeleteBucket`; `PutObject`, `GetObject` (with `Range`), `HeadObject`, `DeleteObject`, `ListObjectsV2` (prefix, delimiter, pagination); `CopyObject`; `DeleteObjects` (batch); `GetBucketLocation`; multipart initiate/upload-part/complete/abort/list-parts.

Findings: `.wayfinder/research/s3-client-api-surface.md`.

## Resolution

Report: [s3-client-api-surface.md](../research/s3-client-api-surface.md).

Key findings: the common core is ListObjects v1 and v2, HeadObject, GetObject (+Range), PutObject, DeleteObject and the full multipart set. Multipart is required in v1: s3fs switches at 25 MiB, rclone at 200 MiB, Longhorn's uploader at 5 MiB. s3fs defaults to ListObjects v1, virtual-host addressing and zero-byte directory markers. rclone verifies the composite multipart ETag. Longhorn uses ListObjectsV2 and no batch delete.
