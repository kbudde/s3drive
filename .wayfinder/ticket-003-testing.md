---
id: wf-3
title: Testing strategy and Proton test account
type: grilling
status: open
blocked_by: []
assignee: null
---

## Question

What can be tested automatically, and against what?

- Is a real Proton account (and its 2FA state) available for integration tests, or must tests run against fakes only?
- Unit level: fake `ProtonDriveClient`/HTTP surface, S3 request parsing, SigV4 validation.
- Integration level: real Proton account with a scratch root, optional.
- End-to-end level: boto3, rclone, s3fs and Longhorn against the deployed service.
- CI constraints: no Proton credentials in CI unless provided as secrets.

Decide the test matrix and where the test account lives.

## Notes

- 2026-12-21: the user confirmed a Proton account is available for integration tests.
