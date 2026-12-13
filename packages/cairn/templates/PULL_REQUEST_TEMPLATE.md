Under the heading below, write `nothing changed` if this PR left the team's knowledge as it was. Otherwise add or update items under `knowledge/` in this PR (run the closing-note skill to draft them).

## Changed after the ticket?

## Confirming items

CI accepts `confirmed` only with an approving review from someone who is not the PR author and did not author or commit any commit in this PR. It fails if any commit in this PR is not linked to a GitHub account, or if it cannot read the PR's commit list in full (GitHub lists at most 250 commits).

CI cannot see who pushed a commit. GitHub links a commit to an account by the email written in it, and whoever makes the commit chooses that email, so a reviewer who commits under someone else's email is not caught.
