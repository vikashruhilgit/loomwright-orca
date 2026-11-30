// Adds or removes the claim-guard hook in a Claude Code settings object, idempotently. Pure: the
// install script reads and writes the file (and shows the diff); tests drive this directly.

/** Trailing shell comment that marks the hook entry as ours, so install can find and replace
 *  it (a moved checkout or another node) and uninstall can remove exactly it. */
export const TAG = '# loomwright-claim-guard'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type Obj = { [key: string]: Json }
type HookItem = { type?: Json; command?: Json; [key: string]: Json | undefined }
type Group = { matcher?: Json; hooks?: Json; [key: string]: Json | undefined }

function quote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`
}

export function hookCommand(node: string, script: string): string {
  return `${quote(node)} ${quote(script)} ${TAG}`
}

/** The tools the hook sees: Bash for PR writes and settings-store writes, the file tools for
 *  settings-store writes (src/settings-guard.ts). A regex, as Claude Code matches it. */
export const MATCHER = 'Bash|Write|Edit|MultiEdit|NotebookEdit'

/** Claude Code's per-hook timeout, in seconds: a few `gh api` reads on a cold cache. */
export const HOOK_TIMEOUT_SECONDS = 60

function isObj(value: Json | undefined): value is Obj {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isOurs(item: Json): boolean {
  return isObj(item) && typeof item.command === 'string' && item.command.trimEnd().endsWith(TAG)
}

/** A copy of `settings` without any of our hook entries, dropping groups and the PreToolUse
 *  list only when removing ours emptied them. */
export function removeHook(settings: Obj): Obj {
  const next = JSON.parse(JSON.stringify(settings)) as Obj
  const hooks = next.hooks
  if (!isObj(hooks) || !Array.isArray(hooks.PreToolUse)) return next
  const groups: Json[] = []
  for (const group of hooks.PreToolUse) {
    if (!isObj(group) || !Array.isArray((group as Group).hooks)) {
      groups.push(group)
      continue
    }
    const items = (group.hooks as Json[]).filter((item) => !isOurs(item))
    if (items.length === (group.hooks as Json[]).length) groups.push(group)
    else if (items.length > 0) groups.push({ ...group, hooks: items })
  }
  if (groups.length > 0) hooks.PreToolUse = groups
  else delete hooks.PreToolUse
  if (Object.keys(hooks).length === 0) delete next.hooks
  return next
}

/** `settings` with exactly one claim-guard entry running `command`: a `MATCHER` PreToolUse group of
 *  its own, appended after the hooks already there. Already installed as-is: unchanged. */
export function addHook(settings: Obj, command: string): Obj {
  const hasExactly = (() => {
    const hooks = settings.hooks
    if (!isObj(hooks) || !Array.isArray(hooks.PreToolUse)) return false
    const ours = hooks.PreToolUse.flatMap((group) =>
      isObj(group) && Array.isArray(group.hooks)
        ? group.hooks.filter(isOurs).map((item) => ({ group, item }))
        : []
    )
    return (
      ours.length === 1 &&
      ours[0].group.matcher === MATCHER &&
      isObj(ours[0].item) &&
      ours[0].item.command === command &&
      ours[0].item.timeout === HOOK_TIMEOUT_SECONDS
    )
  })()
  if (hasExactly) return JSON.parse(JSON.stringify(settings)) as Obj
  const next = removeHook(settings)
  if (!isObj(next.hooks)) next.hooks = {}
  const hooks = next.hooks as Obj
  if (!Array.isArray(hooks.PreToolUse)) hooks.PreToolUse = []
  ;(hooks.PreToolUse as Json[]).push({
    matcher: MATCHER,
    hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }]
  })
  return next
}

/** How the install script writes the file: two-space JSON and a trailing newline. */
export function serialize(settings: Obj): string {
  return `${JSON.stringify(settings, null, 2)}\n`
}

export function parseSettings(text: string): Obj {
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text) as Json
  if (!isObj(parsed)) throw new Error('settings file is not a JSON object')
  return parsed
}

// --- The daily usage budget's UserPromptSubmit entry (docs/BUDGET.md "Enforcement") ------------

/** Marks the budget's prompt hook entry as ours, as TAG does the PreToolUse one. */
export const PROMPT_TAG = '# loomwright-budget-prompt'
/** The prompt hook reads two small files; a short timeout keeps a hung disk from holding a prompt. */
export const PROMPT_TIMEOUT_SECONDS = 10

export function promptHookCommand(node: string, script: string): string {
  return `${quote(node)} ${quote(script)} ${PROMPT_TAG}`
}

function isOurPrompt(item: Json): boolean {
  return isObj(item) && typeof item.command === 'string' && item.command.trimEnd().endsWith(PROMPT_TAG)
}

/** A copy of `settings` without our UserPromptSubmit entry. */
export function removePromptHook(settings: Obj): Obj {
  const next = JSON.parse(JSON.stringify(settings)) as Obj
  const hooks = next.hooks
  if (!isObj(hooks) || !Array.isArray(hooks.UserPromptSubmit)) return next
  const groups: Json[] = []
  for (const group of hooks.UserPromptSubmit) {
    if (!isObj(group) || !Array.isArray((group as Group).hooks)) {
      groups.push(group)
      continue
    }
    const items = (group.hooks as Json[]).filter((item) => !isOurPrompt(item))
    if (items.length === (group.hooks as Json[]).length) groups.push(group)
    else if (items.length > 0) groups.push({ ...group, hooks: items })
  }
  if (groups.length > 0) hooks.UserPromptSubmit = groups
  else delete hooks.UserPromptSubmit
  if (Object.keys(hooks).length === 0) delete next.hooks
  return next
}

/** `settings` with exactly one budget prompt entry running `command`, in a group of its own after
 *  any UserPromptSubmit hooks already there (other people's are kept). As-is: unchanged. */
export function addPromptHook(settings: Obj, command: string): Obj {
  const hooks = settings.hooks
  const ours = isObj(hooks) && Array.isArray(hooks.UserPromptSubmit)
    ? hooks.UserPromptSubmit.flatMap((group) => (isObj(group) && Array.isArray(group.hooks) ? group.hooks.filter(isOurPrompt) : []))
    : []
  if (ours.length === 1 && isObj(ours[0]) && ours[0].command === command && ours[0].timeout === PROMPT_TIMEOUT_SECONDS) {
    return JSON.parse(JSON.stringify(settings)) as Obj
  }
  const next = removePromptHook(settings)
  if (!isObj(next.hooks)) next.hooks = {}
  const h = next.hooks as Obj
  if (!Array.isArray(h.UserPromptSubmit)) h.UserPromptSubmit = []
  ;(h.UserPromptSubmit as Json[]).push({ hooks: [{ type: 'command', command, timeout: PROMPT_TIMEOUT_SECONDS }] })
  return next
}

/** Whether `settings` runs the budget's prompt hook (the panel's "not installed" check). */
export function hasPromptHook(settings: Obj): boolean {
  const hooks = settings.hooks
  return isObj(hooks) && Array.isArray(hooks.UserPromptSubmit) && hooks.UserPromptSubmit.some((g) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some(isOurPrompt))
}
