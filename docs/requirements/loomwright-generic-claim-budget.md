# Requirement: Orca plugs into Loomwright's generic PR claim and usage budget

Status: requirement only, not built. Written 2026-12-04 with Loomwright's `/product-owner`, from the
owner's decision that Loomwright is not an Orca-specific plugin. It follows Loomwright's set
`generic-claim-budget` (vikashruhilgit/loomwright, `loomwright-meta`,
`.supervisor/requirements/generic-claim-budget/`) and must not ship before that release does.

## Problem

Loomwright's PR claim and usage budget used to be Orca's features under Loomwright's name. The
claim's rules lived here (`docs/CLAIM.md` v1). Loomwright's park ran this repo's `claim-step.js
handover` and `orca orchestration send`, found through `LOOMWRIGHT_ORCA_CHECKOUT` or the
claim-guard entry in `~/.claude/settings.json`. Loomwright's budget ran this repo's `budget.js`
the same way. Loomwright Studio, which writes as its GitHub App, could never hold the claim: on
2026-12-04 its run on studio-sandbox PR #59 parked `claim_unreadable`, because only OWNER, MEMBER
or COLLABORATOR markers count, and an App is always `CONTRIBUTOR`.

Loomwright's release makes both features its own:
- **The claim** lives in Loomwright's core with Loomwright's spec. Its marker format v1 is unchanged.
  Scope is opt-in through `LOOMWRIGHT_CLAIM_OWNERS`, with no default. `LOOMWRIGHT_CLAIM_TRUSTED_BOTS`
  lists exact `[bot]` logins whose markers count when `user.type` is `Bot`. The park runs
  `LOOMWRIGHT_CLAIM_ON_PARK` if set, with `repo`, `pr`, `holder`, `head` and `reason` as env words;
  only a stdout `{"ok": true}` with exit 0 means it took the PR over.
- **The budget** asks `LOOMWRIGHT_BUDGET_CMD` with the subcommands and flags it passed to
  `budget.js` before, and answers `unknown` with none.
- Nothing in Loomwright names Orca afterwards.

**Success:** Orca keeps every behaviour it has today on the owner's repos, once the owner sets three
values. Orca's bots and guard honour a claim held by a trusted bot such as Studio's. This repo no
longer describes itself as the owner of Loomwright's claim.

## Context read

- Repo: `vikashruhilgit/loomwright-orca`, base `main` (5536024). No `CLAUDE.md`, no
  `.agent/product.json`, no `.agent/rules/`. Requirements live in `docs/requirements/`.
- Seams this touches:
  - `src/claim.ts`: `TRUSTED_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR']`, used at line 143 to
    decide which markers count. The plugin worker, the CLIs and the compiled `hooks/claim-guard`
    all read claims through it.
  - `cli/src/claim-step.ts` (`handover`, `take`, `unpark`) and `cli/src/handoff-step.ts`: the
    no-gap handover and the send that Loomwright's park used to run directly (HANDOFF.md §5).
  - `cli/src/budget.ts`: the `budget` CLI v1 (BUDGET.md "The `budget` CLI").
  - `src/child-env.ts`: the env Orca gives the sessions and bots it starts.
  - `docs/CLAIM.md`, `docs/HANDOFF.md` §5, `docs/BUDGET.md` "The `budget` CLI",
    `docs/claim-vectors/README.md`, `README.md`.

## Stories

### S1 — Orca follows Loomwright's claim spec and trusts the same bots

**As the** owner running Orca bots beside Loomwright and Loomwright Studio,
**I want** Orca to read claims exactly as Loomwright does, including trusted bot holders,
**so that** an Orca bot never works a PR that Studio's App holds, and Studio never works one an Orca bot holds.

- [ ] `src/claim.ts` counts a marker when its author is OWNER, MEMBER or COLLABORATOR, or when its
  `user.login` exactly equals a login listed in `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` (comma-separated,
  each ending `[bot]`, case-sensitive) and its `user.type` is `Bot`. Unset or empty keeps today's
  rule. An entry not ending `[bot]` is ignored.
- [ ] The comment reader keeps `user.login` and `user.type` beside `author_association`
  (`src/gh.ts`), and the compiled claim-guard hook uses the same rule.
- [ ] Tests: a `CONTRIBUTOR` bot marker counts when listed and not when unlisted; the same login
  typed `User` does not count; a lookalike login does not count; the guard refuses an Orca agent's
  PR write while a listed bot holds the claim live.
- [ ] `docs/CLAIM.md` names Loomwright's spec as the authority. It keeps only what is Orca's own
  (§"Enforcement in Orca", §"Enforcement in any Claude Code session", the live test) and adds the
  trusted-bot rule. `docs/claim-vectors/README.md` points at Loomwright's core fixture path from
  the release.

### S2 — Orca supplies Loomwright's on-park command

**As the** owner,
**I want** Loomwright's park on my Orca projects to keep handing the PR to `pr-merge`,
**so that** a parked PR is still merged or answered by the merge bot as it is today.

- [ ] An executable in this repo (for example `bin/loomwright-on-park`, committed and built like the
  other CLIs) implements HANDOFF.md §5 for a caller with no Orca knowledge. It reads `repo`, `pr`,
  `holder`, `head` and `reason` from its env. It runs the no-gap `claim-step handover --to
  ${merge bot}`, then the `--type status` send, with `dev-bot:` from its own setting, else `none`.
  It prints `{"ok": true}` and exits 0 only when the handover and the send both succeeded; when the
  send fails after a handover, it hands the claim back first (HANDOFF.md's way back). Every other
  path prints `{"ok": false, "reason": …}`.
- [ ] Owner-facing setup says to set `LOOMWRIGHT_CLAIM_ON_PARK` to that executable's absolute path
  where Loomwright runs. Orca's own launched sessions get it from `src/child-env.ts`.
- [ ] Tests: the happy path's call order (handover, then send); a refused handover (`not-accepting`,
  exit 11 or 20) gives `ok: false` and no send; a failed send gives the hand-back and `ok: false`;
  the env contract (each of the five names read, none from argv or stdin).
- [ ] HANDOFF.md §5 describes the park as Loomwright calling this command, not running Orca's CLIs.

### S3 — Orca supplies Loomwright's budget command

**As the** owner,
**I want** Loomwright's start-boundary budget check to keep reading my Orca usage budget,
**so that** `/automate` still defers work that will not fit today.

- [ ] An executable in this repo (for example `bin/loomwright-budget`) runs `budget.js` with the
  subcommand and flags it is given, unchanged, and passes its stdout and exit code through. The
  `budget` CLI v1 contract stays as it is.
- [ ] Setup says to set `LOOMWRIGHT_BUDGET_CMD` to that executable; Orca's own launched sessions get
  it from `src/child-env.ts`.
- [ ] BUDGET.md "The `budget` CLI" drops the paragraph on how Loomwright finds this checkout, and
  says Loomwright calls the command its owner names.

### S4 — One setup for Orca projects that use Loomwright

**As the** owner,
**I want** one place that lists what to set for Loomwright on my Orca projects,
**so that** the release that changes Loomwright's defaults changes nothing in how my bots behave.

- [ ] README "Loomwright" setup lists `LOOMWRIGHT_CLAIM_OWNERS` (the owners whose repos use the claim,
  for the owner `vikashruhilgit`), `LOOMWRIGHT_CLAIM_TRUSTED_BOTS` (for example
  `loomwright-studio-b92b3c[bot]` when Studio drives the same repos), `LOOMWRIGHT_CLAIM_ON_PARK`
  and `LOOMWRIGHT_BUDGET_CMD`, and where each is set: the shell or launchd env Loomwright runs in,
  and `src/child-env.ts` for sessions Orca starts.
- [ ] `src/child-env.ts` passes those four names on to the sessions and bots Orca starts, with tests.

## Decisions

- 2026-12-04: "Lw is not orca specific plugin". Loomwright owns the claim and the budget; Orca
  plugs in through Loomwright's settings.
- 2026-12-04: "yes write it but within its repo". This requirement lives here.

## Non-goals

- Changing the marker format, the lease, the holder rule, the handover's no-gap order, or the
  `budget` CLI's v1 shapes.
- Changing the claim-guard hook's own scope default (`LOOMWRIGHT_CLAIM_OWNERS`, default
  `vikashruhilgit` in the hook). That is Orca's policy for the owner's sessions, separate from
  Loomwright's opt-in default.

## Validation (must pass before merge)

1. **Static — the repo's tests:** the claim, guard, claim-step, handoff-step, budget and child-env
   suites, with every leg named above.
2. **Running system — a parked Loomwright PR on an Orca project:** with the four settings in place
   and Loomwright's generic release installed, a gate park on a studio-sandbox PR ends with
   `pr-merge` holding the claim and the handoff received, as in HANDOFF.md "Verified live".

## Depends on

Loomwright's generic-claim release (vikashruhilgit/loomwright, set `generic-claim-budget`), merged
and installed.
