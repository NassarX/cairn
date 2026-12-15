---
schema: 1
id: c1f0cede-0aaf-43e3-952a-f8200b9657e9
kind: decision
claim: Cairn is a fork of QM because QM already provides the runtime, and Cairn keeps its own code in new directories.
grade: inferred
status: active
sources:
  - uri: file:./docs/PLAN.md
    retrieved: "2026-12-14"
    digest: sha256:6af90b97c2541f7a6326abadb230c3c278b58110a215ad09ca119c316a84df0f
scope:
  areas:
    - fork
drafted-by: agent
---

The plan says QM provides chat and web access, per-scope permissions, sandboxes, connectors, skill packs, memory and cloud deploy, and that Cairn does not rebuild them. The core package does not import QM, so it also works without it.
