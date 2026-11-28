# Per-project settings

Each GitHub repo the bots work on is set up once in the **Projects** panel. The settings say how
the merge bot (`pr-merge`, [HANDOFF.md](HANDOFF.md)) may merge that repo's PRs. They are kept in the plugin's
own storage, never in the repo, so an agent working the repo cannot rewrite its own merge rule.

## What is stored

One entry per repo, key `project:<owner>/<repo>` (lower-cased), in Orca's storage for this plugin:

| Field | Meaning | Default |
| --- | --- | --- |
| `repo`, `baseBranch` | The GitHub repo and the branch PRs merge into. Both checked on GitHub at save. | base: the repo's default branch |
| `mergeRule` | What the owner chose: `ask` (before every merge) or `auto-when-green` (CI, all checks, reviews resolved, mergeable). | — |
| `effectiveRule`, `forcedBy` | What the merge bot applies. `ask` when the base branch requires an approving review (see below), with the reason. | |
| `mergeMethod` | `squash`, `merge` or `rebase`. Refused when the repo or a ruleset does not allow it. | `squash` |
| `deleteBranch` | Delete the head branch after merging. | `true` |
| `requiredChecks` | `all` (every check the PR reports) or a list of check names. | `all` |
| `loomwright` | A Loomwright project: the merge bot sits on top of Loomwright's own auto-merge. | `false` |
| `devBot` | The project's dev bot, adopted from `orca bot list` or typed. | none |
| `askVia` | Where the owner is asked: `orca-item`, or `slack` (not built yet; falls back to an Orca item). | `orca-item` |
| `protection` | What was read from GitHub at save (below). | |
| `savedAt` | When it was saved. | |

## Where it is on disk

`cli/lib/cli/src/merge-step.js` reads the settings from the `storage.json` described here, read-only
([HANDOFF.md](HANDOFF.md#where-merge-step-reads-the-settings)).

Orca keeps a plugin's storage in `<Orca user data>/plugins-data/<plugin key>/storage.json`. The
key is `loomwright-orca`, prefixed by its source when Orca loads it from a folder:
`local.loomwright-orca`. On macOS, as loaded today:

```
~/Library/Application Support/orca/plugins-data/local.loomwright-orca/storage.json
```

Linux: `~/.config/orca/plugins-data/…`; Windows: `%APPDATA%\orca\plugins-data\…`. The panel prints
the folder it found. `settings.json` (the plugin's Settings) and `secrets.json` sit beside it, and
are protected the same way.

## The guard

Agents may **read** that folder but not change it (`src/settings-guard.ts`):

- **Orca terminal agents**, through the plugin's `agent.tool.before` and `terminal.send` hooks.
- **Every Claude Code session** (Orca chat / structured workers and bots too), through the
  claim-guard `PreToolUse` hook ([hooks/claim-guard](../hooks/claim-guard/README.md)), which now
  matches `Bash|Write|Edit|MultiEdit|NotebookEdit`. Re-run `install.sh` to pick up the new matcher.

Refused: `Write` / `Edit` / `MultiEdit` / `NotebookEdit` / patch tools whose target path is in the
folder; any shell line that names the folder and is not purely a read (`cat`, `jq`, `ls`, `grep`, …
with no `>` redirection and no `$(…)`); and `orca plugin dev request … project.save|project.remove`
from an agent. The match is on `plugins-data/[<source>.]loomwright-orca`, case-insensitive, with
shell escapes, quotes and Windows separators normalised.

Limits, stated plainly: it reads the tool call only, so a script that writes the file without
naming it (`bash x.sh`, or a `cd` into `plugins-data` and a relative path) is not seen. It guards
against accidents and confused agents, not against a session set on getting around it. The
owner changes settings in the panel, whose requests are not agent tool calls.

## Branch protection, and the forced "ask"

At setup the worker reads, read-only:

- `GET repos/{o}/{r}` — exists, default branch, allowed merge methods;
- `GET repos/{o}/{r}/branches/{base}` — the base branch exists;
- `GET repos/{o}/{r}/branches/{base}/protection` — classic protection (needs admin; a bare 404 is
  shown as *could not be read*, `Branch not protected` as *none*);
- `GET repos/{o}/{r}/rules/branches/{base}` — rulesets that apply (readable without admin).

When either requires an approving review, the rule is **`ask`** whatever was chosen: GitHub will
not let the owner's account approve its own PR, so the owner approves and the merge bot merges
after. The panel greys out *auto-merge* for such a branch and shows every line it read.

Read on 2026-11-28: `vikashruhilgit/loomwright` and `vikashruhilgit/loomwright-studio` require 1
approving review on `main` (forced `ask`); `vikashruhilgit/studio-sandbox` requires check `ci` and
no review (`auto-when-green` allowed).

## Requests

`project.list`, `project.get {repo}`, `project.probe {repo, baseBranch?}`, `project.save <draft>`,
`project.remove {repo}`, `project.bots` (typed in `src/protocol.ts`). Malformed input is
`invalid_params`; an unknown repo, a missing base branch or a forbidden merge method is
`{ ok: false, reason }` from `project.save`.

## Bots

`project.bots` runs `orca bot list --json` (read-only). The list has no repo field, so a bot serves
a repo when its description names it (`github vikashruhilgit/loomwright` → `lw-dev`). When the list
cannot be read, the panel says so and takes a typed name.

## Next steps after a save

A plugin cannot create or change bots. After a save the worker returns `next`: adopt the dev bot,
or create `<project>-dev`, and create the shared `pr-merge` bot while none exists. The panel shows
each as the exact text to send (`nextStepGuide` in `src/project.ts`):

- **Adopt** an existing bot: "give `<bot>` the loomwright-handoff skill", the message for the bot
  to install it ([bots/dev-bot.md](bots/dev-bot.md)).
- **New** dev bot or `pr-merge`: the `orca bot create --offer --name … --purpose "…"` line for a
  bot's chat to run (Orca shows the owner a card; nothing exists until they press Create bot),
  then the skill (dev bot) or the SOUL in [bots/pr-merge.md](bots/pr-merge.md) (pr-merge).

`<checkout>` in that text stays for the owner to fill in: the plugin cannot learn its own folder.
