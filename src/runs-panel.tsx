// Runs: what Loomwright says its runs are doing, per Loomwright project on this machine. Read-only:
// every value comes from `runs.status` (src/runs-worker.ts), which runs Loomwright's own
// `lane-status --list/--json/--inbox/--resources` and `status-line.sh --json` (or, on an older
// Loomwright, the calls before them). Nothing here starts, stops or edits a run.
// Refresh: on open, every `statusRefreshSeconds` (≥ 30) while the panel is visible, and on press.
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
  type PanelContext,
  type Tone
} from 'orca'
import { machineLine, prLabel, runView, statusLineText, warnings, type LaneView, type Warning, type WarningKind } from './loomwright'
import type { ProjectRuns, RunReport, RunsStatus } from './runs-protocol'

const status = atom<RunsStatus | null>(null)
const error = atom<string | null>(null)
const loading = atom(false)

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export async function refresh(force = false): Promise<void> {
  if (read(loading)) return
  set(loading, true)
  try {
    set(status, await plugin.request('runs.status', force ? { force: true } : undefined, { timeoutMs: 60_000 }))
    set(error, null)
  } catch (e) {
    set(error, `Could not read Loomwright status: ${errorText(e)}`)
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
      if (next && next !== every) arm(next)
    }, seconds * 1000)
    // Never what keeps a process alive (tests, a closing panel): the panel's own lifetime is ctx.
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

const RUN_TONE: Record<string, Tone> = { running: 'accent', active: 'accent', paused: 'warning', done: 'neutral', finished: 'neutral' }

const STATE_TONE: Record<string, Tone> = {
  running: 'accent',
  merged: 'success',
  done: 'success',
  removed: 'neutral',
  abandoned: 'neutral',
  awaiting_input: 'warning',
  answer_pending: 'warning',
  scope_hold: 'warning',
  ready_for_release: 'warning',
  awaiting_merge: 'warning',
  held_for_load: 'warning',
  rate_limit: 'warning'
}

function toneOf(state: string): Tone {
  return STATE_TONE[state] ?? (state === 'created' ? 'neutral' : 'danger')
}

const KIND_ORDER: WarningKind[] = ['needs-you', 'drain-died', 'stuck', 'rate-limit', 'parked', 'machine']

function WarningBox({ list }: { list: (Warning & { repo: string | null })[] }) {
  if (!list.length) return null
  const urgent = list.some((w) => w.kind === 'drain-died' || w.kind === 'stuck')
  return (
    <Callout tone={urgent ? 'danger' : 'warning'} title={`${list.length} need${list.length === 1 ? 's' : ''} attention`}>
      <Stack gap="xs">
        {list.map((w, i) => (
          <Text key={`${w.repo}-${w.kind}-${w.lane ?? ''}-${i}`} size="sm">
            {`${w.repo ? `${w.repo}: ` : ''}${w.text}`}
          </Text>
        ))}
      </Stack>
    </Callout>
  )
}

function PrLink({ url }: { url: string | null }) {
  if (!url) return <Text muted size="sm">no PR</Text>
  return <Link href={url}>{prLabel(url)}</Link>
}

function Lane({ lane }: { lane: LaneView }) {
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        <Text weight="semibold" size="sm">
          {lane.lane}
        </Text>
        <Badge tone={toneOf(lane.state)}>{lane.state}</Badge>
        <PrLink url={lane.pr} />
        {lane.prState ? <Text muted size="sm">{lane.prState}</Text> : null}
      </Row>
      {lane.item ? (
        <Text muted size="xs">
          {lane.item}
        </Text>
      ) : null}
      {lane.steps.length ? <Text size="sm">{lane.stepsLine}</Text> : <Text muted size="sm">no step timeline reported</Text>}
      {lane.reason ? (
        <Text muted size="xs">
          {lane.reason}
        </Text>
      ) : null}
    </Stack>
  )
}

function Run({ r }: { r: RunReport }) {
  const run = r.lanes ? runView(r.lanes) : null
  const lanes = run?.lanes ?? []
  const id = run?.runId ?? r.entry?.parent_run_id ?? null
  return (
    <Stack gap="xs">
      {r.laneError ? <Text tone="warning" size="sm">{`lane-status${id ? ` ${id}` : ''}: ${r.laneError}`}</Text> : null}
      {r.extrasError ? <Text tone="warning" size="sm">{`lane-status --inbox/--resources: ${r.extrasError}`}</Text> : null}
      {r.lanes && !run ? (
        <Text muted size="sm">
          No lane runs (lane-status found no lane table).
        </Text>
      ) : null}
      {run ? (
        <Stack gap="xs">
          <Row gap="xs" wrap>
            <Text weight="semibold">{run.runId}</Text>
            <Badge tone={RUN_TONE[run.status] ?? 'neutral'}>{run.status}</Badge>
            {run.parkReason ? <Text muted size="sm">{run.parkReason}</Text> : null}
          </Row>
          {run.startedAt ? <Text muted size="xs">{`started ${run.startedAt}`}</Text> : null}
          {run.waves.map((w, i) => (
            <Row key={`wave-${w.wave ?? 'x'}-${i}`} gap="xs" wrap>
              <Text size="sm">{w.wave !== null ? `Wave ${w.wave}` : 'Wave (hand-built)'}</Text>
              <PrLink url={w.pr} />
              <Badge tone={w.state === 'merged' ? 'success' : w.state === 'open' ? 'accent' : 'neutral'}>{w.state}</Badge>
              {w.lanes.length ? <Text muted size="sm">{w.lanes.join(', ')}</Text> : null}
            </Row>
          ))}
          {run.nextWave ? (
            <Text muted size="sm">{`Wave ${run.nextWave.wave ?? '?'} not built yet: ${run.nextWave.lanes.join(', ')}`}</Text>
          ) : null}
          {run.finished ? (
            <Collapsible title={`${lanes.length} lane(s), all finished`}>
              <Stack gap="sm">
                {lanes.map((lane) => (
                  <Lane key={lane.lane} lane={lane} />
                ))}
              </Stack>
            </Collapsible>
          ) : (
            lanes.map((lane) => <Lane key={lane.lane} lane={lane} />)
          )}
        </Stack>
      ) : null}
    </Stack>
  )
}

function Project({ p }: { p: ProjectRuns }) {
  const title = p.repo ?? p.path ?? 'project'
  const supervisor = p.statusJson ? statusLineText(p.statusJson) : p.statusLine
  return (
    <Card title={title} description={p.path ?? 'no checkout in Orca'}>
      <Stack gap="sm">
        {supervisor ? (
          <Text size="sm">{`Supervisor: ${supervisor}`}</Text>
        ) : p.statusError ? (
          <Text tone="warning" size="sm">{`status-line.sh failed: ${p.statusError}`}</Text>
        ) : null}
        {p.listError ? <Text tone="warning" size="sm">{`lane-status: ${p.listError}`}</Text> : null}
        {p.discovery === 'list' && p.runs.length === 0 ? (
          <Text muted size="sm">
            No running or paused lane run (lane-status --list).
          </Text>
        ) : null}
        {p.runs.map((r, i) => (
          <Run key={r.entry?.parent_run_id ?? r.lanes?.parent_run_id ?? `run-${i}`} r={r} />
        ))}
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const s = read(status)
  const failed = read(error)
  const busy = read(loading)
  const projects = s?.projects ?? []
  const unsorted = projects.flatMap((p) => {
    const runs = p.runs.length ? p.runs : [null]
    // The Supervisor's line belongs to the project, not a run: read it with the first run only.
    return runs.flatMap((r, i) =>
      warnings(r?.lanes ?? null, i === 0 ? p.statusLine : null, { inbox: r?.inbox, resources: r?.resources, statusJson: i === 0 ? p.statusJson : null }).map((w) => ({
        ...w,
        repo: p.repo
      }))
    )
  })
  // Most urgent first across every project and run (a stable sort keeps each kind's own order).
  const all = [...unsorted].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
  const withMachine = projects.flatMap((p) => p.runs).find((r) => r.lanes?.machine)
  const machine = machineLine(withMachine?.lanes ?? null, withMachine?.resources ?? null)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Loomwright runs</Heading>
        <Button icon="refresh" variant="ghost" onPress={() => refresh(true)} disabled={busy}>
          Refresh
        </Button>
      </Row>
      {failed ? <Callout tone="danger">{failed}</Callout> : null}
      {s && !s.loomwright ? (
        <Callout tone="warning" title="Loomwright is not installed">
          {s.reason ?? 'Loomwright was not found.'}
        </Callout>
      ) : null}
      {s?.upgradeNotice ? (
        <Callout tone="accent" title={s.upgradeNotice}>
          {`This Loomwright has no machine-readable form of: ${[...new Set(projects.flatMap((p) => p.fallbacks))].join(', ')}. The panel shows what the older calls report instead.`}
        </Callout>
      ) : null}
      <WarningBox list={all} />
      {s?.loomwright && s.projects.length === 0 ? (
        <Text muted size="sm">
          No Loomwright project here: no Orca project has a .supervisor/ folder, and none is set up with Loomwright on.
        </Text>
      ) : null}
      {projects.map((p) => (
        <Project key={p.path ?? p.repo ?? 'x'} p={p} />
      ))}
      {machine ? <Text muted size="xs">{`Machine: ${machine}`}</Text> : null}
      {s ? (
        <Text muted size="xs">
          {`Loomwright ${s.loomwright?.version ?? 'not installed'} · read-only · refreshed `}
          <RelativeTime at={s.refreshedAt} />
          {` · every ${s.refreshSeconds}s while open`}
        </Text>
      ) : (
        <Text muted size="sm">
          Reading Loomwright status…
        </Text>
      )}
    </Stack>
  )
}
