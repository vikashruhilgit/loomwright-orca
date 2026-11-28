// The enforcement half: which PR a shell command would write to, and whether a live claim held by
// someone else should refuse it. Pure and synchronous, because Orca's hooks must decide before any
// awaited call (an awaited call can time out and let the action through); the worker keeps the
// claim index and workspace map this reads fresh in the background.
import { isLive, type Claim } from './claim'

/** What a push does to its branch: `force` (`--force`, `-f`, `--force-with-lease`, `+refspec`,
 *  `--mirror`), `delete` (`--delete`, `:branch`, an API ref DELETE), `all` (`--all`, `--branches`,
 *  `--mirror`: every branch, the base among them), `defaultBranch` (a contents-API commit with no
 *  `branch` field lands on the repo's default branch). */
export type PushInfo = { force: boolean; delete: boolean; all: boolean; defaultBranch: boolean }

/** What a command targets. `null` fields are "the current one" (repo of the cwd, its branch). */
export type WriteTarget = {
  tool: 'gh pr' | 'gh api' | 'gh graphql' | 'git push' | 'merge-step'
  repo: string | null
  pr: number | null
  branch: string | null
  /** The workspace path the command runs in, when `cd <dir>` or `git -C <dir>` says so. */
  cwd: string | null
  /** `LOOMWRIGHT_CLAIM_HOLDER=<id>` prefixed to the command: the holder it says it acts for. */
  declaredHolder: string | null
  command: string
  /** Merges a PR (`gh pr merge` but `--disable-auto`, `gh api …/pulls/N/merge`, a GraphQL
   *  `mergePullRequest` / `enablePullRequestAutoMerge`, `merge-step.js --apply`). */
  merge: boolean
  /** Set for writes that move a branch: `git push`, and `gh api` ref, merges and contents writes. */
  push: PushInfo | null
  /** `git push <remote>` when the remote is a name other than a URL (null: default or URL). */
  remote: string | null
}

type Found = Omit<WriteTarget, 'cwd' | 'declaredHolder' | 'command' | 'merge' | 'push' | 'remote'> &
  Partial<Pick<WriteTarget, 'merge' | 'push' | 'remote'>>

const NO_PUSH: PushInfo = { force: false, delete: false, all: false, defaultBranch: false }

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

function parseGhPr(args: string[]): Found | null {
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
  // `--disable-auto` turns auto-merge off: a PR write, not a merge.
  const merge = sub === 'merge' && !args.includes('--disable-auto')
  return { tool: 'gh pr', repo: ref.repo ?? repo, pr: ref.pr, branch: ref.branch, merge }
}

/** GraphQL mutations that merge a PR, now or when its checks pass. */
const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/

function parseGhApi(args: string[]): Found | null {
  let method: string | null = null
  let hasFields = false
  let path: string | null = null
  const fields: Record<string, string> = {}
  const field = (value: string | undefined) => {
    hasFields = true
    if (value && value.includes('=')) fields[value.slice(0, value.indexOf('='))] = value.slice(value.indexOf('=') + 1)
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '-X' || arg === '--method') method = (args[++i] ?? '').toUpperCase()
    else if (arg.startsWith('--method=')) method = arg.slice(9).toUpperCase()
    else if (/^-X[A-Za-z]+$/.test(arg)) method = arg.slice(2).toUpperCase()
    else if (['-f', '-F', '--field', '--raw-field'].includes(arg)) field(args[++i])
    else if (/^--(field|raw-field)=/.test(arg)) field(arg.slice(arg.indexOf('=') + 1))
    else if (arg === '--input') {
      hasFields = true
      i += 1
    } else if (arg.startsWith('--input=')) hasFields = true
    else if (['-H', '--header', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview'].includes(arg)) i += 1
    else if (!arg.startsWith('-') && path === null) path = arg
  }
  if (path === 'graphql') {
    return args.some((a) => GRAPHQL_MERGE.test(a)) ? { tool: 'gh graphql', repo: null, pr: null, branch: null, merge: true } : null
  }
  const effective = method ?? (hasFields ? 'POST' : 'GET')
  if (effective === 'GET' || effective === 'HEAD' || !path) return null
  const repoPart = /^\/?repos\/([^/]+)\/([^/?]+)(\/[^?]*)?/.exec(path)
  if (!repoPart) return null
  const repo = repoPart[1] === '{owner}' || repoPart[2] === '{repo}' ? null : `${repoPart[1]}/${repoPart[2]}`
  const rest = repoPart[3] ?? ''
  const pull = /^\/(?:pulls|issues)\/(\d+)(\/[^?]*)?$/.exec(rest)
  if (pull) {
    const merge = /^\/pulls\//.test(rest) && /^\/merge\/?$/.test(pull[2] ?? '') && effective === 'PUT'
    return { tool: 'gh api', repo, pr: Number(pull[1]), branch: null, merge }
  }
  // Branch writes through the REST API: what `git push` does, without git.
  const ref = /^\/git\/refs\/heads\/(.+?)\/?$/.exec(rest)
  if (ref) {
    return {
      tool: 'gh api',
      repo,
      pr: null,
      branch: ref[1],
      push: { ...NO_PUSH, force: /^true$/i.test(fields.force ?? ''), delete: effective === 'DELETE' }
    }
  }
  if (/^\/git\/refs\/?$/.test(rest) && effective === 'POST') {
    const name = (fields.ref ?? '').replace(/^refs\/heads\//, '')
    return name && !name.startsWith('refs/') ? { tool: 'gh api', repo, pr: null, branch: name, push: NO_PUSH } : null
  }
  if (/^\/merges\/?$/.test(rest) && effective === 'POST') {
    // Merges `head` into `base` directly on GitHub: a write to base, with no PR.
    return { tool: 'gh api', repo, pr: null, branch: fields.base || null, push: { ...NO_PUSH, defaultBranch: !fields.base } }
  }
  if (/^\/contents\//.test(rest) && (effective === 'PUT' || effective === 'DELETE')) {
    return { tool: 'gh api', repo, pr: null, branch: fields.branch || null, push: { ...NO_PUSH, defaultBranch: !fields.branch } }
  }
  return null
}

const GIT_PUSH_VALUE_FLAGS = ['-o', '--push-option', '--repo', '--receive-pack', '--exec']

/** One target per refspec: `git push origin a +b :c` writes a, force-writes b and deletes c. */
function parseGitPush(args: string[]): Found[] {
  const positional: string[] = []
  let force = false
  let del = false
  let all = false
  let tags = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') continue
    if (arg.startsWith('--')) {
      const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
      if (name === '--force' || name === '--force-with-lease' || name === '--force-if-includes') force = true
      else if (name === '--delete') del = true
      else if (name === '--all' || name === '--branches') all = true
      else if (name === '--mirror') {
        all = true
        force = true
      } else if (name === '--tags') tags = true
      else if (!arg.includes('=') && GIT_PUSH_VALUE_FLAGS.includes(arg)) i += 1
      continue
    }
    if (arg.startsWith('-') && arg.length > 1) {
      if (GIT_PUSH_VALUE_FLAGS.includes(arg)) {
        i += 1
        continue
      }
      // Bundled short flags: `-fu`, `-uf`, `-d`.
      const letters = arg.slice(1)
      if (/^[A-Za-z]+$/.test(letters)) {
        if (letters.includes('f')) force = true
        if (letters.includes('d')) del = true
      }
      continue
    }
    positional.push(arg)
  }
  // A GitHub URL as the remote names the repo; a remote name (`origin`) is the cwd's repo.
  const url = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(positional[0] ?? '')
  const repo = url ? `${url[1]}/${url[2]}` : null
  const remote = !url && positional[0] && !/[:/]/.test(positional[0]) ? positional[0] : null
  const base = { tool: 'git push' as const, repo, pr: null, remote }
  if (all) return [{ ...base, branch: null, push: { ...NO_PUSH, force, delete: del, all: true } }]
  const refspecs = positional.slice(1)
  // `git push [remote]` with no refspec pushes the current branch; `--tags` alone pushes tags only.
  if (refspecs.length === 0) return tags ? [] : [{ ...base, branch: null, push: { ...NO_PUSH, force } }]
  const out: Found[] = []
  for (const spec of refspecs) {
    let s = spec
    let f = force
    let d = del
    if (s.startsWith('+')) {
      f = true
      s = s.slice(1)
    }
    let dst = s
    if (s.includes(':')) {
      const src = s.slice(0, s.indexOf(':'))
      dst = s.slice(s.indexOf(':') + 1) || src
      if (src === '') d = true
    }
    if (/^refs\/tags\//.test(dst)) continue
    dst = dst.replace(/^refs\/heads\//, '')
    out.push({ ...base, branch: dst === '' || dst === 'HEAD' ? null : dst, push: { ...NO_PUSH, force: f, delete: d } })
  }
  return out
}

/** `node …/merge-step.js --repo o/r --pr N --apply`: the pr-merge bot's merge (docs/HANDOFF.md).
 *  Its `gh pr merge` runs inside node, out of the guard's sight, so the call itself counts as a
 *  write to that PR. Without `--apply` it only reads. */
function parseMergeStep(args: string[]): Found | null {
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
  return pr === null ? null : { tool: 'merge-step', repo, pr, branch: null, merge: true }
}

/** Every PR or branch write the command line would make, in order. */
export function findWrites(line: string): WriteTarget[] {
  const targets: WriteTarget[] = []
  let cwd: string | null = null
  for (const words of splitCommands(line)) {
    let i = 0
    let declaredHolder: string | null = null
    let ghRepo: string | null = null
    const assignment = (word: string) => {
      const [name, value] = [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]
      if (name === 'LOOMWRIGHT_CLAIM_HOLDER') declaredHolder = value
      if (name === 'GH_REPO' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) ghRepo = value
    }
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) assignment(words[i++])
    if (words[i] === 'env') {
      i += 1
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) assignment(words[i++])
    }
    const program = words[i]
    const rest = words.slice(i + 1)
    if (program === 'cd') {
      cwd = rest[0] ?? null
      continue
    }
    let found: Found[] = []
    let commandCwd = cwd
    if (program === 'gh') {
      const args = [...rest]
      // gh's global -R may come before the subcommand only for `gh pr`; keep it simple.
      const one = args[0] === 'pr' ? parseGhPr(args.slice(1)) : args[0] === 'api' ? parseGhApi(args.slice(1)) : null
      if (one) found = [{ ...one, repo: one.repo ?? (one.tool === 'gh graphql' ? null : ghRepo) }]
    } else if (program === 'git') {
      let j = 0
      while (j < rest.length && rest[j].startsWith('-')) {
        if (rest[j] === '-C') commandCwd = rest[++j] ?? commandCwd
        else if (rest[j] === '-c') j += 1
        j += 1
      }
      if (rest[j] === 'push') found = parseGitPush(rest.slice(j + 1))
    } else if (program && /(?:^|\/)node(?:\.exe)?$/.test(program)) {
      const one = parseMergeStep(rest)
      if (one) found = [one]
    }
    for (const one of found) {
      targets.push({
        merge: false,
        push: null,
        remote: null,
        ...one,
        cwd: commandCwd,
        declaredHolder,
        command: words.join(' ')
      })
    }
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
    // A write with no PR and no branch outside `git push` (a GraphQL merge, a contents commit
    // to the default branch) names nothing a claim can match; the project policy covers those.
    if (target.tool === 'gh graphql' || (target.tool === 'gh api' && target.pr === null && target.branch === null)) continue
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
