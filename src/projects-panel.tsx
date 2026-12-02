// "Set up project": per-project settings for the merge bot, kept in the plugin's own storage.
// Every action is a plugin.request to src/worker.ts (which reads GitHub and `orca bot list`); this
// file holds no validation of its own beyond what the form needs to draw.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Code,
  Heading,
  Input,
  List,
  ListItem,
  plugin,
  RadioGroup,
  read,
  Row,
  Select,
  Separator,
  set,
  Stack,
  Switch,
  Table,
  Text,
  type PanelContext,
  type TableRow
} from 'orca'
import { allowedMergers } from './policy'
import { nextStepGuide, type AskVia, type MergeMethod, type MergeRule, type NextStep, type RepoProbe } from './project'
import type { BotList, DeviceRow, ProjectList, ProposalsView, ReceiverList } from './protocol'
import { FROZEN_LABEL } from './trusted-devices'
import { CHECKED_RECEIVERS, RECEIVERS_LABEL } from './receivers'

type Tone = 'success' | 'warning' | 'danger' | 'neutral'

const projects = atom<ProjectList | null>(null)
const bots = atom<BotList | null>(null)
const busy = atom(false)
const message = atom<{ tone: Tone; text: string } | null>(null)
const selected = atom<string[]>([])

// The form.
const repoInput = atom('')
const baseInput = atom('')
const probe = atom<RepoProbe | null>(null)
const rule = atom<MergeRule>('ask')
const method = atom<MergeMethod>('squash')
const deleteBranch = atom(true)
const checksMode = atom<'all' | 'listed'>('all')
const checksInput = atom('')
const loomwright = atom(false)
/** A bot name from the list, `__typed__` for the text field, or `__none__` (propose one). */
const devBotPick = atom('__none__')
const devBotTyped = atom('')
const askVia = atom<AskVia>('orca-item')
// The guard fields (docs/GUARD.md).
const mergersInput = atom('')
const askBeforePush = atom(false)
const approveBranch = atom('')
const saved = atom<{ notes: string[]; next: NextStep[]; repo: string } | null>(null)
// Handoff receivers (src/receivers.ts).
const receivers = atom<ReceiverList | null>(null)
const receiverInput = atom('')
const receiverError = atom<string | null>(null)

// Phone approval (src/proposals-worker.ts): pending proposals, owner devices, the audit log.
const proposals = atom<ProposalsView | null>(null)
const proposalNote = atom<{ tone: Tone; text: string } | null>(null)

const TYPED = '__typed__'
const NONE = '__none__'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refresh(): Promise<void> {
  try {
    set(projects, await plugin.request('project.list', undefined, { timeoutMs: 30_000 }))
  } catch (error) {
    set(message, { tone: 'danger', text: `Could not read projects: ${errorText(error)}` })
  }
}

async function refreshBots(): Promise<void> {
  try {
    set(bots, await plugin.request('project.bots', undefined, { timeoutMs: 30_000 }))
  } catch (error) {
    set(bots, { bots: [], error: errorText(error) })
  }
}

function resetForm(found: RepoProbe): void {
  const approving = found.protection?.approvingReviews ?? 0
  if (approving > 0) set(rule, 'ask')
  const allowed = found.allowedMergeMethods
  if (allowed.length && !allowed.includes(read(method))) set(method, allowed[0])
  if (found.deleteBranchOnMerge !== null) set(deleteBranch, found.deleteBranchOnMerge || read(deleteBranch))
  if (!read(checksInput) && found.protection?.requiredChecks.length) {
    set(checksInput, found.protection.requiredChecks.join(', '))
  }
  const serving = found.servingBots[0]
  if (serving && read(devBotPick) === NONE) set(devBotPick, serving)
}

async function readGitHub(): Promise<void> {
  const repo = read(repoInput).trim()
  if (!repo) {
    set(message, { tone: 'warning', text: 'Type the GitHub repo (owner/name) first.' })
    return
  }
  set(busy, true)
  set(saved, null)
  set(message, null)
  try {
    const base = read(baseInput).trim()
    const found = await plugin.request('project.probe', base ? { repo, baseBranch: base } : { repo }, { timeoutMs: 60_000 })
    set(probe, found)
    if (found.status === 'ok') {
      if (!base && found.baseBranch) set(baseInput, found.baseBranch)
      resetForm(found)
    }
  } catch (error) {
    set(message, { tone: 'danger', text: errorText(error) })
  } finally {
    set(busy, false)
  }
}

function devBot(): string | null {
  const pick = read(devBotPick)
  // No bot list to pick from: the typed name is the only answer.
  if (read(bots)?.error || pick === TYPED) return read(devBotTyped).trim() || null
  return pick === NONE ? null : pick
}

async function save(): Promise<void> {
  const found = read(probe)
  if (!found || found.status !== 'ok') return
  set(busy, true)
  try {
    const checks =
      read(checksMode) === 'all'
        ? ('all' as const)
        : read(checksInput).split(',').map((c) => c.trim()).filter(Boolean)
    const result = await plugin.request(
      'project.save',
      {
        repo: found.repo,
        baseBranch: read(baseInput).trim() || found.baseBranch || '',
        mergeRule: read(rule),
        mergeMethod: read(method),
        deleteBranch: read(deleteBranch),
        requiredChecks: checks,
        loomwright: read(loomwright),
        devBot: devBot(),
        askVia: read(askVia),
        mergers: read(mergersInput).split(',').map((m) => m.trim()).filter(Boolean),
        askBeforePush: read(askBeforePush)
      },
      { timeoutMs: 60_000 }
    )
    if (result.ok) {
      set(saved, { notes: result.notes, next: result.next, repo: result.project.repo })
      set(message, {
        tone: 'success',
        text: `Saved ${result.project.repo}: ${result.project.effectiveRule === 'ask' ? 'ask before every merge' : 'auto-merge when green'}.`
      })
    } else {
      set(message, { tone: 'danger', text: `Refused: ${result.reason}` })
    }
  } catch (error) {
    set(message, { tone: 'danger', text: errorText(error) })
  } finally {
    set(busy, false)
  }
  await refresh()
}

async function remove(repo: string): Promise<void> {
  set(busy, true)
  try {
    const result = await plugin.request('project.remove', { repo }, { timeoutMs: 30_000 })
    set(message, { tone: 'neutral', text: result.removed ? `Removed ${repo}.` : `${repo} was not set up.` })
    set(selected, [])
  } catch (error) {
    set(message, { tone: 'danger', text: errorText(error) })
  } finally {
    set(busy, false)
  }
  await refresh()
}

/** The owner's one-shot approval for the next agent push to `repo` (docs/GUARD.md). */
async function approvePush(repo: string): Promise<void> {
  set(busy, true)
  try {
    const branch = read(approveBranch).trim()
    const result = await plugin.request('project.approvePush', branch ? { repo, branch } : { repo }, { timeoutMs: 30_000 })
    set(
      message,
      result.ok
        ? {
            tone: 'success',
            text:
              `Approved one push to ${repo}${result.approval.branch ? ` (${result.approval.branch})` : ' (any branch but the base)'} until ` +
              `${result.approval.expiresAt}.${result.askBeforePush ? '' : ' Ask before push is off for this project, so pushes do not need it.'}`
          }
        : { tone: 'danger', text: `Not approved: ${result.reason}` }
    )
  } catch (error) {
    set(message, { tone: 'danger', text: errorText(error) })
  } finally {
    set(busy, false)
  }
}

async function refreshReceivers(): Promise<void> {
  try {
    set(receivers, await plugin.request('receivers.list', undefined, { timeoutMs: 30_000 }))
    set(receiverError, null)
  } catch (error) {
    set(receiverError, `Could not read the receivers: ${errorText(error)}`)
  }
}

async function switchReceiver(bot: string, accepting: boolean): Promise<void> {
  try {
    set(receivers, await plugin.request('receivers.set', { bot, accepting }, { timeoutMs: 30_000 }))
    set(receiverError, null)
    if (accepting) set(receiverInput, '')
  } catch (error) {
    set(receiverError, `Could not switch ${bot} ${accepting ? 'on' : 'off'}: ${errorText(error)}`)
  }
}

async function refreshProposals(read = false): Promise<void> {
  try {
    set(proposals, await plugin.request('proposals.list', { refresh: read }, { timeoutMs: 120_000 }))
  } catch (error) {
    set(proposalNote, { tone: 'danger', text: `Could not read proposals: ${errorText(error)}` })
  }
}

async function decideProposal(hash: string, approve: boolean): Promise<void> {
  try {
    const result = await plugin.request('proposals.decide', { hash, approve }, { timeoutMs: 60_000 })
    set(proposals, result.view)
    set(proposalNote, result.ok ? { tone: 'success', text: `Proposal ${hash} ${result.outcome}.` } : { tone: 'danger', text: `Not applied: ${result.reason}` })
  } catch (error) {
    set(proposalNote, { tone: 'danger', text: errorText(error) })
  }
}

async function pinDevice(device: string, pinned: boolean): Promise<void> {
  try {
    set(proposals, await plugin.request('proposals.pin', { device, pinned }, { timeoutMs: 30_000 }))
    set(proposalNote, null)
  } catch (error) {
    set(proposalNote, { tone: 'danger', text: errorText(error) })
  }
}

function logText(line: Record<string, unknown>): string {
  const actor = line.actor as { kind?: string; device?: string } | null
  const who = actor ? `${actor.kind}${actor.device ? ` ${actor.device.slice(0, 8)}` : ''}` : ''
  // `kind: 'pin'`: a line from PR #30's superseded phone pin, still in older logs.
  return `${String(line.at ?? '').slice(0, 16)} ${line.outcome} ${line.kind === 'pin' ? 'pin' : line.repo || ''} #${line.item} ${line.hash || ''}${who ? ` · ${who}` : ''}${line.why ? ` · ${line.why}` : ''}`
}

/** A device's trust, in one line (src/trusted-devices.ts). */
function deviceText(d: DeviceRow): string {
  const state = d.pinned
    ? `pinned ${d.pinnedAt}${d.frozen ? ' · paired before 1 Dec' : ''}`
    : d.frozen && d.trusted
      ? FROZEN_LABEL
      : d.frozen
        ? `untrusted${d.untrustedAt ? ` ${d.untrustedAt}` : ''} · paired before 1 Dec; only a Pin trusts it again`
        : 'seen as owner, not trusted'
  return `${state}${d.lastSeen ? ` · last answered ${d.lastSeen}` : ''}`
}

/** Pin for an untrusted device; Untrust for a frozen trusted one (stores the revocation); Unpin
 *  for one trusted only by its pin. */
function deviceAction(d: DeviceRow): { label: string; pin: boolean } {
  if (!(d.trusted ?? d.pinned)) return { label: 'Pin', pin: true }
  return { label: d.frozen ? 'Untrust' : 'Unpin', pin: false }
}

function ProposalsCard() {
  const view = read(proposals)
  const note = read(proposalNote)
  return (
    <Card
      title="Proposed setups (phone approval)"
      description={'A bot proposes a project\'s settings as an Orca item; the plugin applies it only on your answer "Approve <hash>" from a trusted device, or your click here. Nothing a bot writes is applied.'}
    >
      <Stack gap="sm">
        {view?.notice ? <Callout tone="warning">{view.notice}</Callout> : null}
        {view?.readError ? <Callout tone="warning">{`Items not read: ${view.readError}`}</Callout> : null}
        {(view?.pending ?? []).length === 0 ? (
          <Text muted size="sm">
            {view ? 'No pending proposal.' : 'Reading…'}
          </Text>
        ) : null}
        {(view?.pending ?? []).map((p) => (
          <Stack key={p.hash} gap="xs">
            <Row gap="sm" align="center">
              <Text weight="semibold" size="sm">{`${p.repo}${p.newProject ? ' (new project)' : ''}`}</Text>
              <Badge tone="neutral">{p.hash}</Badge>
              {p.stale ? <Badge tone="warning">stale</Badge> : null}
            </Row>
            <Text size="xs" muted>{`Item #${p.item}${p.bot ? ` from ${p.bot}` : ''} · expires ${p.expiresAt}`}</Text>
            <Code block>{p.changes.map((c) => `${c.field}: ${c.from} → ${c.to}`).join('\n')}</Code>
            <Row gap="sm">
              <Button variant="solid" onPress={() => void decideProposal(p.hash, true)} disabled={p.stale}>
                {`Approve ${p.hash}`}
              </Button>
              <Button variant="ghost" tone="danger" onPress={() => void decideProposal(p.hash, false)}>
                Reject
              </Button>
            </Row>
          </Stack>
        ))}
        <Heading level={3}>Owner devices</Heading>
        <Text size="xs" muted>
          Only answers from a trusted device are applied: one you pinned here, or one Orca saw answering as you before 1 Dec (when phone approval shipped), unless you untrust it. A device first seen later is trusted only once you pin it.
        </Text>
        {(view?.devices ?? []).map((d) => (
          <Row key={d.device} gap="sm" align="center" justify="between">
            <Stack gap="xs">
              <Code>{d.device}</Code>
              <Text size="xs" muted>
                {deviceText(d)}
              </Text>
            </Stack>
            <Button variant="ghost" tone={deviceAction(d).pin ? undefined : 'danger'} onPress={() => void pinDevice(d.device, deviceAction(d).pin)}>
              {deviceAction(d).label}
            </Button>
          </Row>
        ))}
        {view?.frozen && !view.frozen.built ? <Text size="xs" muted>The list of devices paired before 1 Dec is built on the next item read.</Text> : null}
        {view && view.devices.length === 0 ? (
          <Text muted size="sm">
            No owner device seen yet.
          </Text>
        ) : null}
        <Heading level={3}>Audit log</Heading>
        {(view?.log ?? []).length ? <Code block>{(view?.log ?? []).map(logText).join('\n')}</Code> : <Text muted size="sm">Nothing logged yet.</Text>}
        <Row gap="sm" align="center" justify="between">
          <Text muted size="xs">
            {`${view?.logFile ?? 'proposals.log in the plugin store'}${view?.readAt ? ` · items read ${view.readAt}` : ''}`}
          </Text>
          <Button variant="ghost" onPress={() => void refreshProposals(true)}>
            Read items now
          </Button>
        </Row>
        {note ? <Callout tone={note.tone}>{note.text}</Callout> : null}
      </Stack>
    </Card>
  )
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('proposals.changed', () => void refreshProposals()))
  void refreshProposals()
  ctx.subscriptions.push(plugin.on('project.changed', () => void refresh()))
  ctx.subscriptions.push(plugin.on('receivers.changed', () => void refreshReceivers()))
  void refresh()
  void refreshReceivers()
  void refreshBots()
  void plugin
    .request('claim.context')
    .then((answer) => {
      if (answer.repo && !read(repoInput)) set(repoInput, answer.repo)
    })
    .catch(() => undefined)
}

const PROJECT_COLUMNS = [
  { key: 'repo', label: 'Repo' },
  { key: 'rule', label: 'Merge' },
  { key: 'bot', label: 'Dev bot', hideBelow: 'md' as const }
]

function SetUpForm() {
  const found = read(probe)
  const working = read(busy)
  const list = read(bots)
  const approving = found?.protection?.approvingReviews ?? 0
  const ready = found?.status === 'ok'
  const botOptions = [
    { value: NONE, label: 'None yet (propose one)' },
    ...(list?.bots ?? []).map((bot) => ({
      value: bot.name,
      label: found?.servingBots.includes(bot.name) ? `${bot.name} (serves this repo)` : bot.name
    })),
    { value: TYPED, label: 'Type a name…' }
  ]
  const methods = found?.allowedMergeMethods.length ? found.allowedMergeMethods : (['squash', 'merge', 'rebase'] as const)
  return (
    <Card title="Set up project" description="Saved in the plugin's own storage, never in the repo.">
      <Stack gap="sm">
        <Row gap="xs" wrap>
          <Input label="GitHub repo" placeholder="owner/name" value={read(repoInput)} onChange={(v) => set(repoInput, v)} onSubmit={() => readGitHub()} />
          <Input label="Base branch" placeholder="default branch" value={read(baseInput)} onChange={(v) => set(baseInput, v)} onSubmit={() => readGitHub()} />
        </Row>
        <Button icon="search" onPress={() => readGitHub()} disabled={working}>
          Read repo from GitHub
        </Button>
        {found && found.status !== 'ok' ? <Callout tone="danger" title="Can't set this up">{found.reason ?? found.status}</Callout> : null}
        {ready && found ? (
          <Callout tone="neutral" title={`What was read: ${found.repo}@${found.baseBranch}`}>
            <Stack gap="xs">
              {[
                ...(found.protection?.read ?? []),
                `Merge methods the repo allows: ${found.allowedMergeMethods.join(', ') || 'unknown'}`,
                `In Orca: ${found.inOrca === null ? 'unknown' : found.inOrca ? 'yes' : 'no, add it before a dev bot can work it'}`,
                `Bots serving it: ${found.servingBots.join(', ') || 'none'}`
              ].map((line) => (
                <Text key={line} size="sm">
                  {line}
                </Text>
              ))}
            </Stack>
          </Callout>
        ) : null}
        {ready ? (
          <Stack gap="sm">
            <RadioGroup
              label="Merge rule"
              value={approving > 0 ? 'ask' : read(rule)}
              onChange={(v) => set(rule, v as MergeRule)}
              options={[
                { value: 'ask', label: 'Ask before every merge' },
                {
                  value: 'auto-when-green',
                  label: 'Auto-merge when everything is green',
                  description:
                    approving > 0
                      ? `Not available: ${approving} approving review(s) required. You approve, then the merge bot merges.`
                      : 'CI, all checks, reviews resolved, mergeable.',
                  disabled: approving > 0
                }
              ]}
            />
            <Row gap="xs" wrap>
              <Select
                label="Merge method"
                value={read(method)}
                onChange={(v) => set(method, v as MergeMethod)}
                options={methods.map((m) => ({ value: m, label: m }))}
              />
              <Select
                label="Ask the owner via"
                value={read(askVia)}
                onChange={(v) => set(askVia, v as AskVia)}
                options={[
                  { value: 'orca-item', label: 'Orca item' },
                  { value: 'slack', label: 'Slack (later)' }
                ]}
              />
            </Row>
            <Switch label="Delete branch after merge" checked={read(deleteBranch)} onChange={(v) => set(deleteBranch, v)} />
            <Switch label="Loomwright project (merge bot sits on top of Loomwright's auto-merge)" checked={read(loomwright)} onChange={(v) => set(loomwright, v)} />
            <Input
              label={
                read(loomwright)
                  ? 'Also allowed to merge (pr-merge and loomwright@* always are, for Loomwright\'s own auto-merge)'
                  : 'Also allowed to merge (holder ids or prefix* patterns, comma separated; pr-merge always is)'
              }
              placeholder={read(loomwright) ? 'default: loomwright@*' : 'e.g. ci-bot@my-mac'}
              value={read(mergersInput)}
              onChange={(v) => set(mergersInput, v)}
            />
            <Switch
              label="Ask before every agent push (each push needs your one-shot approval below)"
              checked={read(askBeforePush)}
              onChange={(v) => set(askBeforePush, v)}
            />
            <RadioGroup
              label="Required checks"
              value={read(checksMode)}
              onChange={(v) => set(checksMode, v as 'all' | 'listed')}
              orientation="horizontal"
              options={[
                { value: 'all', label: 'All reported checks' },
                { value: 'listed', label: 'Only these' }
              ]}
            />
            {read(checksMode) === 'listed' ? (
              <Input label="Check names (comma separated)" value={read(checksInput)} onChange={(v) => set(checksInput, v)} />
            ) : null}
            {list?.error ? (
              <Callout tone="warning">{`Could not read the bot list (${list.error}). Type the dev bot's name.`}</Callout>
            ) : (
              <Select label="Dev bot" value={read(devBotPick)} onChange={(v) => set(devBotPick, v)} options={botOptions} />
            )}
            {list?.error || read(devBotPick) === TYPED ? (
              <Input label="Dev bot name" placeholder="e.g. lw-dev" value={read(devBotTyped)} onChange={(v) => set(devBotTyped, v)} />
            ) : null}
            <Button onPress={() => save()} disabled={working}>
              Save project
            </Button>
          </Stack>
        ) : null}
      </Stack>
    </Card>
  )
}

/** The owner's switch for each handoff receiver. pr-merge is always shown, off by default; other
 *  bot names are added by name. */
function ReceiversCard() {
  const list = read(receivers)
  const error = read(receiverError)
  const on = list?.receivers ?? []
  const names = [...new Set([...CHECKED_RECEIVERS, ...on.map((r) => r.bot)])]
  return (
    <Card
      title={RECEIVERS_LABEL}
      description="A dev bot or Loomwright hands a finished PR's claim only to a bot switched on here. While a bot is off, every handover to it is refused and the sender keeps the claim. Switch pr-merge on once its owner has lifted its gate."
    >
      <Stack gap="sm">
        {names.map((bot) => {
          const entry = on.find((r) => r.bot === bot)
          return (
            <Stack key={bot} gap="xs">
              <Switch label={`${bot} accepts PR handoffs`} checked={!!entry} disabled={!list} onChange={(v) => void switchReceiver(bot, v)} />
              <Text size="sm" muted>
                {entry ? `On since ${entry.since}` : 'Off: handovers to it are refused'}
              </Text>
            </Stack>
          )
        })}
        <Row gap="sm" align="end">
          <Input label="Another bot that accepts PR handoffs" placeholder="bot name" value={read(receiverInput)} onChange={(v) => set(receiverInput, v)} />
          <Button onPress={() => void switchReceiver(read(receiverInput).trim(), true)} disabled={!read(receiverInput).trim()}>
            Switch on
          </Button>
        </Row>
        {error ? <Callout tone="danger">{error}</Callout> : null}
        {list?.mirrorError ? (
          <Callout tone="warning">{`The bots cannot see this list (${list.mirrorError}), so every handover is refused.`}</Callout>
        ) : null}
        {list?.problems.length ? <Callout tone="warning">{list.problems.join('; ')}</Callout> : null}
        <Text muted size="xs">
          {`The bots read it from ${list?.mirror ?? 'handoff-receivers.json in the plugin store'}. Agents are refused writes there.`}
        </Text>
      </Stack>
    </Card>
  )
}

function NextCard() {
  const done = read(saved)
  if (!done) return null
  return (
    <Card title="Next: bots for this project" description="A plugin cannot create bots or change one. Each step is text to send to a bot; nothing happens until you do.">
      <Stack gap="sm">
        {done.notes.map((note) => (
          <Text key={note} size="sm">
            {note}
          </Text>
        ))}
        {done.next.map((step) => {
          const guide = nextStepGuide(step, done.repo)
          return (
            <Stack key={step.kind} gap="xs">
              <Heading level={3}>{guide.title}</Heading>
              <Text size="sm" muted>
                {guide.description}
              </Text>
              {guide.lines.map((line) => (
                <Stack key={line.where} gap="xs">
                  <Text size="sm">{line.where}</Text>
                  {line.text ? <Code block>{line.text}</Code> : null}
                </Stack>
              ))}
            </Stack>
          )
        })}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const list = read(projects)
  const botList = read(bots)
  const note = read(message)
  const rows: TableRow[] = (list?.projects ?? []).map((p) => ({
    key: p.repo,
    cells: {
      repo: `${p.repo}@${p.baseBranch}`,
      rule: p.effectiveRule === 'ask' ? (p.forcedBy ? 'ask (review required)' : 'ask') : 'auto when green',
      bot: p.devBot ?? '—'
    }
  }))
  const pick = read(selected)[0]
  const picked = list?.projects.find((p) => p.repo === pick)
  const serving = (botList?.bots ?? []).filter((bot) => bot.serves.length > 0)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Projects</Heading>
        <Badge tone={rows.length ? 'accent' : 'neutral'}>{rows.length}</Badge>
      </Row>
      <Table
        label="Set-up projects"
        columns={PROJECT_COLUMNS}
        rows={rows}
        selectionMode="single"
        selected={read(selected)}
        onSelectionChange={({ keys }) => set(selected, keys)}
        emptyText="No project is set up yet."
        maxHeight="sm"
      />
      {picked ? (
        <Card title={picked.repo} description={`Saved ${picked.savedAt}`}>
          <Stack gap="xs">
            <Text size="sm">
              {`Merge: ${picked.effectiveRule}${picked.forcedBy ? ` (chose ${picked.mergeRule}; ${picked.forcedBy})` : ''} · ${picked.mergeMethod}` +
                `${picked.deleteBranch ? ' · delete branch' : ''} · checks: ${picked.requiredChecks === 'all' ? 'all reported' : picked.requiredChecks.join(', ')}` +
                ` · Loomwright: ${picked.loomwright ? 'yes' : 'no'} · ask via ${picked.askVia}`}
            </Text>
            <Text size="sm">
              {`Guard: merges only by ${allowedMergers({ mergers: picked.mergers ?? [], loomwright: picked.loomwright }).join(', ')} · no agent push to ${picked.baseBranch} ` +
                `(direct, force or delete) · ask before push: ${picked.askBeforePush ? 'on' : 'off'}`}
            </Text>
            {picked.askBeforePush ? (
              <Row gap="sm" align="end">
                <Input label="Branch (empty: any but the base)" value={read(approveBranch)} onChange={(v) => set(approveBranch, v)} />
                <Button onPress={() => approvePush(picked.repo)} disabled={read(busy)}>
                  Approve one push
                </Button>
              </Row>
            ) : null}
            <Button variant="ghost" tone="danger" onPress={() => remove(picked.repo)}>
              {`Remove ${picked.repo}`}
            </Button>
          </Stack>
        </Card>
      ) : null}
      <Stack gap="xs">
        <Text weight="semibold" size="sm">
          Bots already serving a project
        </Text>
        {botList?.error ? (
          <Callout tone="warning">{`Could not read the bot list: ${botList.error}. Setup takes a typed bot name instead.`}</Callout>
        ) : serving.length ? (
          <List label="Bots serving a project">
            {serving.map((bot) => (
              <ListItem key={bot.name} icon="bot" title={bot.name} description={`serves ${bot.serves.join(', ')}`} />
            ))}
          </List>
        ) : (
          <Text muted size="sm">
            {botList ? 'No bot names a repo in its description.' : 'Reading bots…'}
          </Text>
        )}
      </Stack>
      <Separator />
      <ProposalsCard />
      <Separator />
      <ReceiversCard />
      <Separator />
      <SetUpForm />
      {note ? <Callout tone={note.tone}>{note.text}</Callout> : null}
      <NextCard />
      {list?.storeError ? <Callout tone="warning">{list.storeError}</Callout> : null}
      <Text muted size="xs">
        {`Stored in ${list?.storeDir ?? 'the plugin storage'}/storage.json. Agents are refused writes there.`}
      </Text>
    </Stack>
  )
}
