---
id: wf-1
title: Choose Proton auth and session provisioning
type: grilling
status: closed
blocked_by: []
assignee: null
---

## Question

How does the service obtain and keep a Proton Drive session in Kubernetes?

Facts: a session is `uid`, `accessToken`, `refreshToken`, `userKeyPassword`. Access tokens are short-lived; the SDK refreshes them on 401 and saves the rotating refresh token through `SessionCredentials.setSessionInfo`. `userKeyPassword` decrypts the account keys and changes only when the account password changes.

Options:

1. One-time web sign-in (`Auth.authViaWeb`, fork flow on `account.proton.me/desktop/login`) in a `s3drive auth login` mode, session persisted on the PVC. Works with 2FA/passkeys, stores no password, one human step.
2. Password login from a Secret (`Auth.authViaPassword`, SRP). Headless, but stores the real password; the SDK flow has no 2FA handling; fresh-IP anti-abuse challenges are possible.
3. Password login plus a TOTP extension: as 2, plus storing the TOTP seed and calling `/auth/v4/2fa`. More work, and it weakens 2FA.
4. Reuse the official Drive CLI session (`PROTON_DRIVE_CREDENTIALS_STORE=unsafe_file proton-drive auth login`) copied into a Secret.
5. Web sign-in at pod startup with the URL in logs (variant of 1 when no bootstrap Job is possible).

Decide: which flow is supported, where the session lives (Secret seed and/or PVC), and whether a login subcommand ships.

## Resolution

Option A: web sign-in (`Auth.authViaWeb`) through a `s3drive auth login` mode. The session file on the PVC is the source of truth because Proton rotates refresh tokens on every refresh. Login was verified against a real Proton account on 2026-12-21.
