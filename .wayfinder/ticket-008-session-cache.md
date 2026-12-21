---
id: wf-8
title: Session persistence, refresh rotation and PVC cache
type: task
status: open
blocked_by: [wf-1, wf-4]
assignee: null
---

## Question

Persist session state and SDK caches on the PVC safely.

- Session file JSON (`uid`, `accessToken`, `refreshToken`, `userKeyPassword`, `cachePassword`) with 0600 permissions and atomic writes.
- Refresh-token rotation: single writer, write-before-use ordering, recovery if the process dies mid-refresh.
- `ProtonDriveCache` implementation for entities and crypto material: Bun SQLite on the PVC with tag indexes; `clear()` support.
- `LatestEventIdProvider` persistence so event subscriptions resume after a restart.
- Startup behavior when the session is missing or expired: fail fast vs bootstrap URL in logs.
