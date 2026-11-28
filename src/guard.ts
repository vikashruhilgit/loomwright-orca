// The enforcement half: which PR a shell command would write to, and whether a live claim held by
// someone else should refuse it. Pure and synchronous, because Orca's hooks must decide before any
// awaited call (an awaited call can time out and let the action through); the worker keeps the
// claim index and workspace map this reads fresh in the background.
import { isLive, type Claim } from './claim'

/** What a command targets. `null` fields are "the current one" (repo of the cwd, its branch). */
export type WriteTarget = {
  tool: 'gh pr' | 'gh api' | 'git push' | 'merge-step'
  repo: string | null
  pr: number | null
  branch: string | null
  /** The workspace path the command runs in, when `cd <dir>` or `git -C <dir>` says so. */
  cwd: string | null
  /** `LOOMWRIGHT_CLAIM_HOLDER=<id>` prefixed to the command: the holder it says it acts for. */
  declaredHolder: string | null
  command: string
}

/** `gh pr` subcommands that change a PR, and the flags of each that take a value. */
const GH_PR_WRITES: Record<string, string[]> = {
  merge: ['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit'],
  close: ['-c', '--comment'],
  reopen: ['-c', '--comment'],
  edit: [
    '--add-assignee', '--add-label', '--add-project', '--add-reviewer', '-B', '--base', '-b',
    '--body', '-F', '--body-file', '-m', '--milestone', '--remove-assignee', '--remove-label',
    '--remove-project', '--remove-reviewer', '-t', '--title'
  ],
  comment: ['-b', '--body', '-F', '--body-file'],
  review: ['-b', '--body', '-F', '--body-file'],
  ready: [],
  lock: ['-r', '--reason'],
  unlock: [],
  'update-branch': []
}
const REPO_FLAGS = ['-R', '--repo']

/** Splits a shell line into simple commands on `&&`, `||`, `;`, `|` and newlines, then into
 *  words with single and double quotes honoured. Not a shell: enough to find the program and
 *  its arguments in the commands agents actually type. */
export function splitCommands(line: string): string[][] {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let inWord = false
  let quote: '"' | "'" | null = null
  const endWord = () => {
    if (inWord) words.push(word)
    word = ''
    inWord = false
  }
  const endCommand = () => {
    endWord()
    if (words.length) commands.push(words)
    words = []
  }
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < line.length) word += line[++i]
      else word += c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      inWord = true
    } else if (c === '\\' && i + 1 < line.length) {
      word += line[++i]
      inWord = true
    } else if (c === ' ' || c === '\t') endWord()
    else if (c === '\n' || c === ';' || c === '|' || c === '&') {
      if ((c === '&' || c === '|') && line[i + 1] === c) i += 1
      endCommand()
    } else if (c === '(' || c === ')') endWord()
    else {
      word += c
      inWord = true
    }
  }
  endCommand()
  return commands
}

function prRef(value: string): { repo: string | null; pr: number | null; branch: string | null } {
  const url = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/.exec(value)
  if (url) return { repo: url[1], pr: Number(url[2]), branch: null }
  const num = /^#?(\d+)$/.exec(value)
  if (num) return { repo: null, pr: Number(num[1]), branch: null }
  return { repo: null, pr: null, branch: value }
}

function parseGhPr(args: string[]): Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command'> | null {
  const sub = args[0]
  const valueFlags = GH_PR_WRITES[sub]
  if (!valueFlags) return null
  let repo: string | null = null
  let positional: string | null = null
  for (let i = 1; i < args.length; i += 1) {
    const arg = args[i]
    if (arg.startsWith('--') && arg.includes('=')) {
      const [flag, value] = [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]
      if (REPO_FLAGS.includes(flag)) repo = value
      continue
    }
    if (REPO_FLAGS.includes(arg)) {
      repo = args[++i] ?? null
      continue
    }
    if (arg.startsWith('-')) {
      if (valueFlags.includes(arg)) i += 1
      continue
    }
    if (positional === null) positional = arg
  }
  const ref = positional ? prRef(positional) : { repo: null, pr: null, branch: null }
  return { tool: 'gh pr', repo: ref.repo ?? repo, pr: ref.pr, branch: ref.branch }
}

function parseGhApi(args: string[]): Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command'> | null {
  let method: string | null = null
  let hasFields = false
  let path: string | null = null
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-X' || arg === '--method') method = (args[++i] ?? '').toUpperCase()
    else if (arg.startsWith('--method=')) method = arg.slice(9).toUpperCase()
    else if (/^-X[A-Za-z]+$/.test(arg)) method = arg.slice(2).toUpperCase()
    else if (['-f', '-F', '--field', '--raw-field', '--input'].includes(arg)) {
      hasFields = true
      i += 1
    } else if (/^--(field|raw-field|input)=/.test(arg)) hasFields = true
    else if (['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'].includes(arg)) i += 1
    else if (!arg.startsWith('-') && path === null) path = arg
  }
  const effective = method ?? (hasFields ? 'POST' : 'GET')
  if (effective === 'GET' || effective === 'HEAD' || !path) return null
  const match = /^\/?repos\/([^/]+)\/([^/]+)\/(?:pulls|issues)\/(\d+)(?:[/?]|$)/.exec(path)
  if (!match) return null
  const repo = match[1] === '{owner}' || match[2] === '{repo}' ? null : `${match[1]}/${match[2]}`
  return { tool: 'gh api', repo, pr: Number(match[3]), branch: null }
}

const GIT_PUSH_VALUE_FLAGS = ['-o', '--push-option', '--repo', '--receive-pack', '--exec']

function parseGitPush(args: string[]): Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command'> | null {
  const positional: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg.startsWith('-')) {
      if (GIT_PUSH_VALUE_FLAGS.includes(arg)) i += 1
      continue
    }
    positional.push(arg)
  }
  // `git push [remote] [refspec]`: no refspec, or HEAD, pushes the current branch.
  const refspec = positional[1]
  let dst = refspec ?? ''
  if (dst.includes(':')) dst = dst.slice(dst.indexOf(':') + 1)
  dst = dst.replace(/^\+/, '').replace(/^refs\/heads\//, '')
  // A GitHub URL as the remote names the repo; a remote name (`origin`) is the cwd's repo.
  const url = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(positional[0] ?? '')
  const repo = url ? `${url[1]}/${url[2]}` : null
  return { tool: 'git push', repo, pr: null, branch: dst === '' || dst === 'HEAD' ? null : dst }
}

/** `node …/merge-step.js --repo o/r --pr N --apply`: the pr-merge bot's merge (docs/HANDOFF.md).
 *  Its `gh pr merge` runs inside node, out of the guard's sight, so the call itself counts as a
 *  write to that PR. Without `--apply` it only reads. */
function parseMergeStep(args: string[]): Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command'> | null {
  const at = args.findIndex((a) => /(?:^|[/\\])merge-step\.js$/.test(a))
  if (at < 0) return null
  const rest = args.slice(at + 1)
  if (!rest.includes('--apply')) return null
  let repo: string | null = null
  let pr: number | null = null
  for (let i = 0; i < rest.length; i += 1) {
    const [flag, inline] = rest[i].includes('=') ? [rest[i].slice(0, rest[i].indexOf('=')), rest[i].slice(rest[i].indexOf('=') + 1)] : [rest[i], null]
    const value = inline ?? rest[i + 1] ?? ''
    if (flag === '--repo') repo = value || null
    else if (flag === '--pr') pr = /^\d+$/.test(value) ? Number(value) : null
    else continue
    if (inline === null) i += 1
  }
  // An unreadable PR number still names the repo's PRs: match nothing rather than guess, but
  // merge-step refuses a missing --pr itself.
  return pr === null ? null : { tool: 'merge-step', repo, pr, branch: null }
}

/** Every PR write the command line would make, in order. */
export function findWrites(line: string): WriteTarget[] {
  const targets: WriteTarget[] = []
  let cwd: string | null = null
  for (const words of splitCommands(line)) {
    let i = 0
    let declaredHolder: string | null = null
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) {
      const [name, value] = [words[i].slice(0, words[i].indexOf('=')), words[i].slice(words[i].indexOf('=') + 1)]
      if (name === 'LOOMWRIGHT_CLAIM_HOLDER') declaredHolder = value
      i += 1
    }
    if (words[i] === 'env') {
      i += 1
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) {
        if (words[i].startsWith('LOOMWRIGHT_CLAIM_HOLDER=')) declaredHolder = words[i].slice(24)
        i += 1
      }
    }
    const program = words[i]
    const rest = words.slice(i + 1)
    if (program === 'cd') {
      cwd = rest[0] ?? null
      continue
    }
    let found: Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command'> | null = null
    let commandCwd = cwd
    if (program === 'gh') {
      const args = [...rest]
      // gh's global -R may come before the subcommand only for `gh pr`; keep it simple.
      if (args[0] === 'pr') found = parseGhPr(args.slice(1))
      else if (args[0] === 'api') found = parseGhApi(args.slice(1))
    } else if (program === 'git') {
      let j = 0
      while (j < rest.length && rest[j].startsWith('-')) {
        if (rest[j] === '-C') commandCwd = rest[++j] ?? commandCwd
        else if (rest[j] === '-c') j += 1
        j += 1
      }
      if (rest[j] === 'push') found = parseGitPush(rest.slice(j + 1))
    } else if (program && /(?:^|\/)node(?:\.exe)?$/.test(program)) {
      found = parseMergeStep(rest)
    }
    if (found) targets.push({ ...found, cwd: commandCwd, declaredHolder, command: words.join(' ') })
  }
  return targets
}

// --- Decision ----------------------------------------------------------------------------------

/** A PR with a counting claim, as the worker last read it. */
export type IndexedClaim = { repo: string; pr: number; branch: string; title: string; claim: Claim }

/** Where the command runs, as far as the worker knows. */
export type CommandContext = { repo: string | null; branch: string | null; path: string | null }

export type GuardInput = {
  line: string
  context: CommandContext
  /** Resolves `cd <dir>` / `git -C <dir>` to the workspace that contains it. */
  contextOfPath: (path: string) => CommandContext | null
  claims: readonly IndexedClaim[]
  /** This Orca's own holder id: its agents may write to PRs it holds. */
  localHolder: string
  now: number
  /** Optional: writes whose resolved repo (null when unknown) this returns false for are let
   *  through without matching any claim. The Claude Code hook scopes itself to its owners with
   *  it; the Orca worker leaves it out and guards every repo it watches. */
  inScope?: (repo: string | null) => boolean
}

export type GuardDecision = { deny: string; target: WriteTarget; claim: IndexedClaim } | null

const UNKNOWN: CommandContext = { repo: null, branch: null, path: null }

/** `cd <dir>` / `git -C <dir>`: the workspace holding that dir. A dir outside every known
 *  workspace is unknown (never the agent's own workspace), so it matches claims in any repo. */
function contextForCwd(input: GuardInput, cwd: string): CommandContext {
  return input.contextOfPath(resolveCwd(cwd, input.context.path)) ?? UNKNOWN
}

/** The path `decide` looks a `cd <dir>` / `git -C <dir>` up by: relative dirs join the command's
 *  own path; absolute, `~` and drive paths stay as written. Exported so the Claude Code hook can
 *  resolve exactly the paths `decide` will ask `contextOfPath` for. */
export function resolveCwd(cwd: string, basePath: string | null): string {
  return cwd.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith('~') || !basePath
    ? cwd
    : `${basePath.replace(/\/$/, '')}/${cwd}`
}

/** The first write that a live claim held by someone else refuses, or null to let it run. */
export function decide(input: GuardInput): GuardDecision {
  // The claim protocol's own writes (take / renew a marker) must never be blocked by the guard.
  // Match the marker itself, not the bare word: a branch named `loomwright-claim-…` must still
  // be guarded (found in the real-Orca run, where exactly that let a push through).
  if (input.line.includes('<!-- loomwright-claim v1')) return null
  const live = input.claims.filter((entry) => isLive(entry.claim, input.now))
  if (live.length === 0) return null
  for (const target of findWrites(input.line)) {
    const context = target.cwd ? contextForCwd(input, target.cwd) : input.context
    const repo = target.repo ?? context.repo
    const branch = target.pr === null ? (target.branch ?? context.branch) : null
    if (target.pr === null && !branch) continue
    if (input.inScope && !input.inScope(repo)) continue
    // Unknown repo: match the PR number or branch in every repo the worker watches. That can
    // refuse a write to a same-numbered PR elsewhere; the reason names the repo it matched.
    const match = live.find(
      (entry) =>
        (repo === null || entry.repo.toLowerCase() === repo.toLowerCase()) &&
        (target.pr !== null ? entry.pr === target.pr : entry.branch === branch)
    )
    if (!match) continue
    const holder = match.claim.holder
    if (holder === input.localHolder || holder === target.declaredHolder) continue
    return {
      deny:
        `Loomwright claim: ${match.repo}#${match.pr} is claimed by ${holder} (${match.claim.kind}) ` +
        `until ${match.claim.leaseUntil}, so \`${target.command}\` is refused. Leave this PR to its ` +
        'holder, or wait for the claim to be released or expire (docs/CLAIM.md in loomwright-orca).',
      target,
      claim: match
    }
  }
  return null
}
