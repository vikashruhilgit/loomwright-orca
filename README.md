# Loomwright for Orca

PR claims shared between Orca bots and Loomwright drains (`/review-pr`, `/automate`), so the two
never both work one PR. A claim is a marker comment plus the `loomwright:claimed` label on the PR,
so Loomwright can honour it without Orca. The contract is [docs/CLAIM.md](docs/CLAIM.md).

| File | What it does |
| --- | --- |
| `src/claim.ts` | Marker parse/serialize, lease expiry, take / renew / release / check, race resolution. No Orca or Node imports. |
| `src/gh.ts` | The GitHub client over the `gh` CLI (the worker inherits no tokens; `gh auth login` must be done). |
| `src/guard.ts` | Which PR a shell command writes to, and whether a live claim refuses it. Pure and synchronous. |
| `src/worker.ts` | `claim.*` requests for the panel, the `agent.tool.before` / `terminal.send` guard, background claim index. |
| `src/protocol.ts` | The panel ↔ worker request contract. |
| `src/panel.tsx` | Claims on the focused repo's PRs; take / check / release by PR number. |
| `hooks/claim-guard/` | The same guard as a Claude Code `PreToolUse` hook, for sessions Orca's plugin hooks do not reach (chat / structured workers, bots). [README](hooks/claim-guard/README.md). |

Requests (also callable as `orca plugin dev request . <name> --data '<json>'`):
`claim.take {repo, pr, holder?, kind?, leaseMinutes?}`, `claim.renew {repo, pr, holder?, leaseMinutes?}`,
`claim.release {repo, pr, holder?}`, `claim.check {repo, pr}`, `claim.list {repo?}`, `claim.context`.

Settings: `holderId` (default `orca-bot@<hostname>`), `leaseMinutes` (30), `refreshSeconds` (60),
`ghPath` (gh on PATH, then Homebrew's).

## Develop

```sh
orca plugin validate .
orca plugin check .
orca plugin test .                                   # unit tests; the live test skips
LOOMWRIGHT_LIVE_PR=<n> orca plugin test .            # + live round-trip on vikashruhilgit/studio-sandbox#<n>
npx -p typescript@5.6.3 tsc -p .                     # types, after `orca plugin types .`
hooks/claim-guard/build.sh                           # rebuild the hook's lib/ after changing src/ (CI checks it)
```
