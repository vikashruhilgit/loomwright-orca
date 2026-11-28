// The panel over a stand-in worker: lists the focused repo's claims and takes one.
import { assert, mockHost, mount, test } from 'orca/testing'
import type { ClaimList, ClaimRow } from './protocol'
import * as panel from './panel'

const REPO = 'acme/widgets'
const row = (over: Partial<ClaimRow>): ClaimRow => ({
  pr: 8,
  title: 'Theirs',
  branch: 'feat/theirs',
  url: 'https://github.com/acme/widgets/pull/8',
  holder: 'loomwright@ci',
  kind: 'loomwright',
  leaseUntil: '2099-01-01T00:00:00Z',
  live: true,
  mine: false,
  ...over
})

test('lists claims, takes a PR, and shows a refusal', async () => {
  let rows: ClaimRow[] = [row({})]
  const host = mockHost({
    requests: {
      'claim.context': {
        repo: REPO,
        branch: 'feat/ours',
        holder: 'orca-bot@test',
        guard: { repos: [REPO], claims: 1, refreshedAt: 1 }
      },
      'claim.list': (): ClaimList => ({ repo: REPO, holder: 'orca-bot@test', rows, refreshedAt: 1 }),
      'claim.take': ({ pr }) => {
        if (pr === 8) {
          return {
            ok: false,
            reason: 'held',
            heldBy: { holder: 'loomwright@ci', kind: 'loomwright', leaseUntil: '2099-01-01T00:00:00Z', commentId: 1, createdAt: '', author: '' }
          }
        }
        rows = [...rows, row({ pr, title: 'Ours', holder: 'orca-bot@test', kind: 'orca-bot', mine: true })]
        return {
          ok: true,
          renewed: false,
          replacedExpired: 0,
          claim: { holder: 'orca-bot@test', kind: 'orca-bot', leaseUntil: '2099-01-01T00:00:00Z', commentId: 2, createdAt: '', author: '' }
        }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.deepEqual(view.rowsOf({ type: 'Table' }), ['8'])

  await view.type({ label: 'PR number' }, '7')
  await view.press({ text: 'Take' })
  assert.match(view.find({ type: 'Callout' })?.text ?? '', /Took acme\/widgets#7/)
  assert.deepEqual(view.rowsOf({ type: 'Table' }), ['8', '7'])

  await view.type({ label: 'PR number' }, '8', { replace: true })
  await view.press({ text: 'Take' })
  assert.match(view.find({ type: 'Callout' })?.text ?? '', /Refused \(held\): held by loomwright@ci/)

  // Only your own claim offers Release from the table.
  await view.selectRows({ type: 'Table' }, ['7'])
  assert.ok(view.find({ text: 'Release #7' }))
  await view.selectRows({ type: 'Table' }, ['8'])
  assert.equal(view.find({ text: 'Release #8' }), null)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
