# End-to-end fixture

`packages/cairn/test/e2e.test.ts` runs the whole closing-note loop against throwaway git repos. It drives the same
`main(argv)` entry the `cairn` binary uses, with real git for commits and ancestry. Nothing touches the network, `gh`
or a model. GitHub is replaced by fixtures shaped like its REST responses: a reviews list
(`id, state, commit_id, user: {login, type}, author_association`), the JSON `gh pr view` returns, the pull request's commit list (`sha`, `author.login`, `committer.login`), and the issue record
of the pull request, which `propose` and `check` read to compute its digest.

The people are invented. `alice` drafts and authors the PR. `bob` is a reviewer with association `MEMBER`. `carol` is a
second reviewer. `ci-bot` is a Bot. `mallory` is an outsider with association `CONTRIBUTOR`.

Run it with the rest of the suite:

```bash
docker compose run --rm dev sh -c "cd packages/cairn && node --test test/e2e.test.ts"
```

## Scenarios

| Scenario                                                                       | Expected                                                                                                                            |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| happy path: init, draft, approve, confirm                                      | CI is green at the draft, red once confirmed without `confirmed-by`, green once bob's approval is cited. `lint` and `check` exit 0. |
| drafter self-approval does not confirm                                         | exit 1, `reviewer is the drafter`                                                                                                   |
| outsider approval does not confirm                                             | exit 1, `reviewer is not an owner, member or collaborator`                                                                          |
| bot approval does not confirm                                                  | exit 1, `reviewer is not a user account`                                                                                            |
| a later change request from the same reviewer supersedes the approval          | exit 1, `approval was superseded`; a review by carol does not void bob's                                                            |
| a re-approval after the confirmed-by push keeps the citation valid             | exit 0; a later dismissal by the same reviewer gives exit 1, `approval was superseded`                                              |
| edit after approval voids it                                                   | exit 1, `item changed after the review`                                                                                             |
| approval of an unrelated commit does not confirm a pre-existing item           | exit 1, `item changed after the review`                                                                                             |
| changed-files with a quoted non-ASCII path cannot hide a forged confirmed item | exit 1, `review not found` for `knowledge/café.md`                                                                                  |
| symlinked item file in the store fails ci                                      | exit 1, `fail symlinks`                                                                                                             |
| closing-note block cannot be satisfied by the template comment                 | exit 1, `no knowledge change and no 'nothing changed' declaration`                                                                  |
| source-changed marks a stale item                                              | `check --write` marks the item stale; a second `check` still reports changed; an unreachable source leaves status alone             |

## Transcript: the happy path

Captured from a real run of the first scenario. Commit ids vary from run to run. The repo path is shown as `<repo>`
and the scratch files the workflow would write (PR body, changed files, reviews) as `<tmp>`. The `ci` lines use the
flags of `packages/cairn/templates/cairn-ci.yml`.

```text
$ cairn init --import <repo>
exit 0
created knowledge/index.md
created cairn.config.json
created knowledge/imported/docs-adr-0001-x-md.md

$ cairn draft-context --pr github://acme/demo/pull/7
exit 0
{
  "ticketLinks": [
    "github://acme/demo/issues/3"
  ],
  "diffStat": "src/orders.ts\ndocs/adr/0001-x.md",
  "droppedNames": 0,
  "filesTruncated": false,
  "threadUris": [
    "github://acme/demo/pull/7#discussion_r555"
  ]
}

$ cairn propose --store <repo>/knowledge --drafted-by github://acme/demo/pull/7 <tmp>/drafts.json
exit 0
knowledge/proposed/decision-orders-are-queued-before-billing.md

# C0 = dfcb4c3: alice commits the draft. CI runs with no reviews.

$ cairn ci --repo-dir <repo> --repo acme/demo --store knowledge --pr 7 --drafter alice --base f6c3a102bca715c15fa15fc053a32f47532b224c --pr-body-file <tmp>/pr-body.md --changed-files <tmp>/changed-files.txt --reviews-file <tmp>/reviews.json
exit 0
ok changed-files
ok config
ok nested-config
ok store
ok symlinks
ok new-items
ok closing-note
all checks passed

# C1 = c3c37d2: alice grades the item confirmed. CI is red: no confirmed-by yet.

$ cairn ci --repo-dir <repo> --repo acme/demo --store knowledge --pr 7 --drafter alice --base f6c3a102bca715c15fa15fc053a32f47532b224c --pr-body-file <tmp>/pr-body.md --changed-files <tmp>/changed-files.txt --reviews-file <tmp>/reviews.json
exit 1
ok changed-files
ok config
ok nested-config
ok store
ok symlinks
ok new-items
fail closing-note: 1 lint error(s) in changed knowledge items
fail confirmation proposed/decision-orders-are-queued-before-billing.md: confirmed-by is not a review URI
2 check(s) failed

# bob approves commit c3c37d2; the reviews file CI fetches:
[
  {
    "id": 4101,
    "state": "APPROVED",
    "commit_id": "c3c37d2271c2551c1a8d386b734801d117bc5947",
    "user": {
      "login": "bob",
      "type": "User"
    },
    "author_association": "MEMBER"
  }
]

# C2 = bcde2eb: alice adds confirmed-by pointing at bob's review.

$ cairn ci --repo-dir <repo> --repo acme/demo --store knowledge --pr 7 --drafter alice --base f6c3a102bca715c15fa15fc053a32f47532b224c --pr-body-file <tmp>/pr-body.md --changed-files <tmp>/changed-files.txt --reviews-file <tmp>/reviews.json
exit 0
ok changed-files
ok config
ok nested-config
ok store
ok symlinks
ok new-items
ok closing-note
ok confirmation proposed/decision-orders-are-queued-before-billing.md
all checks passed

$ cairn lint <repo>/knowledge
exit 0
0 error(s), 0 warning(s)

$ cairn check <repo>/knowledge --repo <repo>
exit 0
imported/docs-adr-0001-x-md.md: unchanged file:./docs/adr/0001-x.md: sha256:2f0e0e8072aa3d17b48cb58dc00f9f54b41c7e6bbed99a475059616805f30c4a
proposed/decision-orders-are-queued-before-billing.md: unchanged github://acme/demo/pull/7: sha256:5672577b37217478acb9b15d48a2a1e12c1eda8a149de7a2aaee3edd4aac742c
0 changed, 2 unchanged, 0 unreachable
```
