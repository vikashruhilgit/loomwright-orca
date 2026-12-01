// `propose` (docs/PHONE-APPROVAL.md): a bot or Tony turns proposed project settings into the
// item text the owner approves from the phone. Read-only on the store: it reads storage.json to
// diff against, and writes nothing anywhere. A proposal alone changes nothing; the plugin worker
// applies it only on the owner's pinned-device answer "Approve <hash>".
import { approveLabel, ASK_PROMPT, newProposal, REJECT_LABEL, type Proposal, type ProposalAfter } from '../../src/proposal'

export type ProposeArgs = {
  repo: string
  fields: string | null
  fieldsFile: string | null
  expiryHours: number | undefined
  store: string | null
  json: boolean
}

export const USAGE =
  'usage: propose --repo <owner/name> (--fields <json> | --fields-file <path|->) [--expires-hours <n>] [--store <storage.json>] [--json]\n' +
  '  fields: baseBranch, mergeRule, mergeMethod, deleteBranch, requiredChecks, loomwright, devBot, askVia, mergers,\n' +
  '  askBeforePush, acceptingReceivers ({"<bot>": true|false}). Prints the item text; writes nothing.'

export function parseArgs(argv: readonly string[]): ProposeArgs {
  const out: ProposeArgs = { repo: '', fields: null, fieldsFile: null, expiryHours: undefined, store: null, json: false }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    const value = () => {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${flag} needs a value`)
      return v
    }
    if (flag === '--repo') out.repo = value()
    else if (flag === '--fields') out.fields = value()
    else if (flag === '--fields-file') out.fieldsFile = value()
    else if (flag === '--expires-hours') {
      const n = Number(value())
      if (!Number.isFinite(n)) throw new Error('--expires-hours must be a number')
      out.expiryHours = n
    } else if (flag === '--store') out.store = value()
    else if (flag === '--json') out.json = true
    else throw new Error(`unknown argument ${flag}`)
  }
  if (!out.repo) throw new Error('--repo is required')
  if ((out.fields === null) === (out.fieldsFile === null)) throw new Error('give exactly one of --fields and --fields-file')
  return out
}

export type ProposeResult =
  | {
      ok: true
      v: 1
      repo: string
      hash: string
      proposal: Proposal
      text: string
      ask: { prompt: string; options: string[] }
      /** The Needs-you set, with the text in a file (`--comment-file`), for the bot to run. */
      command: string
    }
  | { ok: false; problems: string[] }

export function propose(
  args: { repo: string; fieldsText: string; expiryHours?: number },
  store: Record<string, unknown>,
  now: number
): ProposeResult {
  let after: ProposalAfter
  try {
    after = JSON.parse(args.fieldsText) as ProposalAfter
  } catch {
    return { ok: false, problems: ['the fields are not JSON'] }
  }
  const made = newProposal({ repo: args.repo, after, now, expiryHours: args.expiryHours }, store)
  if (!made.ok) return made
  const options = [approveLabel(made.hash), REJECT_LABEL]
  return {
    ok: true,
    v: 1,
    repo: made.proposal.repo,
    hash: made.hash,
    proposal: made.proposal,
    text: made.text,
    ask: { prompt: ASK_PROMPT, options },
    command: `orca bot item set <item> --status needs-you --comment-file <file with the text> --ask "${ASK_PROMPT}" --option "${options[0]}" --option "${options[1]}"`
  }
}
