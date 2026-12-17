import {
  atom,
  Badge,
  Button,
  Card,
  Heading,
  plugin,
  read,
  Row,
  Select,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import { sortBots, type BotSortMode } from './pacing'
import type {
  BotQuotaCard,
  PacingStatus,
  PoolSummary,
  QuotaSnapshot,
  RefreshIntervalMinutes,
  WindowMetric
} from './protocol'

const REFRESH_INTERVAL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '0', label: 'Manual' },
  { value: '5', label: 'Every 5 min' },
  { value: '15', label: 'Every 15 min' },
  { value: '30', label: 'Every 30 min' },
  { value: '60', label: 'Every 60 min' },
  { value: '120', label: 'Every 120 min' }
]

type FilterMode = 'all' | 'active' | 'pools'

const snapshot = atom<QuotaSnapshot | null>(null)
const loading = atom<boolean>(false)
const filterMode = atom<FilterMode>('all')
const sortMode = atom<BotSortMode>('az')
const showAssign = atom<boolean>(false)
const showSettings = atom<boolean>(false)

function statusTone(status: PacingStatus): 'neutral' | 'accent' | 'success' | 'warning' | 'danger' {
  switch (status) {
    case 'Wait reset':
    case 'Malformed':
      return 'danger'
    case 'Throttle':
    case 'Stale':
    case 'Unknown':
      return 'warning'
    case 'On pace':
      return 'accent'
    case 'Surplus':
      return 'success'
    case 'Ready':
    case 'Free/Local':
    default:
      return 'neutral'
  }
}

function WindowBlock({ w }: { w: WindowMetric }) {
  const used = w.usedPct === null ? '?' : `${w.usedPct}%`
  const rem = w.remainingPct === null ? '?' : `${w.remainingPct}%`
  const delta =
    w.deltaPct === null ? '' : ` (${w.deltaPct >= 0 ? '+' : ''}${w.deltaPct}%)`

  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Text weight="medium" size="xs">
          {w.window} · {w.pool}
        </Text>
        <Badge tone={statusTone(w.status)}>
          {w.status}
          {delta}
        </Badge>
      </Row>
      <Text size="xs">
        Used {used} · Left {rem}
      </Text>
      <Text muted size="xs">
        Reset {w.resetLocal} · {w.freshness} ({w.freshnessAgeLabel})
      </Text>
    </Stack>
  )
}

async function refresh(): Promise<void> {
  set(loading, true)
  try {
    const fresh = await plugin.request('quota.refresh')
    set(snapshot, fresh)
  } finally {
    set(loading, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('quota.changed', (next) => set(snapshot, next)))
  set(loading, true)
  void plugin
    .request('quota.get')
    .then((data) => set(snapshot, data))
    .finally(() => set(loading, false))
}

async function setAssignment(botId: string, botName: string, poolKey: string): Promise<void> {
  const updated = await plugin.request('quota.setAssignment', { botId, botName, poolKey })
  set(snapshot, updated)
}

async function setRefreshInterval(minutes: RefreshIntervalMinutes): Promise<void> {
  const updated = await plugin.request('quota.setRefreshInterval', { minutes })
  set(snapshot, updated)
}

function formatBotSubtitle(card: BotQuotaCard): string {
  const parts: string[] = []
  const add = (val: string | undefined) => {
    const v = val?.trim()
    if (!v || v.toLowerCase() === 'default' || v.toLowerCase() === 'unverified') return
    if (!parts.some((p) => p.toLowerCase() === v.toLowerCase())) {
      parts.push(v)
    }
  }
  add(card.provider)
  if (card.account !== 'local') {
    add(card.account)
  }
  if (
    card.poolLabel &&
    card.poolLabel.toLowerCase() !== card.provider.toLowerCase() &&
    card.poolLabel.toLowerCase() !== `${card.provider} (${card.account})`.toLowerCase()
  ) {
    add(card.poolLabel)
  }
  return parts.join(' · ')
}

function formatPoolSubtitle(pool: PoolSummary): string {
  const parts: string[] = []
  const add = (val: string | undefined) => {
    const v = val?.trim()
    if (!v || v.toLowerCase() === 'default') return
    if (!parts.some((p) => p.toLowerCase() === v.toLowerCase())) {
      parts.push(v)
    }
  }
  add(pool.provider)
  add(pool.account)
  add(pool.pool)
  const base = parts.join(' · ')
  return pool.mappedBots.length > 0 ? `${base} · bots: ${pool.mappedBots.join(', ')}` : `${base} · unmapped`
}

function BotCard({
  card,
  showAssignControl,
  currentAssignment,
  poolOptions
}: {
  card: BotQuotaCard
  showAssignControl: boolean
  currentAssignment: string
  poolOptions: readonly { value: string; label: string }[]
}) {
  return (
    <Card>
      <Stack gap="sm">
        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs" wrap>
            <Text weight="semibold">{card.bot}</Text>
            <Row gap="xs" wrap>
              <Badge tone={statusTone(card.overallStatus)}>{card.overallStatus}</Badge>
              {card.freshness === 'Stale' && card.overallStatus !== 'Stale' && (
                <Badge tone="warning">Stale</Badge>
              )}
            </Row>
          </Row>
          <Text muted size="xs">
            {formatBotSubtitle(card)}
          </Text>
          {card.model && (
            <Text muted size="xs">
              Model: {card.model}
            </Text>
          )}
          {showAssignControl && (
            <Select
              label={`Assign ${card.bot}`}
              labelHidden
              value={currentAssignment}
              options={poolOptions}
              onChange={(poolKey) => void setAssignment(card.botId, card.bot, poolKey)}
            />
          )}
        </Stack>
        {card.windows.length > 0 ? (
          <Stack gap="sm">
            {card.windows.map((w) => (
              <WindowBlock key={`${card.botId}-${w.seriesKey}`} w={w} />
            ))}
          </Stack>
        ) : (
          <Text muted size="xs">
            {card.note ?? (card.isFreeLocal ? 'Local / free tier (no Orca quota pool)' : 'No readings')}
          </Text>
        )}
      </Stack>
    </Card>
  )
}

function PoolCard({ pool }: { pool: PoolSummary }) {
  return (
    <Card>
      <Stack gap="sm">
        <Stack gap="xs">
          <Row justify="between" align="center" gap="xs" wrap>
            <Text weight="semibold">{pool.label}</Text>
            <Badge tone={statusTone(pool.overallStatus)}>{pool.overallStatus}</Badge>
          </Row>
          <Text muted size="xs">
            {formatPoolSubtitle(pool)}
          </Text>
        </Stack>
        <Stack gap="sm">
          {pool.windows.map((w) => (
            <WindowBlock key={w.seriesKey} w={w} />
          ))}
        </Stack>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const data = read(snapshot)
  const isBusy = read(loading)
  const mode = read(filterMode)

  const bots = data?.bots ?? []
  const sort = read(sortMode)
  const assignOpen = read(showAssign)
  const settingsOpen = read(showSettings)
  const filteredBots = sortBots(
    mode === 'active' ? bots.filter((b) => !b.isFreeLocal) : bots,
    sort
  )
  const poolOptions = [
    { value: 'auto', label: 'Pool: Auto (live Orca DB)' },
    { value: 'free/local', label: 'Pool: local/free' },
    ...(data?.pools ?? []).map((p) => ({ value: p.seriesGroup, label: `Pool: ${p.label}` }))
  ]

  const allWindows = (data?.pools ?? []).flatMap((p) => p.windows)
  const staleSeriesCount = allWindows.filter((w) => w.freshness === 'Stale').length
  const summaryFreshness =
    data === null
      ? 'Loading quota readings...'
      : !data.sourceOk
        ? `Refreshed ${data.generatedAtLabel} · Source error`
        : staleSeriesCount > 0
          ? `Refreshed ${data.generatedAtLabel} · ${staleSeriesCount}/${allWindows.length} series stale`
          : `Refreshed ${data.generatedAtLabel} · all ${allWindows.length} series fresh/aging`

  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="xs" wrap>
        <Heading>Quota Pacing</Heading>
        <Row gap="xs" align="center">
          <Button
            size="xs"
            variant={settingsOpen ? 'solid' : 'ghost'}
            icon="settings"
            tooltip="Settings"
            onPress={() => set(showSettings, !settingsOpen)}
          />
          <Button size="xs" onPress={refresh} disabled={isBusy}>
            {isBusy ? 'Refreshing...' : 'Refresh'}
          </Button>
        </Row>
      </Row>
      <Text muted size="xs">
        {summaryFreshness}
      </Text>

      {settingsOpen && (
        <Card>
          <Stack gap="sm">
            <Text weight="semibold" size="xs">
              Settings
            </Text>
            <Select
              label="Auto refresh"
              value={String(data?.refreshIntervalMinutes ?? 0)}
              options={REFRESH_INTERVAL_OPTIONS}
              onChange={(val) => void setRefreshInterval(Number(val) as RefreshIntervalMinutes)}
            />
            <Row justify="between" align="center" gap="xs">
              <Text size="xs">Pool assignment</Text>
              <Button
                size="xs"
                variant={assignOpen ? 'solid' : 'ghost'}
                onPress={() => set(showAssign, !assignOpen)}
              >
                {assignOpen ? 'Assign: On' : 'Assign: Off'}
              </Button>
            </Row>
          </Stack>
        </Card>
      )}

      <Row gap="xs" align="center" justify="between" wrap>
        <Row gap="xs" wrap>
          <Button size="xs" variant={mode === 'all' ? 'solid' : 'ghost'} onPress={() => set(filterMode, 'all')}>
            All Bots
          </Button>
          <Button size="xs" variant={mode === 'active' ? 'solid' : 'ghost'} onPress={() => set(filterMode, 'active')}>
            Quota Pools Only
          </Button>
          <Button size="xs" variant={mode === 'pools' ? 'solid' : 'ghost'} onPress={() => set(filterMode, 'pools')}>
            Pools
          </Button>
        </Row>
        {mode !== 'pools' && (
          <Button
            size="xs"
            variant="ghost"
            onPress={() => set(sortMode, sort === 'az' ? 'remaining' : 'az')}
          >
            {sort === 'az' ? 'Sort: A-Z' : 'Sort: Left↑'}
          </Button>
        )}
      </Row>

      {data && !data.sourceOk && data.sourceError && (
        <Card>
          <Text size="xs">Source unavailable: {data.sourceError}</Text>
        </Card>
      )}

      {data && !data.rosterOk && (
        <Card>
          <Text size="xs">Roster unavailable: {data.rosterError ?? 'orca bot list --json failed'}</Text>
        </Card>
      )}

      {mode === 'pools' ? (
        <Stack gap="sm">
          {(data?.pools ?? []).map((pool) => (
            <PoolCard key={pool.seriesGroup} pool={pool} />
          ))}
        </Stack>
      ) : (
        <Stack gap="sm">
          {data && data.rosterOk && filteredBots.length === 0 ? (
            <Card>
              <Text muted size="xs">
                No local bots returned by live roster.
              </Text>
            </Card>
          ) : (
            filteredBots.map((card) => (
              <BotCard
                key={card.botId}
                card={card}
                showAssignControl={assignOpen}
                currentAssignment={data?.assignments?.[card.botId] ?? data?.assignments?.[card.bot] ?? 'auto'}
                poolOptions={poolOptions}
              />
            ))
          )}
        </Stack>
      )}

      {data && data.unmappedOrMalformedRows.length > 0 && (
        <Card>
          <Stack gap="xs">
            <Text weight="semibold" size="xs">
              Malformed / Unparsed Rows ({data.unmappedOrMalformedRows.length})
            </Text>
            {data.unmappedOrMalformedRows.map((r, i) => (
              <Text key={`bad-${i}`} muted size="xs">
                {r.seriesKey} · {r.window} · {r.status}
              </Text>
            ))}
          </Stack>
        </Card>
      )}
    </Stack>
  )
}
