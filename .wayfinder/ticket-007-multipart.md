---
id: wf-7
title: Multipart upload design
type: research
status: open
blocked_by: []
assignee: null
---

## Question

If multipart is required, how should it be implemented on top of a single-stream Proton upload?

- Part storage: PVC staging area vs memory; cleanup of abandoned uploads.
- `CreateMultipartUpload` metadata, `UploadPart` (ETag per part), `ListParts`, `CompleteMultipartUpload` (assemble), `AbortMultipartUpload`.
- Final Proton upload as one stream; expected size; SHA1; multipart ETag format `md5-of-md5s-N`.
- Concurrency limits under Proton rate limits.
- Client minimum part sizes (boto3 5 MiB, rclone 5 MiB, s3fs, Longhorn).
- Decision: implement in v1 or defer until a client forces it.

Status: v1 required per the S3 client research (s3fs 25 MiB, rclone 200 MiB, Longhorn uploader 5 MiB). A first implementation exists: parts are staged on the PVC, complete concatenates them, computes the AWS-style composite ETag and uploads a single Proton stream.
