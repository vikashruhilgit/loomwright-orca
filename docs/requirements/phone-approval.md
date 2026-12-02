# Requirement: phone-approvable project setup

Status: **built** (options C and B; the contract is [PHONE-APPROVAL.md](../PHONE-APPROVAL.md)). The
open questions were answered by the owner through Tony on 2026-12-01: no budget overrides; any bot
or Tony may propose; **no device is pinned until the owner pins one** (the seen devices are offered
in the panel); 24 h expiry. What Orca would need to add is tracked in
[loomwright-orca#28](https://github.com/vikashruhilgit/loomwright-orca/issues/28). S5 (studio-sandbox)
is a live step after merge. Follow-up (2026-12-02, item 58): the owner's devices frozen as seen
before the merge are trusted automatically, untrustable at the desk; the one-time phone pin
(PR #30) is removed ([PHONE-APPROVAL.md](../PHONE-APPROVAL.md#3-trusted-devices)).

Written 2026-12-01 with Loomwright's `/product-owner`
(run as a dispatched worker, so the owner was not asked: the decisions it needs are under
[Open questions](#open-questions)). Investigation was read-only: Orca 1.4.277's plugin typings
(`orca plugin types`, into a scratch folder), `orca bot item --help`, `orca pair --help`,
`orca agent-context --json`, and Tony's items #14, #15, #31, #47, #51, #52 (`orca bot item show --json`).

## Problem

The owner is often away from the Mac. Every project-settings write today is an owner click in the
**Projects** panel (panel → `plugin.request` → worker), and the guard keeps agents from writing the
store or calling those requests ([GUARD.md](../GUARD.md) rule 3). So a setup that only needs a "yes"
waits for the Mac. Now: studio-sandbox is not a project, so pr-merge's test PR
([studio-sandbox#47](https://github.com/vikashruhilgit/studio-sandbox/pull/47)) cannot merge (Tony #51).

**Success:** a bot (or Tony) proposes a project's settings. The owner sees the exact diff as an
Orca item set to **Needs you**, answers **Approve** on the phone, and the settings are written.
No agent writes them, before or after the answer.

## The trust question: how the plugin knows the owner approved

An item answer reaches a **bot** as item mail. If that bot then saved the settings, an agent would be
writing them, which is what the guard forbids. So the plugin worker must see the owner's answer
itself, with no bot in between.

### What exists (evidence)

| Question | Finding |
| --- | --- |
| Can a plugin create, read or subscribe to items or approvals? | **No.** The host API (`orca-host` `HostMethods`) has no item, approval, inbox or mail method. Worker events are `workspace.*`, `agent.status.changed`, `editor.typography.changed` only. |
| Can a plugin reach the phone? | **No.** `notifications.show` is a desktop notification. Panels run only on the desktop: `orca` `env.client` is typed `'desktop'`. `statusBar.update`, `shell.openExternal`, `files.saveAs` say "desktop app only". |
| Does an item answer say who answered? | **Yes, stamped by Orca.** Every item event has `actor`: `{kind:"owner", device:"<uuid>"}` or `{kind:"bot", botId, chatId}`. A Needs-you question is the bot's `commented` event carrying `data.ask: {context, questions:[{prompt, options:[{label}]}]}` (#51 e969). The owner's answer is a `commented` event with `data.answers: <that event id>` and text `<prompt> → <reply>` per question, followed by `status needs_you → in_progress` with `cause:"answer"` (#51 e971-e980). Across the six items, the 18 owner events come from two devices (`b3d08790…` and `4766fc77…`, the second used on 2026-11-30 while the owner was away from the Mac). There are 142 bot events, and none has kind `owner`. |
| Can the worker read items without a bot? | **Probably.** The worker already runs the `orca` CLI (`src/orca-cli.ts`: `orca bot list --json`). `orca bot item list --bot <b> --json` and `item show <n> --json` worked outside a bot chat (this worker). That they work from the plugin host's environment is **unverified** (AC 3). |
| Can an agent make an owner-kind event? | **Not through any CLI command found.** Every `orca bot item` command acts as the bot. **Two paths go around this:** (1) items live in `<Orca data>/bot-items.sqlite`, a file the same macOS user can write and that the guard does not list today; (2) `orca pair --mobile` from any terminal mints a pairing offer ("Paired clients and phones can't create offers through Orca, but anything with a terminal here can"), and a client paired that way would answer as `owner` with a **new** device id. |

### Options

| # | Channel | Trust | Verdict |
| --- | --- | --- | --- |
| A | The bot receives the answer and saves the settings | An agent writes the settings, so a bot can apply without asking | **Rejected** (the rule we keep) |
| B | A pending-proposals list with **Approve** in the Projects panel | The click path we have today; agents are refused `plugin dev request` | Owner-only, but **desktop-only** (`env.client: 'desktop'`). Kept as the desk path. |
| C | **The worker reads the item's events itself** and applies only on an `owner` answer from a pinned device that names the proposal's hash | Orca stamps `actor`. No bot is in the write path. A bot can propose and ask, but cannot answer as the owner. | **Chosen** |
| D | A one-time code the owner types into the item | The code has to reach the phone through something the bot cannot read. The only owner-only outputs (`notifications.show`, the panel) are desktop-only. | Rejected: no phone channel |
| E | Approve on GitHub (review or comment), checked by author login | Agents use `gh` with the owner's token | Rejected: an agent can forge it |

**Chosen: C, with B for when the owner is at the desk.** The proposal is untrusted input. The only
trusted fact is an Orca-stamped `owner` answer. The worker checks that answer in four ways:
- it comes from a **pinned device**;
- it **names the hash** of the exact settings it approves;
- it answers the **latest question** on the item;
- it is **fresh**.

**The honest limit, stated plainly.** No Orca channel exists that an agent with a shell, running as
the same macOS user, cannot forge in principle. It can write `bot-items.sqlite` directly, or pair a
new client with `orca pair`. This is the same limit as the store today: the guard matches command
text, so it is best-effort ([GUARD.md](../GUARD.md#limits-stated-plainly)). C narrows both paths:
- the guard refuses `bot-items.sqlite` writes and `orca pair` / `orca serve reset-identity` from
  agents (S3);
- a client paired that way has a device id the owner never pinned, so the worker refuses its answers.

**What Orca would need to add** (tracked in [loomwright-orca#28](https://github.com/vikashruhilgit/loomwright-orca/issues/28), not yet filed with Orca; out of scope here):
1. a plugin host read of items or approvals, plus an event like `item.answered` that delivers the
   Orca-authenticated actor straight to the worker;
2. a plugin-owned approval card that shows on Orca Mobile, whose answer only the owner can give;
3. panels on the mobile client;
4. pairing offers that need the owner's confirmation, not "anything with a terminal".

## Stories

### S1: Propose (MVP)

**As** a bot or Tony, **I want** to propose a project's settings as an owner question, **so that**
the owner can say yes from the phone.

- [ ] A plugin CLI `propose` (read-only on the store) takes the proposed fields and prints the item
  text:
  - a header naming the repo;
  - a **diff against the stored project**: each changed field as `field: old → new`, with "new
    project" when none exists;
  - a fenced `loomwright-proposal v1` block holding canonical JSON:
    `{repo, after, beforeHash, createdAt, expiresAt}`;
  - the proposal hash: sha256 of that canonical JSON, first 12 hex digits.

  The bot asks it on an item with `--status needs-you --comment <that text>`, one
  `--ask "Apply this project setup?"`, and `--option "Approve <hash>" --option "Reject"`. The
  proposal then lives in that question event, which is append-only, not in the item's editable
  description.
- [ ] The fields a proposal can carry are the [PROJECTS.md](../PROJECTS.md) fields the panel saves
  (`repo`, `baseBranch`, `mergeRule`, `mergeMethod`, `deleteBranch`, `requiredChecks`,
  `loomwright`, `devBot`, `askVia`, `mergers`, `askBeforePush`), plus the **bots that accept PR
  handoffs** (`handoff:acceptingReceivers`, [HANDOFF.md](../HANDOFF.md#receiver-readiness)).
  Any other field is refused at `propose`.
- [ ] **One proposal per project.** A newer proposal for the same repo supersedes the older one.
  The older one becomes void and is logged as `superseded`.
- [ ] **Expiry:** 24 h from `createdAt` by default. An answer after `expiresAt` does nothing and is
  logged as `expired`.

### S2: The worker applies on the owner's answer (MVP)

**As** the owner, **I want** my phone answer to be what writes the settings, **so that** no agent can.

- [ ] On its refresh timer, the worker reads open items of the bots that may propose, each through
  the `orca` CLI. Items with a `loomwright-proposal v1` block are proposals.
- [ ] It applies **only when all of these hold**:
  - the answering `commented` event has `actor.kind == "owner"`;
  - that event's `actor.device` is pinned;
  - its `data.answers` names the proposal's question event, and that event is the item's latest
    question;
  - its reply to the one question is exactly `Approve <hash>`;
  - `<hash>` matches the canonical JSON in that question event's `data.ask.context`;
  - that context equals what `propose` renders from the JSON, byte for byte, so the diff shown
    cannot differ from what is applied;
  - `beforeHash` still matches the stored project (otherwise the proposal is `stale`);
  - the proposal has not expired and is not superseded.
- [ ] **It applies through the same save path as the panel.** That includes the GitHub checks at
  save (repo, base branch, merge method, protection → `effectiveRule`). A save refused there is
  logged as `refused: <reason>`, and nothing is written.
- [ ] **`Reject`** from the owner writes nothing and is logged as `rejected`. A bot's answer, an
  answer from an unpinned device, or any other text writes nothing and is logged as
  `ignored: <why>`. The item is left for the bot to close.
- [ ] **Each proposal is applied at most once.** The applied proposal's hash is recorded in the
  store, so the same answer, read again, does nothing.

### S3: Pinned devices and guard additions (MVP)

- [ ] **The trusted device list is stored in the plugin store**, where agents cannot write.
  - On the worker's first start with this feature, it is **seeded** from the owner devices already
    in item history: owner events dated before that start.
  - After that, a device is added only by an owner click in the Projects panel, which lists every
    owner device seen and when it was last seen.
  - Removing a device is also a panel click.
- [ ] **The guard also refuses** (rule 3, [GUARD.md](../GUARD.md#settings-files-rule-3)):
  - writes to `<Orca data>/bot-items.sqlite*`;
  - `orca pair` and `orca serve reset-identity` from agents.

### S4: Audit log and panel (MVP)

- [ ] The worker appends one JSON line per outcome to `<store>/proposals.log`. The outcomes are
  `seen`, `applied`, `rejected`, `expired`, `superseded`, `stale`, `ignored`, and `refused`. Each
  line carries the time, the repo, the item number, the answer's event id, the actor and device,
  the hash, and the changed field names. Only the worker writes this log.
- [ ] The Projects panel lists pending proposals (diff, item number, expiry) with **Approve** and
  **Reject** (option B, the desk path), and shows the last 20 log lines.

### S5: First use: studio-sandbox (MVP)

- [ ] Tony proposes this setup:
  - `vikashruhilgit/studio-sandbox`, base `main`;
  - `mergeRule` as Tony recommends;
  - pr-merge switched on as an accepting receiver.

  The owner approves from the phone, and the worker applies it. Then the dev bot's
  `claim-step receiver --to pr-merge` answers accepting, the handoff of studio-sandbox#47 proceeds,
  and pr-merge merges it under the stored rule.

## Non-goals

- Bots or agents writing settings, store files or the accepting-receivers key directly. That stays
  forbidden.
- Slack or GitHub as approval channels.
- Changing Orca or Loomwright. Orca's part is the list above.
- Removing a project from the phone (desk only, for now).

## Open questions

1. **Budget overrides.** Per-project budget overrides do not exist. The budget settings are global
   Orca plugin settings ([BUDGET.md](../BUDGET.md)). Should proposals also carry those, which the
   worker can write with `settings:own`? Or should per-project overrides be designed first? This
   requirement leaves them out until the owner decides.
2. **Who may propose.** Any bot, or a list set in the panel (default: Tony and each project's
   `devBot`)?
3. **Seeding the pinned devices from history.** This lets the first use work from the phone. The
   cost: any device that answered as owner before the feature started is trusted. Do the two seen
   devices (`b3d08790…`, `4766fc77…`) match the owner's Mac and phone?
4. **Expiry default:** is 24 h right?

## Validation (must pass before merge)

1. **Static: the repo's CI** (`.github/workflows`): unit tests for the S2 decision covering every
   outcome in S4, the hash, the render-equality check, and the new guard refusals in S3.
2. **Running system: the worker reads an item from the plugin host.** `orca bot item show --json`,
   run from the plugin host's environment (`hostChildEnv`), returns events with `actor`.
3. **Running system: S5 end to end.** A phone `Approve <hash>` on Tony's studio-sandbox proposal
   writes the project and the receiver switch, adds an `applied` log line, and pr-merge merges #47.
   A bot answering `Approve <hash>` on a copy of that item writes nothing and is logged `ignored`.

## Touches

src
cli/src
hooks/claim-guard
docs/PROJECTS.md
docs/GUARD.md
docs/HANDOFF.md
