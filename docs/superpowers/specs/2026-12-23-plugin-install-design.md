# `clustercode plugin install` — Design

**Date:** 2026-12-23
**Status:** Implemented in `feature/plugin-install`

## Goal

One command puts the ClusterCode plugin for Claude Code on a developer's
computer, on macOS, Linux and Windows, without git or access to a private
repository. Running it again updates the plugin.

Left out: installing over SSH (the plugin's own `install` skill does it),
uninstalling, and a step in `clustercode onboard`.

## Approaches

| Approach | Trade-off |
|---|---|
| **Publish to `clustercodehq/dist`, like the worker-agent (chosen)** | Public without opening the plugin's repository. Plugin and CLI are released separately |
| Make the plugin's repository public | Least work, but opens the repository |
| Ship the plugin inside the npm package | Every plugin change needs a CLI release |

## Contract

- A release `claude-plugin-v<X.Y.Z>` in `clustercodehq/dist` holds the plugin as a zip.
- `marketplace.json` on that repository's `claude-plugin` branch names the newest
  zip and its SHA-256. It is on a branch, not in a release, because Claude Code
  takes any `github.com` address for a repository to clone.

## Behaviour

The CLI only runs `claude plugin` commands and never edits Claude Code's files:

1. Check that `claude` runs.
2. If the `clustercode` marketplace has another source, remove it. Claude Code
   refuses to change a source. This also uninstalls the plugin.
3. Add the marketplace and refresh it.
4. Install the plugin for the user, or update it.
5. List the plugins again, and report success only if it is there without errors.

Any failure stops the command, shows what Claude Code said, and exits with 1. If
that happens after step 2, the CLI puts the previous source and plugin back, and
says whether that worked.
