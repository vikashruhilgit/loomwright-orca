// Live run of the claim protocol against a real PR, through the real `gh` client. Skipped unless
// LOOMWRIGHT_LIVE_PR names a PR number; the repo is pinned to the sandbox and cannot be changed,
// so this can never write to any other repository. See docs/CLAIM.md "Live test".
//
//   LOOMWRIGHT_LIVE_PR=<n> orca plugin test .
import { assert, test } from 'orca/testing'
import {
  CLAIM_LABEL,
  checkClaim,
  claimCommentBody,
  isoSeconds,
  releaseClaim,
  renewClaim,
  takeClaim
} from '../src/claim'
import { ghClient, ghRunner } from '../src/gh'

const REPO = 'vikashruhilgit/studio-sandbox'
const PR = Number(process.env.LOOMWRIGHT_LIVE_PR ?? '')
// Never in CI: the live test writes to GitHub.
const live = Number.isInteger(PR) && PR > 0 && !process.env.CI

declare const process: { env: Record<string, string | undefined> }

test(`live claim round-trip on ${REPO}`, async () => {
  if (!live) {
    console.log('skipped: set LOOMWRIGHT_LIVE_PR to a throwaway PR number in', REPO)
    return
  }
  const run = ghRunner()
  const github = ghClient(run)
  const options = { github, now: () => Date.now() }
  const labels = async () =>
    (JSON.parse(await run(['pr', 'view', String(PR), '-R', REPO, '--json', 'labels'])) as {
      labels: { name: string }[]
    }).labels.map((l) => l.name)
  const step = (name: string, value: unknown) => console.log(`[live] ${name}: ${JSON.stringify(value)}`)

  const before = await checkClaim(options, REPO, PR)
  step('check (before)', before)
  assert.equal(before.status, 'free')

  const taken = await takeClaim(options, { repo: REPO, pr: PR, holder: 'orca-bot@live-test', kind: 'orca-bot', leaseMs: 10 * 60_000 })
  step('take orca-bot@live-test', taken)
  assert.equal(taken.ok, true)
  assert.ok((await labels()).includes(CLAIM_LABEL), 'label added')

  const held = await checkClaim(options, REPO, PR)
  step('check (held)', held)
  assert.equal(held.status === 'held' && held.claim.holder, 'orca-bot@live-test')

  const refused = await takeClaim(options, { repo: REPO, pr: PR, holder: 'loomwright@live-test', kind: 'loomwright', leaseMs: 10 * 60_000 })
  step('take loomwright@live-test (should refuse)', refused)
  assert.equal(refused.ok, false)

  const renewed = await renewClaim(options, { repo: REPO, pr: PR, holder: 'orca-bot@live-test', leaseMs: 20 * 60_000 })
  step('renew', renewed)
  assert.equal(renewed.ok, true)
  if (renewed.ok && taken.ok) assert.equal(renewed.claim.commentId, taken.claim.commentId, 'edited in place')

  // A later marker by another holder (as a racing taker would post) loses to ours.
  const rival = await github.createComment(
    REPO,
    PR,
    claimCommentBody({ holder: 'loomwright@live-test', kind: 'loomwright', leaseUntil: isoSeconds(Date.now() + 10 * 60_000) })
  )
  const raced = await checkClaim(options, REPO, PR)
  step('check with a later rival marker', raced)
  assert.equal(raced.status === 'held' && raced.claim.holder, 'orca-bot@live-test')
  await github.deleteComment(REPO, rival.id)

  const released = await releaseClaim(options, { repo: REPO, pr: PR, holder: 'orca-bot@live-test' })
  step('release', released)
  assert.equal(released.released, true)
  const after = await checkClaim(options, REPO, PR)
  step('check (after)', after)
  assert.equal(after.status, 'free')
  assert.ok(!(await labels()).includes(CLAIM_LABEL), 'label removed')
})
