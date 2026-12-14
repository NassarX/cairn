# Use Cairn in your repo and with QM

Three pieces, in this order: the CI check, the closing-note skill, the MCP server. The first works without QM.

| Piece                              | Status in 0.1                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| CLI, `lint`, `check`, `ci`         | run locally in containers; tested                                                    |
| CI check on GitHub                 | passing and failing paths tried; **approval path not tested on real GitHub** (below) |
| Skill in a QM deployment directory | `qm check` passes with it; **deploy not tested**                                     |
| Skill as a QM skill pack           | imported into a local QM from a small repo; **no agent has used it in QM**           |
| MCP server for a coding agent      | one headless Claude Code run over stdio (below)                                      |
| MCP server attached to QM          | **not possible in 0.1**                                                              |

What has run on real GitHub, and nothing more:

- the CI check template, in a private repository: a code-only PR and a PR adding an `inferred` item passed; a PR without
  the closing-note block, one with a `confirmed` item and no review, one with a broken item, one with a secret-shaped
  claim and one that moved the store in `cairn.config.json` each failed;
- a `confirmed` item citing a comment review, the 31st on its PR: the check read the second page of reviews and refused
  it as not an approval;
- the lookup of a PR's commits, called directly from a GitHub Actions job and not through `cairn ci`, with
  `contents: read` and `pull-requests: read`: it listed 120 commits, one of them not linked to a GitHub account, and past
  250 it failed closed.

A headless Claude Code run used `cairn mcp` on the three items in `knowledge/`: it connected, listed the tools, and
called `search_items` and `get_item`.

Not tested: a `confirmed` item passing with a real approving review; on GitHub, `cairn ci` reaching the commit lookup,
commits made through GitHub's web flow, and "Dismiss stale pull request approvals"; any QM deployment, including an
agent using the skill in a QM instance. QM cannot attach the MCP server in 0.1.

You need Docker, git and a repository on GitHub. In the commands, `<cairn>` is a clone of this fork and everything else
runs from the root of **your** repository.

```bash
git clone --branch main https://github.com/NassarX/cairn <cairn>
```

The repository must contain the Cairn changes.

## 1. Put Cairn in your repo

The CI workflow runs Cairn from your repository's own base branch, so the code has to live there at `packages/cairn`.

```bash
mkdir -p packages
git -C <cairn> archive HEAD packages/cairn | tar -x
cp <cairn>/LICENSE packages/cairn/LICENSE
echo 'packages/cairn/node_modules' >> .gitignore
in_node() { docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/app -w /app node:24.24.0 "$@"; }
in_node sh -c 'cd packages/cairn && npm ci --ignore-scripts --omit=dev'
in_node node packages/cairn/src/cli.ts init --import .
in_node node packages/cairn/src/cli.ts lint
```

`init` creates `knowledge/index.md` and `cairn.config.json`. `--import` adds a pointer item for each ADR, `AGENTS.md`,
`CLAUDE.md` and `README.md` it finds. Review them, then commit, and merge this into your default branch **before** step 2.

## 2. Add the CI check

In a second pull request:

```bash
mkdir -p .github/workflows
cp packages/cairn/templates/cairn-ci.yml .github/workflows/cairn.yml
cp packages/cairn/templates/PULL_REQUEST_TEMPLATE.md .github/PULL_REQUEST_TEMPLATE.md
```

Type this block into the description of that pull request by hand. GitHub fills a description from the template only
once the template is on your default branch:

```markdown
## Changed after the ticket?

nothing changed
```

Every later pull request needs the block too, with `nothing changed` or a change to an item under `knowledge/`. The
template puts the heading there; the author still writes the answer.

If you already have a PR template, add the "Changed after the ticket?" block to yours instead. If the workflow lands in
the same pull request as `packages/cairn`, it fails, because the base commit has no tool to run.

The check is advisory until you turn these on in GitHub:

- CODEOWNERS covers `.github/workflows/`, `cairn.config.json`, `packages/cairn/` and `knowledge/`;
- code-owner review is required;
- the `cairn` check is a required status check;
- "Require approval of the most recent reviewable push" is on.

How a claim becomes `confirmed`, and the limits of that, are in [README-CAIRN.md](../README-CAIRN.md).

## 3. Give an agent the closing-note skill

The skill is one folder: `packages/cairn/skills/cairn-closing-note`. It carries instructions only. The agent that
follows it also needs a checkout of your repo, a `cairn` command, and `gh` with a read-only, fine-grained token
(`pull-requests: read`, `issues: read`, `contents: read`). 0.1 does not package any of that for QM.

For a coding agent outside QM, copy the folder into its skills directory. Then put a `cairn` command on the agent's
`PATH`. The containers above will not do: their image has no `gh`. This needs Node 24.22.1 or later and `gh` on the
machine where the agent runs, and `gh` must be signed in with the read-only token (for example through `GH_TOKEN`).
From your repository's root:

```bash
(cd packages/cairn && npm ci --ignore-scripts --omit=dev)
mkdir -p ~/.local/bin
printf '#!/bin/sh\nexec node "%s/packages/cairn/src/cli.ts" "$@"\n' "$(pwd)" > ~/.local/bin/cairn
chmod +x ~/.local/bin/cairn
cairn --version
```

`~/.local/bin` must be on the `PATH`.
The script runs the code in that checkout, on whatever branch it is on. The script was tried in a container with a
stand-in for `gh`; `draft-context` with a real `gh` and token is not tested.

For QM, pick one of the two routes.

### Route A: in your QM deployment directory

A deployment directory takes skills from `sandbox/skills/<id>/SKILL.md`
([deploy-directory.md](deploy-directory.md)). From the deployment directory:

```bash
mkdir -p sandbox/skills
cp -r <cairn>/packages/cairn/skills/cairn-closing-note sandbox/skills/
npm exec qm -- check
```

`qm check` (run from source) passed on a freshly initialised layer with this skill in it. Deploying that layer and using the skill in a
conversation: not tested.

### Route B: as a skill pack

Do not point QM at this fork. QM reads the whole repository and stops at 32 MiB
(`PACK_LIMITS` in `src/skills/pack-fetcher.ts`); the fork is larger. Make a small git repo that holds
`skills/cairn-closing-note/SKILL.md`, push it, and note the commit SHA.

An `org_admin` then registers it in the Admin UI (Skill packs), or through the admin API
([skill-registry.md](skill-registry.md)):

```
POST /v1/admin/skill-packs              {"url":"https://github.com/<you>/<repo>","ref":"<commit SHA>","trustTier":"internal"}
GET  /v1/admin/skill-packs/<id>/catalog
POST /v1/admin/skill-packs/<id>/import  {"selected":"all"}
```

In production the URL must be https and resolve to a public address. For a private repo add `authCredentialSlug`, as
[skill-registry.md](skill-registry.md) describes. Admin API calls need signed headers;
[spike-qm-integration.md](spike-qm-integration.md) shows a driver. The spike ran these three calls with a throwaway
skill. The three calls ran with this skill in a local, non-production QM, from a local git repo, and QM
listed it as published. An https URL has not been tried.

## 4. Serve the items to an agent over MCP

`cairn mcp` is a read-only server on stdio with two tools, `search_items` and `get_item`. In your repo, with the
dependencies from step 1 installed, add this to `.mcp.json`:

```json
{
  "mcpServers": {
    "cairn": {
      "command": "docker",
      "args": [
        "run",
        "--rm",
        "-i",
        "-v",
        ".:/app",
        "-w",
        "/app",
        "node:24.24.0",
        "node",
        "packages/cairn/src/cli.ts",
        "mcp"
      ]
    }
  }
}
```

The `.:/app` mount needs a client that starts the server in the project root, and a Docker recent enough to accept a
relative path. With Node 24.22.1 or later on the host, `"command": "node"` with
`"args": ["packages/cairn/src/cli.ts", "mcp"]` does the same. The server reads the store again, through the same guards,
on every tool call, so edits to items show up without a restart.

### QM cannot attach it yet

QM's MCP connector takes an `http` or `https` URL only (`src/api/routes/admin/mcp-servers.ts`). The Cairn server speaks
stdio only, and 0.1 ships no bridge. If you put your own stdio-to-HTTP bridge in front of it, the rules in
[mcp-connectors.md](mcp-connectors.md) apply: a private-network origin must be listed in
`PRIVATE_NETWORK_ALLOWED_ORIGINS`, and loopback is never allowed. A bridge has not been tested.
