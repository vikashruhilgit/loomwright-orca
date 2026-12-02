# Phone approval of project setup

A bot (or Tony) proposes a project's settings. The owner sees the exact diff as an Orca item set
to **Needs you**, and answers **Approve &lt;hash&gt;** on the phone. Then the plugin worker writes
the settings itself. No agent writes them, before or after the answer. The owner can also approve
or reject at the desk, in the **Projects** panel.

The requirement, the trust analysis and the options weighed are in
[requirements/phone-approval.md](requirements/phone-approval.md). What Orca would need to add, so
that this is unforgeable rather than guarded, is tracked in
[loomwright-orca#28](https://github.com/vikashruhilgit/loomwright-orca/issues/28).

| File | What it does |
| --- | --- |
| `src/proposal.ts` | The format (canonical JSON, the hash, the item text) and the one decision: item events + store + pinned devices + clock → outcomes. Pure. |
| `src/proposals-worker.ts` | The worker side: reads items through the `orca` CLI on a timer, applies through the panel's save path, writes `proposals.log`, and handles `proposals.list` / `proposals.decide` / `proposals.pin`. |
| `cli/src/propose.ts` | `propose`: proposed fields → the item text. Read-only. |
| `src/pin-request.ts` | The one-time phone pin: the request format, the frozen list, and its decision. Pure. |
| `cli/src/pin-request.ts` | `pin-request`: the item text for the phone pin request. Read-only. |

## Owner decisions (2026-12-01, through Tony)

1. **No budget overrides** in a proposal. None exist per project; the budget settings stay global.
2. **Any bot, or Tony, may propose.** A proposal alone changes nothing.
3. **Device pinning waits on the owner.** The mechanism and the panel are built, but **nothing is
   pinned**. With no pinned device, no item answer is applied (fail closed), and the panel says
   "no pinned devices: approve in the panel or pin a device". The owner devices seen in item
   history are listed as "seen as owner, not pinned", to pin with a click.
4. **Expiry: 24 h** after the proposal is made.

## 1. Propose (a bot or Tony)

```sh
node <checkout>/cli/lib/cli/src/propose.js --repo vikashruhilgit/studio-sandbox \
  --fields '{"baseBranch":"main","mergeRule":"auto-when-green","acceptingReceivers":{"pr-merge":true}}' \
  > /tmp/proposal.txt
```

`--fields` (or `--fields-file <path|->`) takes the [PROJECTS.md](PROJECTS.md#what-is-stored) fields
the panel saves: `baseBranch`, `mergeRule`, `mergeMethod`, `deleteBranch`, `requiredChecks`,
`loomwright`, `devBot`, `askVia`, `mergers`, `askBeforePush`. It also takes `acceptingReceivers`,
the [bots that accept PR handoffs](HANDOFF.md#receiver-readiness), as `{"<bot>": true|false}`.
Any other field is refused. So are a value the panel would refuse and a proposal that changes
nothing. For an existing project only the fields given change; a new project needs `baseBranch`
and `mergeRule`. `--json` prints the hash, the proposal, the question and the command instead.
Exit 0 with the text, 2 when refused.

The text is the item comment. It has:

- a header naming the repo, with "(new project)" when none is stored;
- the diff against the stored project: one `field: old → new` line per changed field;
- the expiry, 24 h after it was made;
- a fenced `loomwright-proposal v1` block holding the canonical JSON
  `{repo, after, beforeHash, createdAt, expiresAt}`, with keys sorted and no whitespace.
  `beforeHash` is the hash of the stored state it changes from: the project's fields and the
  named bots' switches;
- `Hash: <sha256 of that JSON, first 12 hex digits>`.

Then the bot asks the owner, on an item, with exactly one question and two options:

```sh
orca bot item set <item> --status needs-you --comment-file /tmp/proposal.txt \
  --ask "Apply this project setup?" --option "Approve <hash>" --option "Reject"
```

The proposal lives in that question event, which is append-only, not in the item's editable
description.

## 2. The worker applies on the owner's answer

Every 60 s the worker runs `orca bot list --json`, then `orca bot item list --bot <b> --all --limit
50 --json` for each bot. That covers open items and those just closed. It runs `orca bot item show
<n> --json` only for items whose last event changed. Each question carrying a
`loomwright-proposal v1` block is a proposal. The worker applies one **only when all of these hold**:

| Check | Else |
| --- | --- |
| The proposal block is canonical JSON with exactly the five keys, valid fields, and `expiresAt` within 72 h of `createdAt`. The question is `Apply this project setup?` with options `Approve <hash>` and `Reject`. `createdAt` is not more than 10 min after Orca's time on the question. | `ignored: <why>` |
| It is the newest proposal for that repo, by Orca's time on the question. | `superseded` |
| The answering `commented` event has `actor.kind == "owner"` (Orca stamps it). | `ignored: answered by bot …` |
| Its `data.answers` names the proposal's question. | `ignored: not an answer …` |
| Its `actor.device` is pinned. | `ignored: no pinned devices: …` or `ignored: device … is not pinned` |
| The proposal's question is the item's latest question. | `ignored: answers eN, but the item's latest question is eM` |
| The reply is exactly `Reject` … | `rejected` (nothing written) |
| … or exactly `Approve <hash>`, where the hash is the one computed from the block. | `ignored: the reply is not …` |
| It is not past `expiresAt`. | `expired` |
| `beforeHash` still matches the stored state. | `stale` |
| The context equals what `propose` renders from the JSON, byte for byte apart from trailing whitespace. So the diff shown is what is applied. | `ignored: the item text differs …` |
| The save passes the panel's GitHub checks: repo, base branch, merge method, protection → `effectiveRule`. | `refused: <reason>`, and nothing is written |

Then it saves through **the same `saveProject` as the panel's Save**, followed by the receivers
switch for each named bot. That is `applied`.

Each proposal is decided **at most once**. Its hash is recorded in storage (`phone:closed`) before
anything is written, so the same answer read again does nothing, and a crash part-way never
applies it twice. An ignored answer stays ignored, even after its device is pinned later. The item
is left for the bot to close.

## 3. Pinned devices

Pinned devices are kept in the plugin's storage (`phone:pinnedDevices`), which agents may not
write ([GUARD.md](GUARD.md#settings-files-rule-3)). Only the panel's **Pin** / **Unpin** click
changes them (`proposals.pin`, refused to agents).

Besides the panel there is exactly one other way to pin, once: [the first device from the
phone](#3a-the-first-device-from-the-phone).

On its first start the worker reads up to 4 pages of 100 items per bot, at most 300 item reads,
for owner devices. Each device it finds is stored as seen (`phone:seenDevices`), with the last time
it answered. **Nothing is pinned by that.** The two devices in history on 2026-12-01 were
`b3d08790…` and `4766fc77…` (the second answered while the owner was away from the Mac). The panel
lists both as "seen as owner, not pinned".

## 3a. The first device from the phone

Pinning is a panel click, and the owner may be away from the Mac when the first proposal arrives.
So, **while no device is pinned**, a bot or Tony may ask on an item "Pin this device for
Loomwright approvals?", and the owner pins the device they answer from by answering "Pin
&lt;code&gt;" on it. It works once. As soon as any device is pinned, by phone or at the desk, the
path is closed for good (`phone:bootstrapPin`). From then on, further pins and every unpin are
desk-only, in the panel. Unpinning everything does not reopen it.

### Why this is as safe as an approval

Phone approvals already trust Orca's actor stamp `{kind: owner, device}` on an answer. An agent
could forge one in two ways:

- **(a) Write Orca's items database** (`bot-items.sqlite`). The guard refuses it, but it matches
  command text ([GUARD.md](GUARD.md#settings-files-rule-3)). This path defeats an approval exactly
  as much as it defeats a pin: a forged owner answer from a pinned device approves any proposal.
- **(b) Pair a new client** (`orca pair`), which answers as the owner. The guard refuses it too.
  A new pairing gets a new device id.

The bootstrap pin accepts only devices on a **frozen list**: owner devices with owner-kind events
that Orca dated **before 2026-12-01T03:46:09Z**, when PR #29 (phone approval, `cbe051c`) merged.
Before that moment nothing trusted a device id, so nothing had a reason to forge one. A device
paired later is never on the list, so (b) is blocked outright. (a) is no weaker than for an
approval. So a bootstrap pin trusts exactly what an approval trusts, not less.

### The frozen list

On the first round after this ships, the worker reads item history at the same depth as the
first-start scan (4 pages of 100 per bot, at most 300 item reads). From that history it takes
each device of an owner-kind event Orca dated before the cutoff. It adds each seen device whose last
answer is before the cutoff. It stores the result once in `phone:bootstrapDevices` `{devices,
cutoff, frozenAt}`. It is **never rebuilt and never grown**: a device seen later does not join
it, and the cutoff is fixed in code (`FREEZE_CUTOFF`). An event with no time does not count. On
2026-12-01 the history held two owner devices, `b3d08790…` and `4766fc77…`, both before the cutoff.
The list lives in the plugin's `storage.json`, which agents may not write
([GUARD.md](GUARD.md#settings-files-rule-3)).

### Ask (a bot or Tony)

```sh
node <checkout>/cli/lib/cli/src/pin-request.js > /tmp/pin.txt                     # any frozen device
node <checkout>/cli/lib/cli/src/pin-request.js --device 4766fc77-… > /tmp/pin.txt  # only that one
orca bot item set <item> --status needs-you --comment-file /tmp/pin.txt \
  --ask "Pin this device for Loomwright approvals?" --option "Pin <code>" --option "Cancel"
```

`pin-request` prints the item text: what answering does, the expiry (24 h), a fenced
`loomwright-pin-request v1` block holding the canonical JSON `{createdAt, device?, expiresAt,
nonce}`, and `Code: <sha256 of that JSON, first 12 hex digits>`. The random `nonce` makes each
request's code new. `--json` prints the code, the request, the question and the command
instead. It reads `storage.json` only to refuse early: when a device is pinned or the path is
closed, when the frozen list is built and empty, or when `--device` is not on it. Exit 0 with
the text, 2 when refused. It writes nothing.

### The worker pins only when all of these hold

| Check | Else |
| --- | --- |
| No device is pinned and the path was never closed. | `refused: a device is pinned: …` (every open request) |
| The block is canonical JSON with those keys, a 16-hex nonce, `expiresAt` within 24 h of `createdAt`. The question is `Pin this device for Loomwright approvals?` with options `Pin <code>` and `Cancel`. `createdAt` is not more than 10 min after Orca's time on the question. | `ignored: <why>` |
| The answer is owner-kind (Orca's stamp). | `ignored: answered by bot …` |
| Its `data.answers` names the request's question, and that question is the item's latest. | `ignored: …latest question is eM` |
| The reply is exactly `Cancel` … | `rejected` (nothing pinned) |
| … or exactly `Pin <code>`, the code computed from the block. | `ignored: the reply is not …` |
| It is not past `expiresAt`. | `expired` |
| The answer carries a device id, and it is the request's `device` when one is named. | `ignored: … a device pins only itself` |
| The frozen list is built, and the answering device is on it. | `ignored: device … is not on the frozen list …` |
| The context equals what `pin-request` renders, byte for byte apart from trailing whitespace. | `ignored: the item text differs …` |

Then it pins **that device only**, never the other frozen one. That one pins at the desk; it
cannot use the phone path, which is now closed. Order matters for a crash: the worker first
marks the path closed for good, then closes the code, then writes the pin. A crash part-way
leaves nothing pinned and the path closed, so the owner pins at the desk. It never leaves a
second phone pin. A closed code is never looked at again, so a replayed answer does nothing,
even on a copy of the request on another item. If two open requests are answered in the same
round, the earlier question wins and the rest are refused. An ignored answer stays ignored.

The panel lists frozen devices as "on the frozen list". It shows one line for the phone pin:
open (with the frozen devices and any request asked), closed, or **"Pinned by phone from
&lt;device&gt; at &lt;time&gt; (item #n)"**. A device pinned this way says "pinned by phone". The
audit log gets `seen`, `pinned`, `rejected`, `expired`, `ignored` and `refused` lines with
`"kind": "pin"`. Their `hash` is the code and their `repo` is empty.

## 4. Audit log and the panel

The worker appends one JSON line per outcome to `<store>/proposals.log`. The outcomes are `seen`,
`applied`, `rejected`, `expired`, `superseded`, `stale`, `ignored` and `refused`. Each line carries
`at`, the repo, the item number, the question and answer event ids, the actor (`kind`, `device`
or `botId`), the hash, the changed field names, and `why` where there is one. Each line is written
once. Only the worker writes the log, and the store folder is refused to agents.

The **Projects** panel's "Proposed setups (phone approval)" card shows:

- the "no pinned devices" warning;
- each pending proposal (repo, item, bot, expiry, `stale`, the diff), with **Approve &lt;hash&gt;**
  and **Reject**. This is the desk path; the log's actor is `owner-panel`. A stale proposal cannot
  be approved;
- the owner devices, pinned or seen, with **Pin** / **Unpin**;
- the last 20 log lines, and **Read items now**.

Requests: `proposals.list {refresh?}`, `proposals.decide {hash, approve}` (owner only),
`proposals.pin {device, pinned}` (owner only).

## Limits, stated plainly

- **This is guarded, not unforgeable.** An agent with a shell, as the same macOS user, could write
  `bot-items.sqlite` or pair a new client. The guard refuses both
  ([GUARD.md](GUARD.md#settings-files-rule-3)). It matches command text, so it is best-effort, like
  the rest of rule 3. A client paired anyway has a device id the owner never pinned, so its answers
  are ignored. Signed owner approvals from Orca would close this: #28.
- **The worker reads items through the `orca` CLI.** No plugin host API exists for items. The read
  was verified on 2026-12-01 under the plugin host's environment, reproduced: `env -i` with `PATH`,
  `HOME`, `TMPDIR`, `SSH_AUTH_SOCK`, `GIT_TERMINAL_PROMPT`, `ELECTRON_RUN_AS_NODE`, with and without
  `src/child-env.ts`. Both `item list` and `item show` returned events with `actor`, with no
  `ORCA_*` variables needed. It was **not** run inside the running plugin host itself: that needs a
  plugin loaded and approved in the owner's Orca.
- **An answer is picked up within about 60 s.** If the bot asks a new question on the same item
  before then, the answer no longer answers the latest question, and it is ignored.
- **Proposals can create or change a project, and switch receivers.** They cannot remove a project
  (desk only).
- **The phone pin is one-time and limited to the frozen list.** A device the owner starts using
  after 2026-12-01T03:46:09Z (a new phone, a re-paired client) can only be pinned at the desk.
  If the frozen list missed a device (history past the scan depth), it can only be pinned at
  the desk too. The list is never grown to fix that. The phone pin trusts Orca's actor stamp
  exactly as an approval does, so it is as forgeable as approvals are through (a), and no more.
