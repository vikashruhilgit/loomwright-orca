// "Set up project": per-project settings for the merge bot, kept in the plugin's own storage.
// Every action is a plugin.request to src/worker.ts (which reads GitHub and `orca bot list`); this
// file holds no validation of its own beyond what the form needs to draw.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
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
import type { AskVia, MergeMethod, MergeRule, NextStep, RepoProbe } from './project'
import type { BotList, ProjectList } from './protocol'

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
const saved = atom<{ notes: string[]; next: NextStep[]; repo: string } | null>(null)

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
        askVia: read(askVia)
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

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('project.changed', () => void refresh()))
  void refresh()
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

function nextText(step: NextStep): { title: string; description: string } {
  if (step.kind === 'adopt-dev-bot') return { title: `Dev bot: ${step.bot}`, description: 'Adopt the existing bot for this project.' }
  if (step.kind === 'propose-dev-bot') return { title: `Propose dev bot ${step.name}`, description: 'A Create bot card the owner presses.' }
  return { title: `Propose the shared ${step.name} bot`, description: 'Once, for every project.' }
}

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

function NextCard() {
  const done = read(saved)
  if (!done) return null
  return (
    <Card title="Next: bots for this project" description="Not built yet: Create bot cards come in a later piece. Nothing is created now.">
      <Stack gap="sm">
        {done.notes.map((note) => (
          <Text key={note} size="sm">
            {note}
          </Text>
        ))}
        <List label="Next steps">
          {done.next.map((step) => {
            const text = nextText(step)
            return <ListItem key={step.kind} icon="bot" title={text.title} description={text.description} />
          })}
        </List>
        <Button variant="ghost" disabled tooltip="Comes with the Create bot cards (pieces B and C)">
          Propose dev bot / pr-merge bot
        </Button>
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
      <SetUpForm />
      {note ? <Callout tone={note.tone}>{note.text}</Callout> : null}
      <NextCard />
      <Text muted size="xs">
        {`Stored in ${list?.storeDir ?? 'the plugin storage'}/storage.json. Agents are refused writes there.`}
      </Text>
    </Stack>
  )
}
