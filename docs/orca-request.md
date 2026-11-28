# Draft issue for stablyai/orca (not filed)

> Draft for the repo owner to file or drop. Nothing here has been sent to Orca.

---

**Title:** Plugin hooks (`agent.tool.before`/`after`) never fire for chat / structured agent sessions

### Summary

A plugin that lists `agent.tool.before` can refuse a Claude Code agent's tool call in an Orca
**terminal**. The same plugin sees nothing from a Claude Code agent in an Orca **chat /
structured session**: orchestration workers, bots, and the chat pane. The cause is that
`ORCA_STRUCTURED_SESSION=1` sessions are started without the hook-bridge environment. Orca's
own `PreToolUse` bridge in `~/.claude/settings.json` does run in those sessions, but it exits
with `{}` before it reaches Orca.

Any plugin that guards agents is affected: policy, audit, PR locking. In our case
([loomwright-orca](https://github.com/vikashruhilgit/loomwright-orca)), a guard that keeps agents
off PRs another automation holds works for terminal agents but not for Orca bots. Bots are the
main case it exists for.

### Versions

Orca 1.4.277 (macOS, arm64). Claude Code 2.1.332. Plugin API 1, `execution: trusted-worker`.

### Minimal repro

1. Write a plugin that only logs:

   ```json
   {
     "manifestVersion": 2, "id": "hook-probe", "name": "Hook probe", "version": "0.0.1",
     "engines": { "orca": ">=1.4.248" }, "execution": "trusted-worker", "pluginApi": 1,
     "main": "src/worker.ts",
     "contributes": {
       "hooks": [
         { "event": "agent.tool.before" }, { "event": "agent.tool.after" },
         { "event": "terminal.send" }, { "event": "agent.prompt.before" }, { "event": "agent.launch.before" }
       ],
       "events": [{ "on": "agent.status.changed" }]
     },
     "capabilities": [{ "kind": "agent:read" }]
   }
   ```

   ```ts
   // src/worker.ts
   import type { OrcaWorkerApi } from 'orca/worker'
   const cut = (v: unknown) => JSON.stringify(v).slice(0, 400)
   export default function activate(orca: OrcaWorkerApi): void {
     for (const h of ['agent.tool.before', 'agent.tool.after', 'terminal.send', 'agent.prompt.before', 'agent.launch.before'] as const) {
       orca.hooks.on(h as 'agent.tool.before', (event: unknown) => { orca.log(`HOOK ${h} ${cut(event)}`); return undefined })
     }
     orca.events.on('agent.status.changed', (e: unknown) => orca.log(`EVENT agent.status.changed ${cut(e)}`))
   }
   ```

2. Load it: `orca plugin dev load <dir> --approve <fingerprint>`.
3. **Structured session:** in a Claude chat / orchestration worker for any worktree, have the
   agent run `echo structured-probe-marker` with the Bash tool.
4. **Control:** in a terminal of the same worktree, run
   `claude -p --model haiku 'Run exactly this bash command and nothing else: echo terminal-probe-marker' --allowedTools 'Bash(echo:*)'`.
5. Run `orca plugin logs local.hook-probe`.

### Expected

Both sessions log `HOOK agent.tool.before` and `HOOK agent.tool.after` for their `echo`.

### Actual

In the log below, home directories are shortened to `~` and ids are kept.

- **Structured session:** only the observe-only `agent.status.changed` events, with no tool or
  command in them. No `agent.tool.before`, no `agent.tool.after`.

  ```
  EVENT agent.status.changed {"workspaceId":"4ef426ca-…::~/orca/workspaces/loomwright-orca/killifish","workspaceListId":"identity:wt2:local:5b34bca0-…","paneKey":"structured-agent-session-3a5d8a53-…:780ce352-…","state":"working",…}
  ```

- **Terminal (control):** the full chain fires.

  ```
  HOOK terminal.send {"terminalId":"term_286dffb4-…","text":"claude -p --model haiku '…echo terminal-probe-marker' --allowedTools 'Bash(echo:*)'","enter":true,"inputKind":"driving"}
  HOOK agent.tool.before {"agent":"claude","workspaceId":"4ef426ca-…::~/orca/workspaces/loomwright-orca/killifish","terminalId":"term_286dffb4-…","tool":"Bash","input":{"command":"echo terminal-probe-marker",…},"callId":"toolu_01JNec86…"}
  HOOK agent.tool.after  {"agent":"claude",…,"tool":"Bash",…,"output":{"stdout":"terminal-probe-marker",…}}
  ```

### Why: the bridge exits before it reaches Orca

- **Orca's hook does run in structured sessions.** Orca installs `PreToolUse`, `PostToolUse` and
  other hooks in `~/.claude/settings.json`, which call `~/.orca/agent-hooks/claude-hook.sh`.
  Structured sessions load user settings (`--setting-sources=user,project,local`). The structured
  session's transcript records a `PreToolUse:Bash` hook run for each Bash call (24 of them in
  the probe session).
- **The bridge exits early.** Both the settings command and `claude-hook.sh` stop with `{}` unless
  `ORCA_PANE_KEY` (or `ORCA_AGENT_PANE`) is set, and unless `ORCA_AGENT_HOOK_PORT` and
  `ORCA_AGENT_HOOK_TOKEN` are set after `ORCA_AGENT_HOOK_ENDPOINT` is sourced.
- **Structured sessions have none of these variables.** All 4 structured Claude processes running
  at the time (`ps eww`) had `ORCA_STRUCTURED_SESSION=1` and none of `ORCA_PANE_KEY`,
  `ORCA_AGENT_HOOK_PORT`, `ORCA_AGENT_HOOK_TOKEN` or `ORCA_AGENT_HOOK_ENDPOINT`. Terminal agents
  have them.
- **Permission prompts are not a way in either.** Structured sessions are started as
  `orca-provider-exec … claude --output-format stream-json --input-format stream-json
  --permission-prompt-tool=stdio --dangerously-skip-permissions …`. With
  `--dangerously-skip-permissions`, Claude Code sends no `can_use_tool` requests over stdio, so
  Orca has no point at which it could ask a plugin.
- **The typings already say so.** `agent.tool.before` is documented as "An agent in an Orca
  terminal is about to run a tool", so this may be a known scope limit rather than a bug. Either
  way, the gap is not documented for plugin authors, and bots are where guards matter most.

### Ask (either would do)

1. **Give structured sessions the hook-bridge environment:** `ORCA_PANE_KEY` (the
   `structured-agent-session-<id>:<id>` key `agent.status.changed` already uses),
   `ORCA_AGENT_HOOK_ENDPOINT`/`PORT`/`TOKEN`, `ORCA_WORKTREE_ID` and `ORCA_TAB_ID`. Then the
   existing bridge would carry their `PreToolUse` calls to `agent.tool.before`, unchanged. We
   checked that Claude Code honours a `PreToolUse` `permissionDecision: "deny"` under
   `--dangerously-skip-permissions`, so deny would work in these sessions as it does in
   terminals.
2. **Or route their tool calls through `agent.tool.before` in the provider:** for example, answer
   `can_use_tool` over the stdio permission tool, run the plugin hook chain there, and drop
   `--dangerously-skip-permissions` in favour of an allow-by-default answer.

In both cases the event would need a way to tell the session apart when there is no terminal.
`terminalId` would be absent, so something like `sessionId` or `paneKey`, as
`agent.status.changed` already carries, would do. `workspaceId` should be the same
`<repoId>::<path>` form that terminal agents get.

### Workaround we use meanwhile

We ship a Claude Code `PreToolUse` command hook (`hooks/claim-guard` in loomwright-orca),
installed per user, that reads GitHub itself. It works in every session, but it duplicates
what the plugin does and needs a change to each user's settings.
