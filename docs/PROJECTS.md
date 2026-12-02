# Per-project settings

Each GitHub repo the bots work on is set up once in the **Projects** panel. The settings say how
the merge bot (`pr-merge`, [HANDOFF.md](HANDOFF.md)) may merge that repo's PRs. They are kept in the plugin's
own storage, never in the repo, so an agent working the repo cannot rewrite its own merge rule.
A bot can also propose a setup for the owner to approve from the phone; the worker then saves it
through the same path as the panel's Save ([PHONE-APPROVAL.md](PHONE-APPROVAL.md)).
Phone answers count only from a trusted device. The owner's devices paired before 1 Dec (Orca saw
them answer before phone approval shipped) are trusted automatically, shown as "trusted (paired
before 1 Dec)" with **Untrust**; untrusting one sticks until a desk **Pin**. A device first seen
later is trusted only once pinned in the panel ([trusted devices](PHONE-APPROVAL.md#3-trusted-devices)).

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
| `mergers` | Holders besides `pr-merge` that may merge this repo's PRs: exact holder ids, or prefix patterns ending in `*` ([GUARD.md](GUARD.md) rule 1). With `loomwright: true`, `loomwright@*` (Loomwright's `loomwright@<host>[/<run_id>]` holders) is implied, so Loomwright's trusted auto-merge can merge first. | `[]`: pr-merge only; Loomwright projects: pr-merge and `loomwright@*` |
| `askBeforePush` | Every agent push to this repo needs the owner's one-shot approval ([GUARD.md](GUARD.md) rule 3). | `false` |
| `protection` | What was read from GitHub at save (below). | |
| `savedAt` | When it was saved. | |

## Bots that accept PR handoffs (global)

One setting for the whole plugin, not per project: which bots accept PR handoffs. The **Projects**
panel shows a switch per bot (*`pr-merge` accepts PR handoffs*, always listed) and a field to
switch on another bot by name. Default: none, so every handover to `pr-merge` is refused and the
sender keeps its claim until the owner switches pr-merge on (once its owner has lifted its gate).

| Where | What |
| --- | --- |
| plugin storage, key `handoff:acceptingReceivers` | `{ receivers: [{ bot, since }] }`; `since` is when it was switched on |
| `<store>/handoff-receivers.json` | the mirror the CLIs read, written by the worker on start and on every change |

Only the owner switches a receiver on: agents are refused writes to the store folder (the guard
below), and Orca → Settings cannot hold a list, so the panel is the one place to change it. The
contract, exit codes and the fallback for callers: [HANDOFF.md](HANDOFF.md#receiver-readiness).

## Where it is on disk

`cli/lib/cli/src/merge-step.js` reads the settings from the `storage.json` described here, read-only
([HANDOFF.md](HANDOFF.md#where-merge-step-reads-the-settings)).

Orca keeps a plugin's storage in `<Orca user data>/plugins-data/<plugin key>/storage.json`. The
plugin key is the manifest id prefixed by where the plugin came from: `vikashruhilgit.loomwright-orca`
for the install from GitHub (`orca plugin install`), `local.loomwright-orca` for a folder or dev
load. On macOS, with the plugin installed:

```
~/Library/Application Support/orca/plugins-data/vikashruhilgit.loomwright-orca/storage.json
```

Linux: `~/.config/orca/plugins-data/…`; Windows: `%APPDATA%\orca\plugins-data\…`. The Projects
panel prints the folder the CLIs and the hook read (or why there is none). `settings.json` (the
plugin's Settings) and `secrets.json` sit beside it, and are protected the same way.

### Which folder

A machine that has run both a dev load and the install has both folders, and the `local.` one goes
stale once the install is used. The worker, the bot CLIs (merge-step, claim-step, handoff-step,
reply-step) and the claim-guard hook all resolve the store with one function,
`resolveStore` in `src/store-path.ts`:

1. **`LOOMWRIGHT_GUARD_STORE`** (a `storage.json` path), when set: explicit beats discovered. Agents
   are refused setting or unsetting it ([GUARD.md](GUARD.md)), so it stays an owner and test tool.
2. **The installed plugin**, from Orca's install record `<Orca user data>/plugins/plugins.lock.json`
   (keys `<source>.loomwright-orca`, bundled entries ignored; dev loads are never in it). Its folder
   is used whether or not Orca has made it yet; a handoff-log write makes it (mode 700), and Orca
   writes `storage.json` into it on the first panel save. A non-`local.` install wins over a
   `local.` one, so nothing is read from or written to a stale `local.` store while an install is
   recorded.
3. **With no install recorded:** the single `[<source>.]loomwright-orca` folder that holds
   `storage.json` (a dev load).
4. **Otherwise it fails, never guesses:** two installs, two candidate folders with no install, or an
   unreadable lock file is ambiguous; no candidate at all is "no store". merge-step reports
   `plugin store unreadable: <why>`; the handoff log is not written and the CLI's `log.note` says
   why; the hook refuses a PR write when the store is ambiguous (it needs project policy) with the
   message and lets everything else run, and with no store at all applies no project policy
   (nothing is set up), as before; the Projects panel shows the message; the Work panel shows it as the log's error.

| Install recorded | `local.` store | Env | Result |
| --- | --- | --- | --- |
| `vikashruhilgit.` | none | unset | installed folder (made on first write) |
| none | has `storage.json` | unset | the `local.` folder |
| `vikashruhilgit.` | has `storage.json` | unset | installed folder |
| none | none | unset | no store (fail) |
| any | any | set | the env file's folder |
| two installs, or none and two folders with `storage.json`, or lock unreadable | any | unset | ambiguous (fail) |

Tests: `src/store-path.test.ts` (the table), `hooks/claim-guard/src/e2e.test.ts` (the compiled
hook on a temp HOME), `cli/src/handoff-step.test.ts` (`logTargetOf`).

**Limit:** the lock file does not say whether a plugin is disabled (Orca keeps `disabledPlugins` in
its settings database, `profiles/<id>/profile-state.db`), so a disabled install still wins. To work
against a dev load while a disabled install is present, the owner sets `LOOMWRIGHT_GUARD_STORE`.
The worker itself has no way to learn its own plugin key (the worker API does not expose it), so
a dev-loaded worker next to an install reads the install's folder for the handoff log and push
approvals, like the CLIs.

**Evidence for the folder name** (read on this Mac 2026-11-30, Orca 1.4.277, read-only):
- Orca's uninstall removes `join(pluginsDataDir, pluginKey)` (`iRt`/`aRt` in
  `Orca.app/…/app.asar.unpacked/out/main/chunks/orcad-retained-source-*.js`, with
  `pluginsDataDir = join(userDataPath, "plugins-data")`), and refuses a key that is not a
  qualified `<source>.<id>`.
- `plugins/plugins.lock.json` records the install as `"vikashruhilgit.loomwright-orca"`
  (`source.kind: git`, `resolvedCommit 29bae6a`); `orca plugin list --json` reports the same
  `pluginKey`.
- `plugins-data/audit.log` records the dev load's writes as actor `plugin:local.loomwright-orca`,
  method `storage.set`, and they are in `plugins-data/local.loomwright-orca/storage.json`: the
  storage folder is the plugin key.
- `plugins-data/vikashruhilgit.loomwright-orca/` did not exist yet: the installed plugin had not
  stored anything. The resolver on this Mac returned `how: installed` for that folder.

### Moving an old dev store's handoff log

Not automatic. Before this change the CLIs wrote the handoff log into the folder holding
`storage.json`, which on a Mac with only a past dev load was `local.loomwright-orca`. To carry it
to the installed store, the owner runs once, from a plain terminal (agents are refused writes to
both folders), after checking that `orca plugin list` shows `vikashruhilgit.loomwright-orca`
enabled:

```sh
D="$HOME/Library/Application Support/orca/plugins-data"
L="$D/local.loomwright-orca/handoff-log.jsonl"
N="$D/vikashruhilgit.loomwright-orca/handoff-log.jsonl"
mkdir -p -m 700 "$D/vikashruhilgit.loomwright-orca"
# Old lines first, then any the installed store already has, so the file stays in time order.
if [ -f "$N" ]; then cat "$L" "$N" > "$N.new"; else cat "$L" > "$N.new"; fi && mv "$N.new" "$N"
```

Run it while no bot is mid-handoff (a CLI appending between the `cat` and the `mv` would lose that
line). The `local.` copy can stay (nothing reads it while the install is recorded).
`storage.json` is not copied: the owner sets projects up again in the installed plugin's panel,
which reads GitHub's protection fresh.

## The guard

Agents may **read** that folder but not change it. That folder, Claude Code's and Orca's settings and
the installed guard are protected the same way, by the plugin's `agent.tool.before` / `terminal.send`
hooks and by the claim-guard `PreToolUse` hook in every Claude Code session. The same guard applies
each project's merge and push policy (`mergers`, the base branch, `askBeforePush`). What is refused,
what is allowed and the limits are in [GUARD.md](GUARD.md). The owner changes settings in the panel,
whose requests are not agent tool calls.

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
`project.remove {repo}`, `project.approvePush {repo, branch?, minutes?}` ([GUARD.md](GUARD.md#ask-before-push-the-approval-token)), `project.bots`,
`receivers.list`, `receivers.set {bot, accepting}`, and phone approval's `proposals.list {refresh?}`,
`proposals.decide {hash, approve}`, `proposals.pin {device, pinned}`
([PHONE-APPROVAL.md](PHONE-APPROVAL.md); `proposals.pin` with `pinned: false` on a device paired
before 1 Dec untrusts it, and `proposals.list` marks each device `frozen` / `trusted` /
`untrustedAt`) (typed in `src/protocol.ts`). Malformed input is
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
