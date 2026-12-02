// Work: who is working what, per project set up in the Projects panel. Read-only: every value
// comes from `work.status` (src/work-worker.ts): the bot list, GitHub's open PRs and claim markers,
// and the handoff log the dev bot's CLIs append to. Nothing here takes, releases or hands a claim.
// Warnings first. Refresh: on open, every refreshSeconds (≥ 60) while visible, and on press.
// Above it all, the daily usage budget's strip (`budget.status`, docs/BUDGET.md): read-only too,
// except the owner's answer to the one-time import offer from the temporary scripts.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  Heading,
  Link,
  plugin,
  read,
  RelativeTime,
  Row,
  Stack,
  set,
  Text,
  type PanelContext
} from 'orca'
import { ago, handoffLine, type BotPresence, type PrWork, type ProjectWork, type WorkWarning } from './work'
import type { WorkStatus } from './work-protocol'
import type { BudgetStatus } from './budget-protocol'
import { budgetView, importOffer } from './budget-view'
import type { BillingStatus } from './billing-protocol'
import { billingView } from './billing-view'

const status = atom<WorkStatus | null>(null)
const error = atom<string | null>(null)
const loading = atom(false)
const budget = atom<BudgetStatus | null>(null)
const budgetError = atom<string | null>(null)
const offerHidden = atom(false)
const billing = atom<BillingStatus | null>(null)
const billingError = atom<string | null>(null)

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function refresh(force = false): Promise<void> {
  if (read(loading)) return
  set(loading, true)
  try {
    set(budget, await plugin.request('budget.status', undefined, { timeoutMs: 30_000 }))
    set(budgetError, null)
  } catch (e) {
    set(budgetError, `Could not read the daily budget: ${errorText(e)}`)
  }
  try {
    set(billing, await plugin.request('billing.status', undefined, { timeoutMs: 10_000 }))
    set(billingError, null)
  } catch (e) {
    set(billingError, `Could not read billing per bot: ${errorText(e)}`)
  }
  try {
    set(status, await plugin.request('work.status', force ? { force: true } : undefined, { timeoutMs: 90_000 }))
    set(error, null)
  } catch (e) {
    set(error, `Could not read who is working what: ${errorText(e)}`)
  } finally {
    set(loading, false)
  }
}

export function setup(ctx: PanelContext): () => void {
  void refresh()
  let timer: ReturnType<typeof setInterval> | null = null
  let every = 0
  const arm = (seconds: number) => {
    if (timer && seconds === every) return
    if (timer) clearInterval(timer)
    every = seconds
    timer = setInterval(() => {
      if (read(ctx.visible)) void refresh()
      const next = read(status)?.refreshSeconds
      if (next && next !== every) arm(Math.max(60, next))
    }, seconds * 1000)
    ;(timer as { unref?: () => void }).unref?.()
  }
  arm(60)
  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  ctx.signal.addEventListener('abort', stop)
  return stop
}

async function answerImport(accept: boolean): Promise<void> {
  set(offerHidden, true)
  if (!accept) return
  try {
    await plugin.request('budget.import', { accept: true })
  } catch (e) {
    set(budgetError, `Import failed: ${errorText(e)}`)
  }
  await refresh(true)
}

function BudgetStrip() {
  const s = read(budget)
  const failed = read(budgetError)
  if (!s) return failed ? <Callout tone="warning">{failed}</Callout> : null
  const view = budgetView(s)
  const offer = read(offerHidden) ? null : importOffer(s)
  return (
    <Stack gap="xs">
      {failed ? <Callout tone="warning">{failed}</Callout> : null}
      {view.alerts.map((a) => (
        <Callout key={a.text} tone={a.tone === 'danger' ? 'danger' : 'warning'}>
          {a.text}
        </Callout>
      ))}
      {view.lines.map((line) => (
        <Text key={line} size="sm">
          {line}
        </Text>
      ))}
      {offer ? (
        <Row gap="xs" wrap>
          <Text size="sm">{offer}</Text>
          <Button variant="solid" onPress={() => answerImport(true)}>
            Import
          </Button>
          <Button variant="ghost" onPress={() => answerImport(false)}>
            Not now
          </Button>
        </Row>
      ) : null}
      {view.notes.map((n) => (
        <Text key={n} muted size="xs">
          {n}
        </Text>
      ))}
    </Stack>
  )
}

/** Billing per bot (docs/BUDGET.md "Billing source per bot"): read-only, one row per bot. */
function BillingSection() {
  const s = read(billing)
  const failed = read(billingError)
  if (!s) return failed ? <Text muted size="xs">{failed}</Text> : null
  const view = billingView(s)
  return (
    <Stack gap="xs">
      {view.alerts.map((a) => (
        <Callout key={a.text} tone={a.tone}>
          {a.text}
        </Callout>
      ))}
      {view.rows.length ? (
        <Collapsible title={`Billing per bot: ${view.rows.filter((r) => r.source === 'api-key').length} of ${view.rows.length} on the API key`}>
          <Stack gap="xs">
            {view.rows.map((r) => (
              <Stack key={r.bot} gap="none">
                <Row gap="xs" wrap>
                  <Text size="sm">{r.bot}</Text>
                  <Badge tone={r.source === 'api-key' ? 'accent' : 'neutral'}>{r.source}</Badge>
                  <Text muted size="xs">
                    {r.detail}
                  </Text>
                </Row>
                {r.warnings.map((w) => (
                  <Text key={w} muted size="xs">
                    {w}
                  </Text>
                ))}
              </Stack>
            ))}
          </Stack>
        </Collapsible>
      ) : null}
      {view.notes.map((n) => (
        <Text key={n} muted size="xs">
          {n}
        </Text>
      ))}
    </Stack>
  )
}

function Warnings({ list }: { list: WorkWarning[] }) {
  if (!list.length) return null
  const urgent = list.some((w) => w.kind === 'no-pr-merge' || w.kind === 'parked-unheld')
  return (
    <Callout tone={urgent ? 'danger' : 'warning'} title={`${list.length} need${list.length === 1 ? 's' : ''} attention`}>
      <Stack gap="xs">
        {list.map((w) => (
          <Text key={`${w.repo}-${w.pr}-${w.kind}`} size="sm">
            {`${w.repo}: ${w.text}`}
          </Text>
        ))}
      </Stack>
    </Callout>
  )
}

function Bot({ label, bot }: { label: string; bot: BotPresence }) {
  if (!bot.name) {
    return (
      <Row gap="xs">
        <Text size="sm">{`${label}:`}</Text>
        <Text muted size="sm">none set up</Text>
      </Row>
    )
  }
  return (
    <Row gap="xs">
      <Text size="sm">{`${label}: ${bot.name}`}</Text>
      <Badge tone={bot.exists === true ? 'success' : bot.exists === false ? 'danger' : 'neutral'}>
        {bot.exists === true ? 'exists' : bot.exists === false ? 'not in bot list' : 'unknown'}
      </Badge>
      {bot.source === 'bot-list' ? <Text muted size="xs">from its description</Text> : null}
    </Row>
  )
}

function claimText(p: PrWork): string {
  if (p.claimRead === 'error') return `claim unreadable: ${p.claimError ?? 'GitHub error'}`
  if (p.claimRead === 'not-read') return 'no claim label'
  if (!p.claim) return 'unclaimed'
  const lease = p.claim.live ? `${ago(p.claim.minutesLeft)} left` : `expired ${ago(p.claim.minutesLeft)} ago`
  return `${p.claim.holder} (${p.claim.kind}) · ${lease}`
}

function Pr({ p, now }: { p: PrWork; now: number }) {
  const line = handoffLine(p.handoffs, now)
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        <Link href={p.url}>{`#${p.pr}`}</Link>
        <Text size="sm" weight="semibold">
          {p.title}
        </Text>
        {p.draft ? <Badge tone="neutral">draft</Badge> : null}
        {p.handedToPrMerge ? <Badge tone="accent">handed to pr-merge</Badge> : null}
        {p.parked ? <Badge tone="warning">loomwright:parked</Badge> : null}
      </Row>
      <Text size="sm" tone={p.claim && !p.claim.live ? 'warning' : undefined} muted={!p.claim}>
        {claimText(p)}
      </Text>
      {line ? (
        <Text muted size="xs">
          {line}
        </Text>
      ) : null}
    </Stack>
  )
}

function Project({ w, now }: { w: ProjectWork; now: number }) {
  const claimed = w.prs.filter((p) => p.claimRead !== 'not-read' || p.handoffs)
  const others = w.prs.filter((p) => p.claimRead === 'not-read' && !p.handoffs)
  return (
    <Card title={w.repo}>
      <Stack gap="sm">
        <Bot label="Dev bot" bot={w.devBot} />
        <Bot label="Merge bot" bot={{ name: 'pr-merge', source: null, exists: w.prMerge.exists }} />
        {w.error ? <Text tone="warning" size="sm">{w.error}</Text> : null}
        {!w.error && w.prs.length === 0 ? (
          <Text muted size="sm">
            No open PRs.
          </Text>
        ) : null}
        {claimed.map((p) => (
          <Pr key={p.pr} p={p} now={now} />
        ))}
        {others.length ? (
          <Collapsible title={`${others.length} other open PR(s), no claim label`}>
            <Stack gap="sm">
              {others.map((p) => (
                <Pr key={p.pr} p={p} now={now} />
              ))}
            </Stack>
          </Collapsible>
        ) : null}
        {w.morePrs ? <Text muted size="xs">{`${w.morePrs} more open PR(s) not shown`}</Text> : null}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const s = read(status)
  const failed = read(error)
  const busy = read(loading)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Who is working what</Heading>
        <Button icon="refresh" variant="ghost" onPress={() => refresh(true)} disabled={busy}>
          Refresh
        </Button>
      </Row>
      <BudgetStrip />
      <BillingSection />
      {failed ? <Callout tone="danger">{failed}</Callout> : null}
      <Warnings list={s?.warnings ?? []} />
      {s?.botsError ? (
        <Callout tone="warning" title="Bot list unreadable">
          {`orca bot list failed, so whether the bots exist is unknown: ${s.botsError}`}
        </Callout>
      ) : null}
      {s && s.projects.length === 0 ? (
        <Text muted size="sm">
          No project is set up. Set one up in the Projects panel.
        </Text>
      ) : null}
      {(s?.projects ?? []).map((w) => (
        <Project key={w.repo} w={w} now={s!.refreshedAt} />
      ))}
      {s ? (
        <Stack gap="xs">
          <Text muted size="xs">
            {s.log.error
              ? `Handoff log unreadable${s.log.file ? ` (${s.log.file})` : ''}: ${s.log.error}`
              : s.log.missing
                ? `No handoff log yet (${s.log.file}): rounds and replies show once a dev bot runs handoff-step.js.`
                : `Handoff log: ${s.log.entries} entr${s.log.entries === 1 ? 'y' : 'ies'}${s.log.skipped ? `, ${s.log.skipped} unreadable line(s) skipped` : ''} (${s.log.file})`}
          </Text>
          <Text muted size="xs">
            {'Read-only · refreshed '}
            <RelativeTime at={s.refreshedAt} />
            {` · every ${s.refreshSeconds}s while open`}
          </Text>
        </Stack>
      ) : (
        <Text muted size="sm">
          Reading projects, PRs and claims…
        </Text>
      )}
    </Stack>
  )
}
