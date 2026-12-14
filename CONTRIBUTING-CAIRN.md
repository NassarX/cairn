# Contributing to Cairn

Cairn is released under the MIT license (see `LICENSE`). By contributing you agree your work is licensed the same way.

## Sign off your commits (DCO)

Every commit must carry a `Signed-off-by` line, certifying the [Developer Certificate of Origin](https://developercertificate.org/):

```bash
git commit -s -m "feat: your change"
```

Commits without a sign-off will not be merged. The `cairn-dco` workflow fails a pull request when any commit in it has
no `Signed-off-by` line with the author's email. Commits already on QM's `main` are skipped.

Rebase your branch to bring it up to date; do not merge into it. A merge commit without a sign-off fails the DCO check.

The exception is a maintainer bringing in upstream QM. Do it by merging, on a branch of its own, and sign the merge:

```bash
git fetch https://github.com/yc-software/qm.git main
git merge --signoff FETCH_HEAD
```

Merge that pull request with a merge commit, not squash or rebase, so that upstream's commits stay in the history.

Do not add `Co-Authored-By` trailers for AI tools. QM's CI rejects them, and it runs on this fork too.

## Working on the code

Use the containers described in [README-CAIRN.md](README-CAIRN.md). Everyone taking part follows the
[code of conduct](CODE_OF_CONDUCT-CAIRN.md). QM's own `CONTRIBUTING.md` is left untouched.

Before you open a pull request, run what the `cairn` workflow runs:

```bash
docker compose run --rm dev sh -c "cd packages/cairn && npm ci && npm test && npm run typecheck && npm run format"
docker compose run --rm dev node packages/cairn/src/cli.ts lint knowledge
docker compose run --rm dev node packages/cairn/src/cli.ts check knowledge --fail-on-stale
```

The `cairn` and `cairn-dco` checks must be green.

- Put new code in new directories. Do not edit QM's files; a patch that cannot be avoided goes in [PATCHES.md](PATCHES.md).
- Write the failing test first. No test may be skipped.
- A change to the item schema, the grades, the confirmation rules or the MCP tools needs a proposal
  ([GOVERNANCE.md](GOVERNANCE.md)).
- Report security problems privately ([SECURITY-CAIRN.md](SECURITY-CAIRN.md)).

## Knowledge items

This repo keeps its own items in `knowledge/`. If your change makes one of them wrong, fix it in the same pull request.
If you edit a file an item cites, run `cairn check`, read the item again and update its digest.
