# Cairn governance

This file covers Cairn only. QM is governed by its own project.

## Who decides

The maintainers of this fork review and merge changes, and cut releases. A release is tagged only after a maintainer
approves it.

## Ordinary changes

Open a pull request. Sign off every commit ([CONTRIBUTING-CAIRN.md](CONTRIBUTING-CAIRN.md)). The `cairn` and
`cairn-dco` checks must be green and a maintainer must approve.

## Schema and protocol changes

The item schema, the grades, the rules for `confirmed` and the MCP tool shapes are what other people build on. To change
one of them:

1. Write a short proposal: what changes, why, and what happens to existing items.
2. Open it as a pull request.
3. Leave it open for one week for comments.
4. A maintainer accepts or declines it, and says why.

## Scope

The core stays small. New behaviour belongs in plug-ins, which live in their own repositories. 0.1 does not load
plug-ins yet.

## QM

Cairn adds new files. Any patch to QM must be listed in [PATCHES.md](PATCHES.md). We do
not send proposals to upstream QM in the first six months.

## Licence

MIT, matching QM (see [LICENSE](LICENSE)).
