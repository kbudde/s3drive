---
id: wf-6
title: HTTP metadata, ETag and range semantics
type: grilling
status: open
blocked_by: [wf-2]
assignee: null
---

## Question

How do S3 object headers map onto Proton Drive node/revision fields?

- `Content-Type`, `Content-Length` (claimed size), `Last-Modified`, `x-amz-meta-*` mapped to `UploadMetadata` (mediaType, additionalMetadata, modificationTime).
- ETag: MD5 stored at upload; SHA1 fallback from `claimedDigests`; what to return for multipart later.
- `Range` requests via `getSeekableStream`; `Accept-Ranges`, 206/416 handling.
- Conditional headers and checksum headers, if clients need them.
- HEAD on a prefix/folder and on a missing object.
- Big-file behavior: streaming GET, backpressure, abort handling.
