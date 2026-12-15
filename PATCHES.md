# Patches to QM

- `knip.json`: adds `"packages/cairn": {},` to `workspaces`. Without it QM's dead-code check reads Cairn as part of the root package, reports its dependencies as unlisted and fails the Lint job.
