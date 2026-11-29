// Claims on the open repo's PRs, and take / check / release by PR number. Every action is a
// plugin.request to src/worker.ts, which talks to GitHub; this file holds no claim logic.
import {
  atom,
  Badge,
  Button,
  Callout,
  Heading,
  Input,
  plugin,
  read,
  Row,
  set,
  Stack,
  Table,
  Text,
  type PanelContext,
  type TableRow
} from 'orca'
import { parseLeaseUntil } from './claim'
import type { ClaimContext, ClaimList } from './protocol'

const context = atom<ClaimContext | null>(null)
const list = atom<ClaimList | null>(null)
const loading = atom(false)
/** A repo typed by hand, kept across panel runs; empty follows the focused workspace. */
const repoOverride = atom('repoOverride', '', { persist: 'plugin' })
const prInput = atom('')
const message = atom<{ tone: 'success' | 'warning' | 'danger' | 'neutral'; text: string } | null>(null)
const selected = atom<string[]>([])

function repo(): string {
  return read(repoOverride).trim() || read(context)?.repo || ''
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refresh(): Promise<void> {
  const target = repo()
  if (!target) return
  set(loading, true)
  try {
    set(list, await plugin.request('claim.list', { repo: target }, { timeoutMs: 60_000 }))
  } catch (error) {
    set(message, { tone: 'danger', text: `Could not read claims: ${errorText(error)}` })
  } finally {
    set(loading, false)
  }
}

function prNumber(): number | null {
  const value = Number(read(prInput).trim().replace(/^#/, ''))
  return Number.isInteger(value) && value > 0 ? value : null
}

async function act(kind: 'take' | 'check' | 'release', pr: number | null = prNumber()): Promise<void> {
  const target = repo()
  if (!target || pr === null) {
    set(message, { tone: 'warning', text: 'Enter a PR number (and a repo when no workspace is focused).' })
    return
  }
  set(loading, true)
  try {
    if (kind === 'take') {
      const result = await plugin.request('claim.take', { repo: target, pr }, { timeoutMs: 60_000 })
      set(
        message,
        result.ok
          ? { tone: 'success', text: `${result.renewed ? 'Renewed' : 'Took'} ${target}#${pr} until ${result.claim.leaseUntil}.` }
          : { tone: 'danger', text: `Refused (${result.reason}): held by ${result.heldBy.holder} (${result.heldBy.kind}) until ${result.heldBy.leaseUntil}.` }
      )
    } else if (kind === 'check') {
      const result = await plugin.request('claim.check', { repo: target, pr }, { timeoutMs: 60_000 })
      set(
        message,
        result.status === 'held'
          ? { tone: 'warning', text: `${target}#${pr} is held by ${result.claim.holder} (${result.claim.kind}) until ${result.claim.leaseUntil}.` }
          : { tone: 'neutral', text: `${target}#${pr} is free${result.expired.length ? ` (${result.expired.length} expired marker(s))` : ''}.` }
      )
    } else {
      const result = await plugin.request('claim.release', { repo: target, pr }, { timeoutMs: 60_000 })
      set(
        message,
        result.released
          ? { tone: 'success', text: `Released ${target}#${pr}.` }
          : { tone: 'neutral', text: `You held no claim on ${target}#${pr}.` }
      )
    }
  } catch (error) {
    set(message, { tone: 'danger', text: errorText(error) })
  } finally {
    set(loading, false)
  }
  await refresh()
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('claim.changed', (payload) => {
      if (payload.repo === repo()) void refresh()
    })
  )
  void plugin
    .request('claim.context')
    .then((answer) => {
      set(context, answer)
      return refresh()
    })
    .catch((error) => set(message, { tone: 'danger', text: errorText(error) }))
}

const COLUMNS = [
  { key: 'pr', label: 'PR', width: 'xs' as const },
  { key: 'title', label: 'Title', hideBelow: 'md' as const },
  { key: 'holder', label: 'Holder' },
  { key: 'lease', label: 'Lease', width: 'sm' as const }
]

export default function Panel() {
  const ctx = read(context)
  const claims = read(list)
  const note = read(message)
  const busy = read(loading)
  const target = repo()
  const rows: TableRow[] = (claims?.rows ?? []).map((row) => ({
    key: String(row.pr),
    cells: {
      pr: `#${row.pr}`,
      title: row.title,
      holder: `${row.holder}${row.mine ? ' (you)' : ''} · ${row.kind}`,
      lease: row.live ? { type: 'relative', at: parseLeaseUntil(row.leaseUntil) ?? 0, format: 'short' } : 'expired'
    }
  }))
  const pick = read(selected)[0]
  const pickedRow = claims?.rows.find((row) => String(row.pr) === pick)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>PR claims</Heading>
        <Badge tone={rows.length ? 'warning' : 'neutral'}>{rows.length}</Badge>
      </Row>
      <Input
        label="Repository"
        placeholder={ctx?.repo ?? 'owner/repo'}
        value={read(repoOverride)}
        onChange={(value) => set(repoOverride, value)}
        onSubmit={() => void refresh()}
      />
      <Text muted size="xs">
        {target ? `Showing ${target}` : 'No GitHub repo for the focused workspace; type one.'} · you
        are {ctx?.holder ?? '…'}
      </Text>
      <Table
        label="Claimed pull requests"
        columns={COLUMNS}
        rows={rows}
        loading={busy}
        selectionMode="single"
        selected={read(selected)}
        onSelectionChange={({ keys }) => set(selected, keys)}
        emptyText={claims?.error ? `GitHub: ${claims.error}` : 'No PR in this repo is claimed.'}
        maxHeight="md"
      />
      {pickedRow?.mine ? (
        <Button variant="ghost" tone="danger" onPress={() => act('release', pickedRow.pr)}>
          {`Release #${pickedRow.pr}`}
        </Button>
      ) : null}
      <Row gap="xs">
        <Input
          label="PR number"
          labelHidden
          placeholder="PR #"
          value={read(prInput)}
          onChange={(value) => set(prInput, value)}
        />
        <Button onPress={() => act('take')} disabled={busy}>
          Take
        </Button>
        <Button variant="ghost" onPress={() => act('check')} disabled={busy}>
          Check
        </Button>
        <Button variant="ghost" onPress={() => act('release')} disabled={busy}>
          Release
        </Button>
      </Row>
      {note ? <Callout tone={note.tone}>{note.text}</Callout> : null}
      <Row justify="between">
        <Text muted size="xs">
          Guard: {ctx ? `${ctx.guard.claims} live claim(s) across ${ctx.guard.repos.length} repo(s)` : '…'}
        </Text>
        <Button variant="ghost" size="sm" icon="refresh" onPress={() => refresh()} disabled={busy}>
          Refresh
        </Button>
      </Row>
    </Stack>
  )
}
