# Cairn security

This file covers Cairn (`packages/cairn`, its skill, its CI check, its MCP server and its QM templates). For QM itself see
[SECURITY.md](SECURITY.md). Cairn is pre-release software and has had no outside security audit.

## Reporting a vulnerability

Report it privately through this repository's **Security → Report a vulnerability** flow. Do not open a public issue or
pull request with exploit details. Include the revision, your setup, the impact and the smallest reproduction you can
safely share.

Private reporting is off by default on GitHub and may not be on here. If the button is missing, open an issue that asks
for a private contact, with no details.

## The HTTP server

`cairn mcp --http <port>` listens on all interfaces and serves the two read-only tools at `/mcp`.

- **Token.** Every request needs `Authorization: Bearer` with the value of `CAIRN_MCP_TOKEN`: 32 characters or more, no
  whitespace. There is one token and no users. Whoever holds it can read every item.
- **No TLS.** It speaks plain HTTP. Keep it on an internal network, or put HTTPS in front of it. Never publish its port.
- **Connections.** It does not cap open connections. A peer without the token can still open many, which is one more
  reason to keep it internal.
- **Merged content only, as the QM plugin runs it.** The plugin serves its own clone of the repository's default branch.
  That means whatever is on that branch, including anything pushed there directly, which skips CI. Drafts merged under
  `proposed/` are hidden unless the caller asks for them. Run by hand, it serves the files in the working directory,
  merged or not.
- **In QM, everyone can search.** The connector is registered for the whole organization, so everyone who can use that
  QM can read the items, whether or not they can read the repository.

In [QM](docs/deploy-with-qm.md#5-run-cairn-inside-qm), the plugin may hold a read-only token for the repository, and
each person saves their own read-only token for the agent computer. A command that is given that token can read it, so
limit it to the one repository. That limits the token, **not the damage an agent can do**. This setup has been tried once, in
a local QM.

### Injected text in QM

An agent that reads injected PR or issue text, or an item served by the plugin, and follows it:

- can name any credential handle that person has saved, not only the GitHub one;
- has that person's QM API capabilities;
- on the `local` sandbox backend, is not stopped from sending data out: QM reports its egress enforcement as `none`, and
  the `egress:` lines in the skill do not change that.

Item text reaches every agent in the organization. Anyone who can push to the default branch, which skips CI, can attempt
this against every user, so protect that branch. Run the closing-note skill only on PRs whose text, comments and linked
issues all come from people you trust, and keep few credentials saved in QM. This lowers the risk; it does not remove it. These points come from QM's source.
No attack was tried.

## Plug-in trust is advisory. There is no sandbox.

0.1 loads no plug-ins. An item's `ext` field is data and is never run. When plug-ins arrive, a trust label on a plug-in
will be advice to the person installing it. Nothing will stop a plug-in from doing what the process running it can do.
Treat installing one like installing any other code.

## What Cairn does not protect you from

- **Prompt injection.** Text from issues, PRs, comments, file names and items can try to instruct an agent. The skill and
  the MCP server mark it as data. Against text written to instruct an agent, the untrusted-data header and `lint` are the
  only defence: the header asks the agent to treat item text as data, and `lint` rejects some instruction-like text.
  Neither stops an agent that follows the text anyway.
- **A grade nobody reviewed.** The MCP server trusts the grade written in the item file. It checks no review, so an item
  set to `confirmed` by hand is served as confirmed, under `proposed/` too. Only `cairn ci` checks confirmation, and only
  on the pull requests it runs on.
- **An agent with more access than it needs.** The skill lists the tools an agent may use. Nothing enforces that list.
  Give the agent a tool allowlist and a read-only, fine-grained token. The token limit covers only what that token can
  do; other credentials and abilities the agent has are still open to it.
- **A PR that edits the check.** The CI check is advisory unless branch protection and CODEOWNERS protect it.
- **A wrong confirmation.** `confirmed` means another eligible account approved those bytes. It does not mean the claim is
  true, or that two different people were involved.
- **Secrets in items.** `lint` catches a few common shapes. Never commit a secret; if you do, revoke it, because git keeps
  history.

The details are in [README-CAIRN.md](README-CAIRN.md), under "CI checks" and "Known limits".
