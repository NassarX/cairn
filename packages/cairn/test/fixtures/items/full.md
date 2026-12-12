---
schema: 1
id: 7c9e6679-7425-40de-944b-e07fc1f90ae7
kind: decision
claim: Reports are generated from the replica, not the primary database.
grade: confirmed
status: superseded
sources:
  - uri: https://example.com/runbooks/reporting
    retrieved: "2026-11-02"
    digest: sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
  - uri: https://example.com/notes/replica-lag
    retrieved: "2026-11-03"
scope:
  paths:
    - services/reports/**
  areas:
    - reporting
owner: team-data
checks:
  max-age-days: 90
ext:
  tracker:
    key: R-42
---

# Reports read from the replica

The primary stays free for writes. Replica lag is usually under a second.
