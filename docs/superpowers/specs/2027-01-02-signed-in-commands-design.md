# Signed-in commands — Design

**Date:** 2027-01-02
**Status:** In `feature/signed-in-commands`

## Goal

Once someone is signed in to the CLI, they (or Claude Code, through the
ClusterCode plugin) can do everyday ClusterCode work from the terminal without
opening the console: see what needs them, answer it, start and steer tasks, and
change workflows and schedules.

Until now the plugin carried its own API client and used the CLI only to sign in,
through a stand-in home folder. That client belongs here.

Left out: working without an account, and running workflows without ClusterCode.
Workflows live in ClusterCode, so nothing here needs a file in a repository.

## Approaches

| Approach | Trade-off |
|---|---|
| **Commands in the CLI, plus `clustercode api` for the rest (chosen)** | One client, tested here. Anything without a command yet is still reachable with the same login |
| Grow the plugin's own script | No CLI release needed, but two clients and two ways to sign in |
| Drive the console in a browser | Covers everything, but is slow and breaks with every screen change |

## Decisions

- **Accounts.** `clustercode accounts add` signs in another account beside the
  CLI's own login, in `~/.clustercode-accounts/<email>`, the folder the plugin
  already uses. The worker's login in `~/.clustercode` is never touched by it.
- **Which account.** `--account`, else the one that can see the project this
  repository is linked to, else the newest login. A linked repository refuses the
  others, so a wrong login cannot change another account.
- **Login to token.** The saved login is exchanged for a 10-minute token, which is
  revoked when the command ends. It is sent over https or to this computer only,
  and never to another origin.
- **One reference for a task.** Tasks, workflow tasks and schedule firings have
  different addresses. Lists print one reference for each (`task:…`,
  `workflow:…/…`, `schedule:…/…`), and every `task` command takes that, an id, or
  a console link.
- **Nothing is answered blind.** An answer carries the id of the question it was
  read from, and a workflow update carries the version it was based on. If either
  moved on, nothing is sent.
- **Exit codes.** 0 when it was done, 1 when not. Errors go to stderr, so `--json`
  output stays parseable.

## `login --no-browser`

Commander turns `--no-browser` into `browser: false`; the code read `noBrowser`,
so the option did nothing and the browser opened anyway. It also sent people to a
token page that does not exist, and accepted any text as a token, because it
checked it against a public address.

Now it prints the sign-in link to open on any computer, and takes the address the
browser ends up at, which holds the login. The login is checked against an
address that needs one before it is saved.
