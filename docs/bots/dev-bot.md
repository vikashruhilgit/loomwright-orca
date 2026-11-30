# Dev bots: the loomwright-handoff skill

Any project's dev bot (`lw-dev`, `studio-dev`, a future `<project>-dev`) hands its ready PRs to the
shared `pr-merge` bot and closes out when it answers, with the
[`loomwright-handoff`](../skills/loomwright-handoff/SKILL.md) skill. The contract is
[HANDOFF.md](../HANDOFF.md); the skill is the dev bot's half of it as exact commands.

## Give a bot the skill

An Orca bot's own skills live in its home, at `~/.orca/bots/<bot>/skills/<name>/SKILL.md`; Orca
links each one for every agent the bot runs on when a chat starts (Orca's bot instructions: "Your
own skills go in skills/<name>/SKILL.md in your home, never in .claude/skills"). So:

```sh
bash <checkout>/skills/loomwright-handoff/install.sh <bot>            # writes that one file
bash <checkout>/skills/loomwright-handoff/install.sh <bot> --dry-run  # prints it instead
```

`<checkout>` is a loomwright-orca checkout that stays put; the installer fills its path and the bot
name into the skill, so every command in it is exact. It refuses a bot without a home
(`bot.json`) and `pr-merge`. It takes effect from the bot's next chat.

Nothing in this repo installs it for a bot. The owner (or Tony) sends the bot this, and the bot
runs it in its own home:

> Install the loomwright-handoff skill: run `bash <checkout>/skills/loomwright-handoff/install.sh <bot>`
> (<checkout> is a loomwright-orca checkout that stays put), then follow it for every PR you open on
> <owner/repo>: take the claim when you open it, hand it to pr-merge with handoff-step.js when it is
> ready, and close out with reply-step.js when pr-merge answers.

The Projects panel shows that text, filled in, after a project is saved (and, for a project with no
dev bot yet, the `orca bot create --offer` line to run from a bot's chat first).

## Or: a SOUL snippet

For a bot that should carry it in its SOUL instead (the owner edits SOUL.md; a bot changes it only
when asked):

```markdown
## Merging my PRs

I never merge my own PRs; the shared pr-merge bot does. My claim holder id is my bot name, and I
prefix every PR write with `LOOMWRIGHT_CLAIM_HOLDER=<bot>`.

- Opening a PR: `LOOMWRIGHT_CLAIM_HOLDER=<bot> node <checkout>/cli/lib/cli/src/claim-step.js take --repo <o/r> --pr <n>`.
- Ready (checks green): `LOOMWRIGHT_CLAIM_HOLDER=<bot> node <checkout>/cli/lib/cli/src/handoff-step.js --repo <o/r> --pr <n> --project <project> --dev-bot <bot> --round 1`.
  Not `"ok": true`: do what its `reason` says; the claim is mine again whenever the send failed.
- pr-merge's reply: save it to a file, run
  `node <checkout>/cli/lib/cli/src/reply-step.js --body-file <file> --repo <o/r> --pr <n> --dev-bot <bot> --round <r> --item <item>`
  and do its `steps`; with `"verified": false`, tell my owner instead.
```

## What the commands do

| Command | Writes | Exit |
| --- | --- | --- |
| `handoff-step.js` | the claim markers (hand over; hand back on failure), the `orca orchestration send`, and one line in the plugin's handoff log ([WORK.md](../WORK.md)) | 0 handed off, 1 refused (the PR is still claimed; `holder` says by whom; `not-accepting`: pr-merge is not switched on, the claim never moved), 2 bad arguments / GitHub read failed |
| `reply-step.js` | nothing on GitHub: it reads the PR and the claim, prints the steps; one line in the plugin's handoff log ([WORK.md](../WORK.md)) | 0 verified, 1 GitHub disagrees (do not close out), 2 not a reply / read failed |

## Limits, stated plainly

- The plugin cannot learn where its checkout is, so the panel's text keeps `<checkout>` for the
  owner to fill in.
- A plugin cannot create or change bots. The panel prints text to send; bots are created only by
  the owner pressing Create bot on an `orca bot create --offer` card in a bot's chat.
- reply-step trusts GitHub, not the message: a `merged` reply GitHub does not confirm is not closed
  out. It cannot tell who sent the message; Orca's mail carries that.
