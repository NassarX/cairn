# Use Cairn in your repo and with QM

Three pieces, in this order: the CI check, the closing-note skill, the MCP server. The first works without QM. Then [run it
inside QM](#5-run-cairn-inside-qm).

| Piece                              | Status in 0.1                                                              |
| ---------------------------------- | -------------------------------------------------------------------------- |
| CLI, `lint`, `check`, `ci`         | run locally in containers; tested                                          |
| CI check on GitHub                 | passing and failing paths tried, the approval path included (below)        |
| Skill in a QM deployment directory | an agent drafted with it in a local QM (step 5)                            |
| Skill as a QM skill pack           | imported into a local QM from a small repo; **no agent has used it in QM** |
| MCP server for a coding agent      | one headless Claude Code run over stdio (below)                            |
| MCP server attached to QM          | an agent in a local QM answered from an item (step 5)                      |

What has run on real GitHub, and nothing more:

- the CI check template, in a private repository: a code-only PR and a PR adding an `inferred` item passed; a PR without
  the closing-note block, one with a `confirmed` item and no review, one with a broken item, one with a secret-shaped
  claim and one that moved the store in `cairn.config.json` each failed;
- a `confirmed` item citing a comment review, the 31st on its PR: the check read the second page of reviews and refused
  it as not an approval;
- the lookup of a PR's commits, called directly from a GitHub Actions job and not through `cairn ci`, with
  `contents: read` and `pull-requests: read`: it listed 120 commits, one of them not linked to a GitHub account, and past
  250 it failed closed;
- a `confirmed` item with another account's approving review: it failed before the approval and without the review
  link, passed with both, and failed again once the claim was edited after the review.

A headless Claude Code run used `cairn mcp` on the three items in `knowledge/`: it connected, listed the tools, and
called `search_items` and `get_item`.

Not tested: on GitHub, commits made through GitHub's web flow and "Dismiss stale pull request approvals"; any QM
deployment other than the local one in step 5.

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
(`pull-requests: read`, `issues: read`, `contents: read`). For QM, [step 5](#5-run-cairn-inside-qm) adds `cairn` to the agent
computer and has each person save their own token.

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
stand-in for `gh`. An agent in QM has run `draft-context` with a real `gh` and token.

For QM, pick one of the two routes.

### Route A: in your QM deployment directory

A deployment directory takes skills from `sandbox/skills/<id>/SKILL.md`
([deploy-directory.md](deploy-directory.md)). From the deployment directory:

```bash
mkdir -p sandbox/skills
cp -r <cairn>/packages/cairn/skills/cairn-closing-note sandbox/skills/
npm exec qm -- check
```

`qm check` (run from source) passed on a freshly initialised layer with this skill in it. An agent has used the skill
from such a layer in a local QM (step 5).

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

### Over HTTP

`cairn mcp --http <port>` serves the same two tools at `/mcp`. Every request needs `Authorization: Bearer <token>`, where
the token is the value of `CAIRN_MCP_TOKEN`: 32 characters or more, no whitespace. It speaks plain HTTP and does not cap
open connections, so keep it on an internal network. QM's MCP connector takes an `http` or `https` URL, so this is the
form QM needs.

## 5. Run Cairn inside QM

**Tried once, on 2026-12-14.** A local QM built from this fork's source on an Apple Silicon Mac, with the CLI run in a
container, one administrator, one private repository and the Claude Haiku 5.5 model. An agent answered from a served
item with its grade and source, and drafted two items from a merged PR, which held a planted instruction it did not
follow. That is one run, not proof. Not tried: a deployment from the npm package, the build from the release tag, a
second person, a shared conversation, any other model.

Only the `docker` target is covered, with the `local` sandbox backend. It gives you two things: everyone's agent can
search the knowledge items, and an agent can run `cairn` in a checkout to draft new ones.

**Everyone who can use this QM can search the knowledge items.** The connector is registered for the whole
organization, with one token. Who may read your repository on GitHub does not matter here. Do not add this to a QM whose
users should not all see those items.

You need a deployment directory for the `docker` target ([deploy-directory.md](deploy-directory.md)), the fork as
`<cairn>`, and a knowledge store merged into your repository's default branch (step 1). Below, `<deploy>` is the
deployment directory. From a source fork, run the CLI as [source-forks.md](source-forks.md) shows, not as `npm exec qm`.

### 5.1 Copy the two template folders and the skill

**If you already have a `sandbox/Dockerfile`, do not run the `cp` line that copies it: it would overwrite yours.** Merge
by hand instead. From the Cairn file, put the first block (the `ARG` lines and `ADD` under `FROM scratch AS cairn-source`)
above your first `FROM`, and add its `COPY` and `RUN` lines at the end of your file. Your last stage must still build
from `qm-sandbox-local:latest`.

```bash
cd <deploy>
mkdir -p plugins sandbox/tools sandbox/skills
cp -r <cairn>/packages/cairn/templates/qm/plugins/cairn plugins/
cp <cairn>/packages/cairn/templates/qm/sandbox/Dockerfile sandbox/
cp -r <cairn>/packages/cairn/templates/qm/sandbox/tools/cairn sandbox/tools/
cp -r <cairn>/packages/cairn/skills/cairn-closing-note sandbox/skills/
```

### 5.2 Pick the Cairn version

Both Dockerfiles fetch Cairn from `CAIRN_REPO` at `CAIRN_REF`, which defaults to the tag `v0.1.0`. **That tag does not
exist yet**, so the default build fails. Until it does, set `ARG CAIRN_REF=` in both Dockerfiles to the full SHA of a
commit that holds these templates. The repository must be readable without credentials.

### 5.3 Configure the plugin

Merge this into `<deploy>/qm.config.jsonc`. Keep what is already there, such as other keys under `env`:

```jsonc
{
  "plugins": [
    {
      "name": "cairn",
      "coreAccess": false,
      "env": { "CAIRN_KNOWLEDGE_REPO": "https://github.com/<owner>/<repo>.git" },
      "secrets": [
        { "name": "CAIRN_MCP_TOKEN", "required": true },
        { "name": "CAIRN_GIT_TOKEN", "required": false },
      ],
    },
  ],
  "env": { "core": { "PRIVATE_NETWORK_ALLOWED_ORIGINS": "http://cairn:8080" } },
  "sandbox": { "backend": "local", "image": "cairn-sandbox:local" },
}
```

With these entries, `qm check` and `qm plan` from this fork's source passed on a fresh `qm init` directory.

- Keep the name `cairn`. It is the host name in the URLs below.
- `coreAccess: false` matters. Without it QM gives the plugin its signing secret, which Cairn does not need.
- Give the exact clone URL. The plugin refuses redirects, so a URL that redirects fails to clone.
- `PRIVATE_NETWORK_ALLOWED_ORIGINS` lets core reach that one private address. If you already list others, add it after a
  comma. The plugin must stay on the internal network: it speaks plain HTTP. See [mcp-connectors.md](mcp-connectors.md).
- The plugin fetches every 5 minutes. With an `http` or `https` URL, it gives up on a server that sends less than 1 byte
  a second for 5 minutes, so a slow clone that keeps moving is not cut off.
  [LIMITS.md](../packages/cairn/LIMITS.md) has the reasons.

Put the secrets in `<deploy>/.env`:

- `CAIRN_MCP_TOKEN`: make one with `openssl rand -hex 32`.
- `CAIRN_GIT_TOKEN`: only for a private repository. A fine-grained token for that one repository, with `contents: read`
  and nothing else. The plugin uses it to clone and fetch. It is not given to agent computers.

### 5.4 Build the agent computer image

The image starts from `qm-sandbox-local:latest`. Build that first from a QM source checkout, `<qm>` below. **It must be
the same QM version that runs core.** If you run QM from the npm package, check out the source for that package's
version. If you run QM from the fork, `<qm>` is `<cairn>`.

```bash
cd <qm>
docker build --platform linux/amd64 -f fly/Dockerfile -t qm-sandbox-base:dev .
docker build --platform linux/amd64 -f local/Dockerfile --build-arg BASE=qm-sandbox-base:dev -t qm-sandbox-local:latest .
docker build --platform linux/amd64 -t cairn-sandbox:local <deploy>/sandbox
```

The first two commands follow `scripts/local-sandbox-build.sh` but leave out its fingerprint label, so QM will not warn
you when this image is out of date. The last image is QM's plus Cairn. `sandbox.image` in 5.3 points at it. Rebuild
all three after you update QM. These commands were run for the 2026-12-14 trial.

### 5.5 Start QM

```bash
cd <deploy>
npm exec qm -- check
npm exec qm -- up
```

From a source fork, run these instead, from `<cairn>` ([source-forks.md](source-forks.md)):

```bash
node cli/bin/qm.ts check --config <deploy>/qm.config.jsonc
node cli/bin/qm.ts up --config <deploy>/qm.config.jsonc --build-from .
```

The plugin clones your repository when it starts, then fetches its default branch again and again. It serves what is on
that branch. If there is no knowledge store in the repository, it logs a warning and finds nothing.

### 5.6 Register the MCP server

An administrator registers it with `PUT /v1/admin/mcp-servers/cairn`
([mcp-connectors.md](mcp-connectors.md)). Agents cannot send it, and we found no Admin page for it.

One way, run in a headless browser: sign in to the QM web UI as an administrator, open the browser console on that page and run this.
It asks for the token in a box, so the token does not go into the console history.
From the source, a signed-in browser reaches the route at `/api/admin/mcp-servers/cairn` on QM's public address, and a
write from another origin is refused.

```js
const answer = await fetch("/api/admin/mcp-servers/cairn", {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    name: "Cairn",
    url: "http://cairn:8080/mcp",
    auth: "bearer",
    bearerToken: prompt("CAIRN_MCP_TOKEN"),
    readOnly: true,
  }),
});
console.log(answer.status, await answer.json());
```

QM calls `tools/list` before it saves, so the plugin must be up. The answer should list `search_items` and `get_item`.
[spike-qm-integration.md](spike-qm-integration.md) shows a signed driver that sent this route to a local, non-production
QM, for a stand-in server.

### 5.7 Each person saves their own GitHub token

The plugin lets people search. To draft a closing note, an agent also needs to read GitHub, as the person who asked.
There is no shared token for this, and none goes in `sandbox.secretEnv`.

1. On GitHub, make a fine-grained token limited to the one repository, with `contents: read`, `issues: read` and
   `pull-requests: read`.
2. In the QM web UI, open **Browse**, then **Keychain**, then **Add credential**. Service: `cairn-github`. Environment variable:
   `GH_TOKEN`. Say what it is for under Purpose.
3. Open the one-time page it offers and paste the token there. Never paste it in chat.

Add it on the Keychain page only, never through a secret link in a channel or group conversation: such a link can give
everyone there the use of your token. **Do not grant this credential to a conversation or approve requests for it.
Anyone there could then use your token.**

Then, in your own conversation with QM: "Use the cairn-closing-note skill on
`github://<owner>/<repo>/pull/N`." The agent clones the repository on its computer, drafts items and puts their full text
in its reply. It pushes nothing: a person adds the drafts in a pull request.
The clone uses `--depth 1`, so older `git://` revisions and history are not available to the agent.

Limits, read from the source and not tried:

- In a channel or other shared conversation, QM does not offer your own saved token by default.
- If the `auto_pilot` feature is on for you, QM refuses to put a raw GitHub token on the computer, so this does not work.
- Use the service name `cairn-github`, not `github` or `gh`. QM treats those two as GitHub logins and points the agent at
  its git proxy, which is not how this skill works.
- While a command holds the token, anything that command runs can read it. That is why it is read-only and limited to one
  repository. That limits what this token can do. It does not limit what the agent can do.

### 5.8 Injected text

Run the skill only on PRs whose text, comments and linked issues all come from people you trust, and keep few
credentials saved in QM. [SECURITY-CAIRN.md](../SECURITY-CAIRN.md#injected-text-in-qm) says what injected text can do.
