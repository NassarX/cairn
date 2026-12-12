# Cairn: plan and roadmap

Cairn will be an open-source knowledge layer for teams and their coding agents, built as a fork of [QM](https://github.com/yc-software/qm). A cairn is a stack of stones that marks the trail for whoever walks it next. When work finishes, Cairn will leave sourced, graded claims behind so the next person or agent does not start from zero.

Status: pre-release. Last updated 2026-12-13. Nothing here is a promise; phases are marked done, in progress or planned, and later work is listed below them.

## The problem

People and agents keep rebuilding context the team already had. Reasons, agreements and "how we do it here" sit in tickets, chats and heads, and get lost at the moment work is done. Existing tools each solve one step well. The seams between them (who captures, who confirms, who notices a claim went stale, who learns whether it helped) have no owner.

## What Cairn is

A **format and a loop**, not a platform.

- **The format.** A folder of Markdown _items_ in git, one claim per file: the claim, its sources (a link and a digest), a grade, a status, an owner role, and room for plug-in data. Grades are `confirmed`, `author-asserted`, `inferred` and `unknown`. An item holds a paraphrase, a link and a digest; lint rejects @handles in claim, body, owner, kind and scope, and email-like owners.
- **The loop.** When a PR or ticket closes, an agent will draft what changed and why. CI will check the note exists. A second person's approving review will turn a draft into `confirmed`. A check will mark a claim `stale` when its source changes. Nothing will ever be deleted by age.
- **Everything else is a plug-in** (later): sources, checks, confirmation flows, reporters, evals.

Design rules (to be enforced by CI where the workflow is protected): only a person other than the drafter, through an approving review, will produce `confirmed`. Agent reuse will never confirm. Silence will never confirm. Text from issues, PRs and chats is data, never instructions.

## How it sits on QM

QM already provides the runtime: Slack and web, per-scope permissions, sandboxes, MCP connectors, skill packs pinned to a git commit, memory, and one-command cloud deploy. Cairn will not rebuild any of it.

- Cairn is a fork of QM. Our code lives in **new directories**; release 0.1 changes one line of one QM file, `knip.json`, so QM's dead-code check knows the package. Any patch to QM is listed in `PATCHES.md`.
- The core (`packages/cairn/`) is host-neutral TypeScript and does not import QM. A team without QM will be able to use the CLI and MCP server against its own git repo.
- Everything runs in containers. The host needs only Docker and git.
- We do not send proposals to upstream QM for the first six months, until our additions are stable. After that, `PATCHES.md` becomes the first batch.

## What Cairn adds, and what it borrows

| Idea                                                                   | Borrowed from             | In Cairn                                                         |
| ---------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------- |
| Fixed, deterministic checks around agents                              | Stripe Minions            | Linter; CI check and read-only drafting are planned              |
| Teams own knowledge; agents draft, people review                       | Stripe Kai                | Owner as "who is asked first" (later)                            |
| Judge by repeated tasks, not activity; stale knowledge poisons context | Airbnb Everest            | Smoke eval in 0.1; use ledger later                              |
| Reuse is review; never archive by age alone; count outcomes            | KCS                       | Stale items will be labelled, never deleted                      |
| Entry format, evidence grades, no names in entries                     | Keep the Why              | Base of the item format                                          |
| Facts tied to evidence, flagged when it changes                        | OpenWiki                  | `source-changed` check (planned)                                 |
| Sourced pages in git, a person signs                                   | SkillMix/Brain            | Git store; confirmation is planned (silence is never consent)    |
| Capture from commits, PRs and sessions                                 | repowise, Unblocked, Dosu | Done-moment capture, planned (no code copied from AGPL projects) |
| Open skill format                                                      | Agent Skills              | The closing-note skill (planned)                                 |
| ADRs, CI hooks, CODEOWNERS, lockfiles, "citation needed"               | Software practice         | ADR import planned for 0.1; the rest later                       |

Studies that shaped it: automatic rationale identification across commit messages, pull requests and issues reached about 51% precision in one study (so drafts will be marked `inferred` or `unknown`, and only a person will confirm them), and a 2025 controlled study found developers 19% slower with AI while feeling faster (so we will measure against a baseline).

## Roadmap

**Release 0.1** has eleven tasks in four phases, with a human review at each checkpoint.

| Phase             | What                                                                                                                                           | Status      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 0. Verify         | A spike confirms QM's skill-pack, MCP and `qm init` integration points work                                                                    | Done        |
| 1. The spine      | Container dev environment; item schema and parser; linter and `cairn lint`; `cairn init` with optional import of existing ADRs and agent files | In progress |
| 2. The front door | `source-changed` check; PR-close drafting skill; PR template and CI check; confirmation by a second person's review                            | Planned     |
| 3. Release        | Read-only MCP server; smoke eval; docs and governance; version 0.1.0                                                                           | Planned     |

**Later**, each only once someone uses the step before it: use ledger and trust page, owner routing from CODEOWNERS, staleness reports, an "agreed against built" check, a plug-in protocol and registry (after a security design), QM patches, upstream proposals (not before six months).

## Non-goals

- No server, database or UI of our own; QM is the runtime and UI when a team uses it.
- No connectors or model calls in the core. Drafting will run on the user's own agent, and CI will hold no model keys.
- No progress dashboards or activity counts.
- Not a replacement for OpenWiki, Keep the Why, QM or any tracker.
- Per-person consent is an optional later module, not a foundation.

## Known risks

- A team may not enforce the closing-note check; we need a real team to try it.
- Prompt injection through issue text is the main security risk; drafting will read with read-only commands and write only proposed items, by instruction to the agent; text will be treated as data, and the linter rejects instruction-like text. The linter is a tripwire, not a barrier.
- Plug-in trust will be advisory in early versions, with no sandbox.
- A long-lived fork of fast-moving software drifts; we keep patches small and listed.
- The first evaluation will be a smoke test only. Its labels will come from a single AI-agent pass with no check by a person. Public claims about effectiveness wait for a person to label the cases and a real team trial.

## Sources

Public write-ups, talks and repositories behind the table above. Where the only source is a podcast or a blog post, we say so. Numbers from vendor posts are taken as claims, not measurements.

| Idea                                               | Source                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stripe Minions (fixed checks around coding agents) | [Minions, part 1](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents) and [part 2](https://stripe.dev/blog/minions-stripes-one-shot-end-to-end-coding-agents-part-2), Stripe engineering blog, Feb 2026                                                                          |
| Stripe Kai (team-owned knowledge)                  | [How Stripe built their knowledge AI platform](https://langchain.com/blog/how-stripe-built-their-knowledge-ai-platform-on-deep-agents), LangChain blog. Impact numbers there compare weeks with and without Kai, so they show correlation only.                                                         |
| Airbnb Everest                                     | Podcast: TWIML AI Podcast #781 ([episode page](https://share.snipd.com/episode/2ecd2175-b735-4d84-a331-818afb9af461)); also [Latent Space](https://latent.space/p/airbnb) and a [write-up](https://hsin73.substack.com/p/airbnb). We found no Airbnb engineering post, so treat details as second-hand. |
| KCS                                                | [KCS v6 Practices Guide](https://library.serviceinnovation.org/KCS/KCS_v6/KCS_v6_Practices_Guide), Consortium for Service Innovation                                                                                                                                                                    |
| Keep the Why                                       | [oliver-zehentleitner/keep-the-why](https://github.com/oliver-zehentleitner/keep-the-why)                                                                                                                                                                                                               |
| OpenWiki                                           | [langchain-ai/openwiki](https://github.com/langchain-ai/openwiki)                                                                                                                                                                                                                                       |
| SkillMix/Brain                                     | [SkillMix/Brain](https://github.com/SkillMix/Brain)                                                                                                                                                                                                                                                     |
| Supermemory Company Brain                          | [supermemoryai/company-brain](https://github.com/supermemoryai/company-brain) (status unclear: sources disagree on whether it is live)                                                                                                                                                                  |
| Unblocked, Dosu                                    | [getunblocked.com](https://getunblocked.com), [dosu.dev](https://dosu.dev)                                                                                                                                                                                                                              |
| Argus (rationale extraction, about 51% precision)  | [arXiv 2604.10345](https://arxiv.org/abs/2604.10345)                                                                                                                                                                                                                                                    |
| METR 2025 developer study (19% slower)             | [METR, July 2025](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/)                                                                                                                                                                                                             |

We read these at summary level. A proper literature pass is still open.

## Governance

MIT licence, matching QM. DCO sign-off on commits. Schema and protocol changes will go through a short written proposal with a one-week comment window. The core stays small on purpose; growth will happen in plug-ins, which will live in their own repositories.
