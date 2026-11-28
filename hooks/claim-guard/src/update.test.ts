// hooks/claim-guard/update.sh against throwaway repos: a temp "GitHub" (a bare repo the clone's
// origin URL is rewritten to with insteadOf, so the configured URL is still
// github.com/vikashruhilgit/loomwright-orca) and a stand-in gh that answers main's SHA, the check
// runs and the commit statuses from files. Never the real checkout, never the network.
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { assert, test } from 'orca/testing'

declare const process: { cwd(): string; env: Record<string, string | undefined> }

const ROOT = process.cwd()
const URL = 'https://github.com/vikashruhilgit/loomwright-orca.git'

const FAKE_GH = `#!/usr/bin/env bash
# Answers only the three reads update.sh makes; --jq is ignored (the files are already its output).
d="$FAKE_GH_DIR"
for a in "$@"; do
  case "$a" in
    repos/*/git/ref/heads/main) cat "$d/main"; exit 0 ;;
    repos/*/check-runs*) [ -e "$d/runs.fail" ] && exit 1; cat "$d/runs"; exit 0 ;;
    repos/*/statuses*) cat "$d/statuses"; exit 0 ;;
  esac
done
echo "fake gh: unexpected $*" >&2; exit 1
`

const STUB_BUILD = `#!/usr/bin/env bash
# Stand-in for build.sh --check: fails when the commit carries a BROKEN marker.
if [ -e "$(dirname "$0")/BROKEN" ]; then echo "hooks/claim-guard/lib is stale" >&2; exit 1; fi
echo "hooks/claim-guard/lib matches its sources."
`

type Run = { status: number | null; stdout: string; stderr: string }

function world() {
  const dir = mkdtempSync(`${tmpdir()}/guard-update-test-`)
  const gh = `${dir}/gh`
  mkdirSync(`${dir}/bin`)
  writeFileSync(`${dir}/bin/gh`, FAKE_GH, { mode: 0o755 })
  mkdirSync(gh)
  const env = {
    ...process.env,
    PATH: `${dir}/bin:${process.env.PATH ?? '/usr/bin:/bin'}`,
    FAKE_GH_DIR: gh,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: `${dir}/gitconfig`,
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.com',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.com',
    CLAUDECODE: '',
    LOOMWRIGHT_CLAIM_HOLDER: 'tester@ci'
  }
  writeFileSync(`${dir}/gitconfig`, '[init]\n\tdefaultBranch = main\n')
  const sh = (script: string, cwd = dir): Run => {
    const r = spawnSync('bash', ['-c', `set -euo pipefail\n${script}`], { encoding: 'utf8', timeout: 60_000, env, cwd })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  const ok = (script: string, cwd = dir) => {
    const r = sh(script, cwd)
    assert.equal(r.status, 0, `${script}\n${r.stderr}`)
    return r.stdout.trim()
  }
  // The project as GitHub has it: update.sh (the one under test), a stub build.sh, the ignore rule.
  mkdirSync(`${dir}/src/hooks/claim-guard`, { recursive: true })
  writeFileSync(`${dir}/src/hooks/claim-guard/update.sh`, readFileSync(`${ROOT}/hooks/claim-guard/update.sh`, 'utf8'), { mode: 0o755 })
  writeFileSync(`${dir}/src/hooks/claim-guard/build.sh`, STUB_BUILD, { mode: 0o755 })
  writeFileSync(`${dir}/src/.gitignore`, 'hooks/claim-guard/updates.log\n')
  writeFileSync(`${dir}/src/README.md`, 'v1\n')
  ok('git init -q && git add -A && git commit -qm A', `${dir}/src`)
  ok(`git clone -q --bare src remote.git`)
  // The installed checkout: origin says GitHub, fetches go to the bare repo.
  ok(`git clone -q remote.git clone && cd clone && git remote set-url origin ${URL} && git config url."${dir}/remote.git".insteadOf ${URL}`)
  const a = ok('git rev-parse HEAD', `${dir}/clone`)
  const pushCommit = (message: string, change = `echo ${message} >> README.md`) => {
    ok(`${change} && git add -A && git commit -qm ${message} && git push -q ${dir}/remote.git main`, `${dir}/src`)
    return ok('git rev-parse HEAD', `${dir}/src`)
  }
  const github = (main: string, runs: string[], statuses: string[] = []) => {
    writeFileSync(`${gh}/main`, `${main}\n`)
    writeFileSync(`${gh}/runs`, runs.map((r) => `${r}\n`).join(''))
    writeFileSync(`${gh}/statuses`, statuses.map((s) => `${s}\n`).join(''))
  }
  const update = (...args: string[]) => sh(['bash', `${dir}/clone/hooks/claim-guard/update.sh`, ...args].map((w) => `'${w}'`).join(' '), '/')
  const head = () => ok('git rev-parse HEAD', `${dir}/clone`)
  const log = () => {
    try {
      return readFileSync(`${dir}/clone/hooks/claim-guard/updates.log`, 'utf8')
    } catch {
      return ''
    }
  }
  return { dir, a, ok, sh, pushCommit, github, update, head, log, done: () => rmSync(dir, { recursive: true, force: true }) }
}

const GREEN = ['ci\tcompleted\tsuccess']

test('update.sh: a green fast-forward is applied and logged, with the checkout clean after', () => {
  const w = world()
  try {
    const b = w.pushCommit('B')
    w.github(b, GREEN, ['external\tsuccess', 'external\tpending'])
    const r = w.update()
    assert.equal(r.status, 0, r.stderr)
    assert.equal(w.head(), b)
    assert.match(w.log(), new RegExp(`^\\d{4}-\\d\\d-\\d\\dT[\\d:]+Z ${w.a} -> ${b} by \\S+@\\S+ holder=tester@ci: applied\\n$`))
    assert.equal(w.ok('git status --porcelain --untracked-files=all', `${w.dir}/clone`), '')
    assert.equal(w.ok('git worktree list | wc -l', `${w.dir}/clone`), '1')
    // Again: already there, nothing changes and nothing more is logged.
    const again = w.update()
    assert.equal(again.status, 0, again.stderr)
    assert.match(again.stdout, /already at origin\/main/)
    assert.equal(w.log().split('\n').filter(Boolean).length, 1)
  } finally {
    w.done()
  }
})

test('update.sh: pending checks are refused with "try later", red ones refused, nothing moves', () => {
  const w = world()
  try {
    const b = w.pushCommit('B')
    for (const [runs, statuses, code, why] of [
      [['ci\tin_progress\t'], [], 75, /still running: ci\(in_progress\); try later/],
      [['ci\tqueued\t', 'lint\tcompleted\tsuccess'], [], 75, /try later/],
      [GREEN, ['external\tpending'], 75, /still running: external\(pending\); try later/],
      [[], [], 75, /no checks on GitHub yet; try later/],
      [['ci\tcompleted\tfailure'], [], 2, /not green: ci\(failure\)/],
      [['ci\tcompleted\tsuccess', 'lint\tcompleted\tcancelled'], [], 2, /not green: lint\(cancelled\)/],
      [['ci\tcompleted\tskipped'], [], 2, /not green: ci\(skipped\)/],
      [GREEN, ['external\tfailure'], 2, /not green: external\(failure\)/],
      [['ci\tin_progress\t', 'lint\tcompleted\tfailure'], [], 2, /not green: lint\(failure\)/]
    ] as [string[], string[], number, RegExp][]) {
      w.github(b, runs, statuses)
      const r = w.update()
      assert.equal(r.status, code, `${runs} ${statuses}: ${r.stderr}`)
      assert.match(r.stderr, why)
      assert.equal(w.head(), w.a)
    }
    // GitHub unreadable: refused, try later.
    w.github(b, GREEN)
    writeFileSync(`${w.dir}/gh/runs.fail`, '')
    const down = w.update()
    assert.equal(down.status, 75)
    assert.match(down.stderr, /could not read the check runs.*try later/)
    assert.equal(w.head(), w.a)
    assert.equal(w.log(), '')
  } finally {
    w.done()
  }
})

test('update.sh: a dirty checkout, another branch or a wrong origin is refused', () => {
  const w = world()
  try {
    const b = w.pushCommit('B')
    w.github(b, GREEN)
    const clone = `${w.dir}/clone`
    const refused = (setup: string, why: RegExp, undo: string) => {
      w.ok(setup, clone)
      const r = w.update()
      assert.equal(r.status, 2, `${setup}: ${r.stderr}`)
      assert.match(r.stderr, why, setup)
      assert.equal(w.head(), w.a, setup)
      w.ok(undo, clone)
    }
    refused('echo dirty >> README.md', /tracked changes/, 'git checkout -q -- README.md')
    refused('git add README.md && echo x >> README.md && git add README.md', /tracked changes/, 'git reset -q --hard')
    refused('echo x > hooks/claim-guard/new.js', /untracked files under hooks\//, 'rm hooks/claim-guard/new.js')
    refused('git checkout -q -b feat/x', /on feat\/x, not main/, 'git checkout -q main')
    refused('git checkout -q --detach', /on \(detached\), not main/, 'git checkout -q main')
    for (const url of [
      'https://github.com/someone/loomwright-orca.git',
      'https://github.com/vikashruhilgit/loomwright-orca-fork.git',
      'https://gitlab.com/vikashruhilgit/loomwright-orca.git',
      `${w.dir}/remote.git`
    ]) {
      refused(`git remote set-url origin '${url}'`, /origin is .* not github\.com\/vikashruhilgit\/loomwright-orca/, `git remote set-url origin ${URL}`)
    }
    // An untracked file elsewhere, and the ignored log, do not count.
    w.ok('echo x > notes.txt && echo old > hooks/claim-guard/updates.log', clone)
    const r = w.update()
    assert.equal(r.status, 0, r.stderr)
    assert.equal(w.head(), b)
  } finally {
    w.done()
  }
})

test('update.sh: a move that is not a fast-forward is refused, and so is a fetch GitHub does not vouch for', () => {
  const w = world()
  try {
    const b = w.pushCommit('B')
    w.github(b, GREEN)
    // A local commit main does not have.
    w.ok('echo local >> README.md && git commit -qam local', `${w.dir}/clone`)
    const local = w.head()
    const r = w.update()
    assert.equal(r.status, 2, r.stderr)
    assert.match(r.stderr, /not a fast-forward/)
    assert.equal(w.head(), local)
    w.ok(`git reset -q --hard ${w.a}`, `${w.dir}/clone`)
    // GitHub says main is something else than what the fetch brought (origin rewritten, or main moved).
    w.github('0123456789abcdef0123456789abcdef01234567', GREEN)
    const other = w.update()
    assert.equal(other.status, 75, other.stderr)
    assert.match(other.stderr, /GitHub says main is 0123456789/)
    assert.equal(w.head(), w.a)
    assert.equal(w.log(), '')
  } finally {
    w.done()
  }
})

test('update.sh: a commit whose lib/ fails build.sh --check is rolled back to the previous SHA', () => {
  const w = world()
  try {
    const b = w.pushCommit('B', 'echo stale > hooks/claim-guard/BROKEN')
    w.github(b, GREEN)
    const r = w.update()
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /does not match its sources.*resetting to/)
    assert.equal(w.head(), w.a)
    assert.equal(w.ok('git status --porcelain --untracked-files=all', `${w.dir}/clone`), '')
    assert.equal(w.ok('git worktree list | wc -l', `${w.dir}/clone`), '1')
    assert.match(w.log(), new RegExp(`${w.a} -> ${b} by .*: rolled back: hooks/claim-guard/lib does not match`))
  } finally {
    w.done()
  }
})

test('update.sh: extra arguments, a missing checkout, and a concurrent run are refused', () => {
  const w = world()
  try {
    const b = w.pushCommit('B')
    w.github(b, GREEN)
    assert.equal(w.update(`${w.dir}/clone`, 'x').status, 64)
    const missing = w.update(`${w.dir}/nope`)
    assert.equal(missing.status, 2)
    assert.match(missing.stderr, /no such checkout/)
    w.ok('mkdir .git/loomwright-guard-update.lock', `${w.dir}/clone`)
    const busy = w.update()
    assert.equal(busy.status, 75)
    assert.match(busy.stderr, /another update is running.*try later/)
    assert.equal(w.head(), w.a)
  } finally {
    w.done()
  }
})
