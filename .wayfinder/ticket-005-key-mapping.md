---
id: wf-5
title: Object key to Drive path mapping rules
type: grilling
status: open
blocked_by: [wf-2]
assignee: null
---

## Question

How is an S3 object key mapped to Proton Drive nodes under the bucket folder?

- Nested keys `a/b/c.txt`: create intermediate folders; what if a file already occupies `a/b`?
- Trailing-slash keys (`dir/`): folder marker, zero-byte object, or ignored?
- Empty files and zero-byte objects.
- Proton name restrictions vs S3 keys (length limits, forbidden characters, Unicode normalization, case sensitivity).
- Listing behavior: `prefix` + `delimiter=/` produces `CommonPrefixes`; how do real folders appear when they contain no objects?
- Concurrent PUTs that create the same intermediate folder (race handling via `getAvailableName`?).
- Root auto-create and confinement (reject keys escaping the root, e.g. via `..`).
