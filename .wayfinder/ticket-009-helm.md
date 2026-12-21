---
id: wf-9
title: Helm chart and Kubernetes deployment shape
type: task
status: open
blocked_by: [wf-1, wf-8]
assignee: null
---

## Question

What does the Helm chart render and how does an operator configure it?

- Deployment (1 replica, Recreate strategy to avoid two writers on the PVC), Service, PVC, Secret refs.
- Values: Drive root, ACCESS_KEY/SECRET, Proton session Secret/PVC path, cache dir, log level, resources.
- Probes: readiness reflects "Proton session usable"; liveness must not kill during long uploads.
- Ingress or LoadBalancer; TLS termination expectations.
- Bootstrap story for the first login (Job or documented CLI run).
- Image build/publish, tag scheme, securityContext (non-root), NetworkPolicy optional.
- Longhorn backup-target compatibility test as acceptance.
