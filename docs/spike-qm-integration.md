# QM integration spike

This note records a spike from before the HTTP server existed. A live agent call was tried later: see [step 5 of the deploy guide](deploy-with-qm.md#5-run-cairn-inside-qm).

Run on a scratch clone (`<scratch-clone>`, HEAD `021aed7b7`), entirely in containers.
Nothing was installed on the host. No model API key was used; all secrets were fake local values.
No product code was written.

## Verdicts

| Point                                                                         | Verdict                                                                                                                          |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| (a) git repo with one `SKILL.md` registers and imports as a pinned skill pack | works                                                                                                                            |
| (b) MCP server registered through the MCP connector path, tool list returned  | works with caveat: a private-network origin must be allowlisted; a call from a live agent turn is unverified (needs a model key) |
| (c) `qm check --config <layer>` passes on a `qm init` layer                   | works (aws and fly; render needs `--repo` and `--branch`)                                                                        |

Also verified: `skills-seed/` loads at boot, and QM tests run against Postgres through `DATABASE_URL`.

## Container recipe

Node image `node:24.24.0` (digest `node@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624`); `node -v` in it reports `v24.24.0` (QM needs >=24.22.1; `.node-version` says 24.23.0). Postgres is
`pgvector/pgvector:0.8.1-pg16`, the same image CI uses.

```bash
# <scratch-clone> is a `git clone` of the fork, e.g. git clone <fork> cairn-spike; all commands run from its root
cd <scratch-clone>
docker network create cairn-spike-net
docker volume create cairn-spike-nm        # node_modules lives in a volume, not on the host

# Postgres (CI settings: many connections, fsync off)
docker run -d --name cairn-spike-pg --network cairn-spike-net \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=qm \
  pgvector/pgvector:0.8.1-pg16 -c max_connections=1000 -c fsync=off

# Install and build the connector SDK (one-off)
docker run --rm --network cairn-spike-net -v "$PWD":/app -v cairn-spike-nm:/app/node_modules -w /app node:24.24.0 \
  sh -c 'npm ci --no-audit --no-fund && npm run build:connector-sdk'

# Run QM (env file below; no model key needed to boot)
docker run -d --name cairn-spike-qm --network cairn-spike-net -p 18080:8080 --env-file .spike/env \
  -v "$PWD":/app -v cairn-spike-nm:/app/node_modules -w /app node:24.24.0 node src/index.ts

# Run tests (pg-backed). `npm test` globs every test/*.test.ts; for a subset call the runner directly:
docker run --rm --network cairn-spike-net \
  -e DATABASE_URL=postgres://postgres:postgres@cairn-spike-pg:5432/qm \
  -v "$PWD":/app -v cairn-spike-nm:/app/node_modules -w /app node:24.24.0 \
  node scripts/run-pg-tests.mjs test/skill-packs-routes.test.ts test/mcp-admin.test.ts \
  test/mcp-connectors.test.ts test/skill-pack-store.test.ts

# Cleanup
docker rm -f cairn-spike-qm cairn-spike-mcp cairn-spike-pg
docker volume rm cairn-spike-nm && docker network rm cairn-spike-net
```

`.spike/env` (fake values, stays in the scratch clone):

```
DATABASE_URL=postgres://postgres:postgres@cairn-spike-pg:5432/qm
ORG_ID=acme
PORT=8080
CORE_SIGNING_SECRET=spike-fake-core-signing-secret-0123456789abcdef
CAPABILITY_SECRET=spike-fake-capability-secret-0123456789abcdef
PORTAL_IDENTITY_SECRET=spike-fake-portal-identity-0123456789abcdef
CONNECTOR_SECRET_KEY=spike-fake-connector-key-0123456789abcdef
SKILL_SIGNING_SECRET=spike-fake-skill-signing-0123456789abcdef
ADMIN_GRANTS=admin@example.com:org_admin
PRIVATE_NETWORK_ALLOWED_ORIGINS=http://cairn-spike-mcp:9000
```

Notes for reuse:

- Without `NODE_ENV=production` no secrets are required, but the fake ones above make the signed admin API work.
- Boot output: `[qm] listening on :8080 (org=acme, workers=16, backgroundWork=true)`. It also warns that the docker
  deploy provider has no daemon; harmless here.
- `npm ci` printed an `install-scripts` warning for `tree-sitter-bash` (its build script is not approved); install still succeeded and everything below ran.
- The pg test runner makes a throwaway database per run, so one Postgres serves tests and the running instance.
- Test result (exit code 0): `# 4/4 files passed with 18 jobs in 5.6s` for skill-packs-routes (18 tests), mcp-admin (4), mcp-connectors (35) and skill-pack-store (3): 60 tests, 0 failed.
  The full suite was not run.
- Admin API calls need signed source-auth headers (a bare `x-admin-actor` header gets `401`; that shortcut only works on the
  test server). The spike driver `.spike/drive.mjs` imports `stagingApiHeaders` from `src/deployment/postdeploy-smoke.ts`,
  signs with `CORE_SIGNING_SECRET` and `PORTAL_IDENTITY_SECRET`, and sends `x-admin-actor: admin@example.com@acme`.
  The driver can be reused for smoke checks. Create both files in `.spike/` of the scratch clone:

`.spike/drive.mjs`:

```js
// usage: node .spike/drive.mjs METHOD PATH [jsonBody]
import { stagingApiHeaders } from "../src/deployment/postdeploy-smoke.ts";
const [method, path, raw = ""] = process.argv.slice(2);
const base = process.env.QM_URL ?? "http://cairn-spike-qm:8080";
const principal = "admin@example.com";
const headers = await stagingApiHeaders(
  principal,
  process.env.CORE_SIGNING_SECRET,
  process.env.PORTAL_IDENTITY_SECRET,
  method,
  path,
  raw,
  { "x-admin-actor": `${principal}@${process.env.ORG_ID}` },
);
const r = await fetch(base + path, {
  method,
  headers: { ...headers, ...(raw ? { "content-type": "application/json" } : {}) },
  ...(raw ? { body: raw } : {}),
});
console.log(r.status, await r.text());
```

`.spike/drive.sh` (`chmod +x`; run from the clone root):

```sh
#!/bin/sh
exec docker run --rm --network cairn-spike-net --env-file .spike/env -v "$PWD":/app -v cairn-spike-nm:/app/node_modules -w /app node:24.24.0 node .spike/drive.mjs "$@"
```

## (a) Skill pack: works

Fixture repo: a plain local git repo, created with git only (no installs), reachable in the container at `/app/.spike/skillrepo`:

```bash
mkdir -p .spike/skillrepo/skills/cairn-spike-skill && cd .spike/skillrepo
cat > skills/cairn-spike-skill/SKILL.md <<'EOF2'
---
name: cairn-spike-skill
description: Spike skill used to prove a git repo with one SKILL.md imports as a pinned pack.
scope: company
---
# Cairn spike skill

Say hello from the spike.
EOF2
git init -q && git add -A && git -c user.name=spike -c user.email=spike@example.com commit -qm "spike skill"
SHA=$(git rev-parse HEAD); cd ../..    # in the original run: 3fe4e23043e0a4fd3a0fa5b8b3dbd71f0e8d5de2
```

Requests (via `.spike/drive.sh`):

```
POST /v1/admin/skill-packs  (body in double quotes so $SHA expands) {"url":"/app/.spike/skillrepo","ref":"$SHA","trustTier":"internal"}
  -> 200 {"pack":{"id":"f4d13d8c-...","ref":"3fe4e230...","kind":"git","syncMode":"pinned","available":1,"targetScopeId":"org:acme",...}}
GET  /v1/admin/skill-packs/<id>/catalog
  -> 200 candidates:[cairn-spike-skill eligible:true], counts total 1, eligible 1
POST /v1/admin/skill-packs/<id>/import  {"selected":"all"}
  -> 200 {"imported":["cairn-spike-skill"],"updated":[],"skipped":[],"archived":[]}
POST ...import again -> 200 {"imported":[],"skipped":["cairn-spike-skill"]}     (idempotent)
GET  /v1/skills?principalId=admin@example.com
  -> cairn-spike-skill status=published, pack={commit:3fe4e230..., packId:f4d13d8c-..., upstreamName:cairn-spike-skill}
```

The pack stayed registered after QM restarted (state is in Postgres). Caveats worth knowing:

- Local-path URLs (`/abs/path`) are accepted only when `NODE_ENV` is not `production` (`allowLocalRepos: !config.production`, `src/wiring.ts`). In production a pack URL must be credential-free https that resolves to a public address (`src/skills/pack-fetcher.ts`). Cairn's skill source must therefore be a public https git host (or a private one with `authCredentialSlug`), or an MCP pack (`kind: "mcp"`).
- `ref` is a pin: the fetcher takes it as given and records it as `commit`. Updating means PATCH the ref and re-import.
- `GET /v1/skills` needs `principalId`; without it, `400 principalId required`.

## (b) MCP connector: works with caveat

Server: `.spike/mcp-server.mjs`, a stateless streamable-HTTP server built on `@modelcontextprotocol/sdk` (already in QM's dependencies), one tool `knowledge_ping` (`readOnlyHint: true`):

```js
import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

function build() {
  const s = new Server({ name: "spike-knowledge", version: "0.0.1" }, { capabilities: { tools: {} } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: "knowledge_ping",
        description: "Echo a query back (spike stand-in for a knowledge tool)",
        inputSchema: { type: "object", properties: { q: { type: "string" } } },
        annotations: { readOnlyHint: true },
      },
    ],
  }));
  s.setRequestHandler(CallToolRequestSchema, async (r) => ({
    content: [{ type: "text", text: `pong:${JSON.stringify(r.params.arguments ?? {})}` }],
  }));
  return s;
}

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
  console.log(req.method, req.url, body?.method ?? "");
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await build().connect(transport);
  await transport.handleRequest(req, res, body);
}).listen(9000, () => console.log("mcp listening :9000"));
```

Run it in a container on the same network:

```bash
docker run -d --name cairn-spike-mcp --network cairn-spike-net -v "$PWD":/app -v cairn-spike-nm:/app/node_modules -w /app node:24.24.0 node .spike/mcp-server.mjs
```

First attempt, no allowlist:

```
PUT /v1/admin/mcp-servers/spike-knowledge {"name":"Spike knowledge","url":"http://cairn-spike-mcp:9000/mcp","auth":"none","readOnly":true,"enabled":true}
-> 400 unreachable: cairn-spike-mcp resolves to a private network address; a deployment operator can allow this exact origin with PRIVATE_NETWORK_ALLOWED_ORIGINS
```

After setting `PRIVATE_NETWORK_ALLOWED_ORIGINS=http://cairn-spike-mcp:9000` and restarting QM, same request:

```
-> 200 {"ok":true,"server":{"id":"spike-knowledge",...,"credentialScope":"shared"},"tools":["knowledge_ping"]}
GET /v1/admin/mcp-servers
-> servers:[spike-knowledge], tools:[{"name":"spike-knowledge_knowledge_ping","serverId":"spike-knowledge","readOnly":true,"needsApproval":false}]
```

The MCP server log shows `initialize`, `notifications/initialized` and `tools/list` from QM's client. Registration validates by calling `tools/list` and returns the names.

Caveats:

- A Cairn MCP server on a private address (a sidecar container, a cluster service) needs `PRIVATE_NETWORK_ALLOWED_ORIGINS` set to its exact origin. Loopback, link-local and metadata addresses are never allowed, so a server bound to `127.0.0.1` in the same container will not work; give it its own address.
- Agents see tools as `<serverId>_<toolName>` (here `spike-knowledge_knowledge_ping`).
- Unverified: a call to the tool from a live agent turn. It needs a model key. The model-free test files `test/mcp-connectors.test.ts` and `test/mcp-admin.test.ts` passed and cover the call path against a test MCP server.

## (c) `qm check`: works

```bash
node cli/bin/qm.ts init deploy/layers/spike-aws --org spikeaws --target aws
node cli/bin/qm.ts check --config deploy/layers/spike-aws/qm.config.jsonc
node cli/bin/qm.ts init deploy/layers/spike-fly --org spikefly --target fly
node cli/bin/qm.ts check --config deploy/layers/spike-fly/qm.config.jsonc
```

Both print `✓ check passed — config, sandbox layer, and plugins are valid.` (sandbox: `example-tool`, skill `greet`; the aws layer also lists `DATABASE_URL` among required secrets).
`--target render` failed on its own (`node cli/bin/qm.ts init deploy/layers/spike-render --org spikerender --target render`): `error: --target render requires --repo and --branch`. The scratch layers are untracked in the clone, so they never touch this repo.
Run the CLI from the source tree as shown (`npm exec qm` does not work in a source checkout, per `deploy/layers/README.md`).

## Boot facts

- `skills-seed/` is loaded at boot: the repo has 33 skill directories; `GET /v1/skills` on a fresh boot returned 34 published skills
  (the 33 seeds plus an `onboarding` skill whose source I did not trace), then 35 after the spike pack import. `src/wiring.ts` builds `builtinSkills` from `readSeedSkills(config.skillsSeedDir, ...)` when `config.seedSkills` is true.
- `npm test` is `node scripts/run-pg-tests.mjs test/*.test.ts` and needs `DATABASE_URL`; `pretest` builds the connector SDK. A bare `postgres://postgres@127.0.0.1:5432/postgres` is the default when unset.

## Conclusion

All three integration points work: a git skill pack imports pinned, an MCP server registers through the connector path, and `qm check` passes on a `qm init` layer.
The caveats stand: pack URLs must be public https in production, an in-network MCP origin must be allowlisted, and a live agent call to the MCP tool is unverified without a model key.
Nothing here forces patches to QM, so the fork approach stands.
The recipe can be reused: the pinned `node:24.24.0` image, the `pgvector/pgvector:0.8.1-pg16` Postgres, and `node_modules` kept in a volume instead of on the host.
