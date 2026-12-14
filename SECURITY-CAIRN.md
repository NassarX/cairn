# Cairn security

This file covers Cairn (`packages/cairn`, its skill, its CI check and its MCP server). For QM itself see
[SECURITY.md](SECURITY.md). Cairn is pre-release software and has had no outside security audit.

## Reporting a vulnerability

Report it privately through this repository's **Security → Report a vulnerability** flow. Do not open a public issue or
pull request with exploit details. Include the revision, your setup, the impact and the smallest reproduction you can
safely share.

Private reporting is off by default on GitHub and may not be on here. If the button is missing, open an issue that asks
for a private contact, with no details.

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
  Give the agent a tool allowlist and a read-only, fine-grained token.
- **A PR that edits the check.** The CI check is advisory unless branch protection and CODEOWNERS protect it.
- **A wrong confirmation.** `confirmed` means another eligible account approved those bytes. It does not mean the claim is
  true, or that two different people were involved.
- **Secrets in items.** `lint` catches a few common shapes. Never commit a secret; if you do, revoke it, because git keeps
  history.

The details are in [README-CAIRN.md](README-CAIRN.md), under "CI checks" and "Known limits".
