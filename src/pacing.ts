import type {
  BotAssignmentMap,
  BotQuotaCard,
  FreshnessState,
  PacingStatus,
  PoolSummary,
  QuotaSnapshot,
  RawQuotaRow,
  RosterBot,
  WindowMetric
} from './protocol'

export const STALE_AFTER_SEC = 3600
export const AGING_AFTER_SEC = 900

const ACTIVE_PRIORITY: Record<PacingStatus, number> = {
  'Wait reset': 100,
  Throttle: 80,
  'On pace': 60,
  Surplus: 40,
  Ready: 20,
  Malformed: 90,
  Stale: 70,
  Unknown: 50,
  'Free/Local': 10
}

export function parseWindowMinutes(windowLabel: string): number {
  const m = windowLabel.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|h|d|w)$/)
  if (!m) return Number.MAX_SAFE_INTEGER
  const val = Number(m[1])
  if (!Number.isFinite(val)) return Number.MAX_SAFE_INTEGER
  switch (m[2]) {
    case 'm':
      return val
    case 'h':
      return val * 60
    case 'd':
      return val * 1440
    case 'w':
      return val * 10080
    default:
      return Number.MAX_SAFE_INTEGER
  }
}

export function compareWindows(a: WindowMetric, b: WindowMetric): number {
  const ma = parseWindowMinutes(a.window)
  const mb = parseWindowMinutes(b.window)
  if (ma !== mb) return ma - mb
  const wCmp = a.window.localeCompare(b.window)
  if (wCmp !== 0) return wCmp
  return a.seriesKey.localeCompare(b.seriesKey)
}

export type BotSortMode = 'az' | 'remaining'

export function lowestKnownRemainingPct(card: BotQuotaCard): number | null {
  if (card.isFreeLocal || card.windows.length === 0) return null
  let minRem: number | null = null
  for (const w of card.windows) {
    if (w.remainingPct === null || w.status === 'Malformed') continue
    if (minRem === null || w.remainingPct < minRem) {
      minRem = w.remainingPct
    }
  }
  return minRem
}

export function sortBots(bots: readonly BotQuotaCard[], mode: BotSortMode): BotQuotaCard[] {
  const copy = [...bots]
  copy.sort((a, b) => {
    if (mode === 'remaining') {
      const ra = lowestKnownRemainingPct(a)
      const rb = lowestKnownRemainingPct(b)
      if (ra !== null && rb !== null) {
        if (ra !== rb) return ra - rb
      } else if (ra !== null) {
        return -1
      } else if (rb !== null) {
        return 1
      }
    }
    const nameCmp = a.bot.localeCompare(b.bot)
    if (nameCmp !== 0) return nameCmp
    return a.botId.localeCompare(b.botId)
  })
  return copy
}

export function parsePct(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 && raw <= 100 ? Math.round(raw) : null
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toUpperCase() === 'N/A') return null
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)%?$/)
  if (!match) return null
  const num = Number(match[1])
  if (!Number.isFinite(num) || num < 0 || num > 100) return null
  return Math.round(num)
}

export function formatAge(ageSec: number): string {
  if (!Number.isFinite(ageSec) || ageSec < 0) return 'just now'
  if (ageSec < 60) return `${Math.floor(ageSec)}s ago`
  const mins = Math.floor(ageSec / 60)
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  const remMins = mins % 60
  if (hours < 24) return `${hours}h ${remMins}m ago`
  const days = Math.floor(hours / 24)
  return `${days}d ${hours % 24}h ago`
}

export function computeFreshness(
  capturedAtUnix: number | null | undefined,
  nowUnix: number,
  staleAfterSec = STALE_AFTER_SEC
): { freshness: FreshnessState; ageLabel: string } {
  if (typeof capturedAtUnix !== 'number' || !Number.isFinite(capturedAtUnix) || capturedAtUnix <= 0) {
    return { freshness: 'Unknown', ageLabel: 'unknown age' }
  }
  const ageSec = Math.max(0, nowUnix - capturedAtUnix)
  const ageLabel = formatAge(ageSec)
  if (ageSec > staleAfterSec) return { freshness: 'Stale', ageLabel }
  if (ageSec > AGING_AFTER_SEC) return { freshness: 'Aging', ageLabel }
  return { freshness: 'Fresh', ageLabel }
}

export function parseSeriesParts(seriesKey: string): {
  provider: string
  account: string
  poolName: string
  poolGroup: string
} | null {
  const cleaned = seriesKey.replace(/^local\|/, '').trim()
  const parts = cleaned.split('|')
  if (parts.length < 3 || parts.some((p) => !p.trim())) return null
  const provider = parts[0].trim()
  const account = parts[1].trim()
  const poolName = parts.slice(2).join('|').trim()
  // Keep Antigravity Gemini vs Third-Party (3P) and Copilot Chat vs Completions separate.
  let poolGroup = provider
  if (provider === 'antigravity') {
    if (poolName.startsWith('gemini-')) poolGroup = 'gemini'
    else if (poolName.startsWith('3p-')) poolGroup = '3p'
    else poolGroup = poolName
  } else if (provider === 'copilot') {
    if (poolName === 'Chat') poolGroup = 'copilot-chat'
    else if (poolName === 'Completions') poolGroup = 'copilot-completions'
    else poolGroup = poolName
  }
  return { provider, account, poolName, poolGroup }
}

export function evaluateWindowRow(
  row: RawQuotaRow,
  nowUnix: number,
  capturedAtUnixBySeries?: Readonly<Record<string, number>>,
  fallbackCapturedAtUnix?: number | null,
  staleAfterSec = STALE_AFTER_SEC
): WindowMetric {
  const seriesKey = typeof row.Provider === 'string' ? row.Provider.trim() : ''
  const parts = seriesKey ? parseSeriesParts(seriesKey) : null
  const windowLabel = typeof row.Window === 'string' ? row.Window.trim() : ''
  const usedPct = parsePct(row.UsedPct)
  const remainingPct = parsePct(row.RemainingPct)
  const timeLeft = typeof row.TimeLeft === 'string' && row.TimeLeft.trim() ? row.TimeLeft.trim() : 'N/A'
  const resetLocal = typeof row.ResetLocal === 'string' && row.ResetLocal.trim() ? row.ResetLocal.trim() : 'N/A'
  const locked = Boolean(row.Locked) || (typeof row.Pace === 'string' && /lock/i.test(row.Pace))

  const rawKeyWithLocal = seriesKey.startsWith('local|') ? seriesKey : `local|${seriesKey}`
  const capturedAtUnix =
    capturedAtUnixBySeries?.[seriesKey] ??
    capturedAtUnixBySeries?.[rawKeyWithLocal] ??
    fallbackCapturedAtUnix ??
    null
  const { freshness, ageLabel } = computeFreshness(capturedAtUnix, nowUnix, staleAfterSec)

  if (!parts || !windowLabel || usedPct === null || remainingPct === null) {
    return {
      seriesKey: seriesKey || '(missing)',
      pool: parts?.poolName ?? 'unknown',
      window: windowLabel || 'unknown',
      usedPct,
      remainingPct,
      timeLeft,
      timeLeftPct: null,
      deltaPct: null,
      resetLocal,
      status: 'Malformed',
      freshness,
      freshnessAgeLabel: ageLabel,
      capturedAtUnix,
      locked,
      note: 'Malformed quota row'
    }
  }

  const timeLeftPct =
    row.TimeLeftPct === null || row.TimeLeftPct === undefined || row.TimeLeftPct === 'N/A'
      ? null
      : parsePct(row.TimeLeftPct)

  const isIdle = timeLeft.toLowerCase() === 'idle' || resetLocal === 'N/A'
  const isResetting = timeLeft.toLowerCase() === 'resetting' || resetLocal.toLowerCase() === 'due now'

  let status: PacingStatus
  let deltaPct: number | null = null

  if ((windowLabel === '5h' && locked) || remainingPct <= 5) {
    status = 'Wait reset'
    if (timeLeftPct !== null) deltaPct = remainingPct - timeLeftPct
  } else if (isIdle) {
    status = 'Ready'
  } else if (isResetting) {
    status = 'Surplus'
  } else if (timeLeftPct === null) {
    status = 'Malformed'
  } else {
    deltaPct = remainingPct - timeLeftPct
    if (deltaPct < -10) status = 'Throttle'
    else if (deltaPct < 10) status = 'On pace'
    else status = 'Surplus'
  }

  return {
    seriesKey,
    pool: parts.poolName,
    window: windowLabel,
    usedPct,
    remainingPct,
    timeLeft,
    timeLeftPct,
    deltaPct,
    resetLocal,
    status,
    freshness,
    freshnessAgeLabel: ageLabel,
    capturedAtUnix,
    locked
  }
}

export function strictestStatus(statuses: readonly PacingStatus[]): PacingStatus {
  if (statuses.length === 0) return 'Unknown'
  let best: PacingStatus = statuses[0]
  let bestScore = ACTIVE_PRIORITY[best] ?? 0
  for (let i = 1; i < statuses.length; i++) {
    const s = statuses[i]
    const score = ACTIVE_PRIORITY[s] ?? 0
    if (score > bestScore) {
      best = s
      bestScore = score
    }
  }
  return best
}

export function worstFreshness(items: readonly FreshnessState[]): FreshnessState {
  if (items.length === 0) return 'Unknown'
  if (items.includes('Stale')) return 'Stale'
  if (items.includes('Unknown')) return 'Unknown'
  if (items.includes('Aging')) return 'Aging'
  return 'Fresh'
}

export function filterLocalRosterBots(bots: readonly RosterBot[]): RosterBot[] {
  return bots.filter((b) => !b.host && !b.on && !b.server)
}

function resolveAgyPoolFromModel(model: string | undefined): 'gemini' | '3p' | null {
  if (!model || !model.trim()) return null
  const m = model.trim().toLowerCase()
  if (m.includes('gemini') || m.includes('orchestrator')) return 'gemini'
  if (m.includes('claude') || m.includes('sonnet') || m.includes('opus') || m.includes('haiku') || m.includes('3p')) {
    return '3p'
  }
  return null
}

function resolveBotQuotaCard(
  bot: RosterBot,
  poolMap: Map<string, PoolSummary>,
  poolsByProvider: Map<string, PoolSummary[]>,
  sourceOk: boolean,
  sourceError?: string
): BotQuotaCard {
  const provider = bot.agent.trim()
  const liveModel = bot.model && bot.model.trim() ? bot.model.trim() : undefined
  const modelKey = bot.modelId ?? bot.model ?? ''
  const isFreeLocal =
    bot.isFreeLocal === true ||
    provider === 'goose' ||
    provider === 'opencode' ||
    provider === 'opencode2' ||
    /^(ollama\/|.*:latest$|.*-free$)/i.test(modelKey)
  if (isFreeLocal) {
    return {
      botId: bot.id,
      bot: bot.name,
      provider,
      account: 'local',
      pool: 'free/local',
      poolLabel: 'local/free',
      ...(liveModel ? { model: liveModel } : {}),
      mappingVerified: true,
      isFreeLocal: true,
      overallStatus: 'Free/Local',
      freshness: 'Fresh',
      windows: [],
      note: 'Local or free-tier agent (no paid Orca quota pool)'
    }
  }

  const providerPools = poolsByProvider.get(provider) ?? []
  const distinctAccounts = Array.from(new Set(providerPools.map((p) => p.account)))

  // Never infer unavailable account when multiple accounts exist.
  let resolvedAccount: string | null = bot.account?.trim() || null
  if (!resolvedAccount && distinctAccounts.length === 1) {
    resolvedAccount = distinctAccounts[0]
  }

  if (!resolvedAccount) {
    return {
      botId: bot.id,
      bot: bot.name,
      provider,
      account: 'unverified',
      pool: 'unknown',
      poolLabel: 'Unverified account',
      ...(liveModel ? { model: liveModel } : {}),
      mappingVerified: false,
      isFreeLocal: false,
      overallStatus: 'Unknown',
      freshness: 'Unknown',
      windows: [],
      note: sourceOk
        ? distinctAccounts.length > 1
          ? `Multiple ${provider} accounts present; account not in roster metadata`
          : `No verified ${provider} account in quota readings`
        : sourceError ?? 'Quota source unavailable'
    }
  }

  let targetPoolGroup: string
  let targetPoolLabel: string
  if (provider === 'antigravity') {
    const agyFamily = resolveAgyPoolFromModel(bot.modelId ?? bot.model)
    if (!agyFamily) {
      return {
        botId: bot.id,
        bot: bot.name,
        provider,
        account: resolvedAccount,
        pool: 'unknown',
        poolLabel: 'AGY pool unverified (gemini vs 3p)',
        ...(liveModel ? { model: liveModel } : {}),
        mappingVerified: false,
        isFreeLocal: false,
        overallStatus: 'Unknown',
        freshness: 'Unknown',
        windows: [],
        note: 'AGY family (gemini vs 3p) not present in live roster metadata; see Pools view'
      }
    }
    targetPoolGroup = agyFamily
    targetPoolLabel = agyFamily === 'gemini' ? 'AGY Gemini' : 'AGY 3P (Third-Party)'
  } else if (provider === 'copilot') {
    // Bot routing uses Copilot Chat; Completions stays separate in Pools view.
    targetPoolGroup = 'copilot-chat'
    targetPoolLabel = 'Copilot Chat'
  } else {
    targetPoolGroup = provider
    targetPoolLabel =
      resolvedAccount && resolvedAccount !== 'default' ? `${provider} (${resolvedAccount})` : provider
  }

  const groupKey = `${provider}|${resolvedAccount}|${targetPoolGroup}`
  const pool = poolMap.get(groupKey)
  if (!pool || pool.windows.length === 0) {
    return {
      botId: bot.id,
      bot: bot.name,
      provider,
      account: resolvedAccount,
      pool: targetPoolGroup,
      poolLabel: targetPoolLabel,
      ...(liveModel ? { model: liveModel } : {}),
      mappingVerified: false,
      isFreeLocal: false,
      overallStatus: 'Unknown',
      freshness: 'Unknown',
      windows: [],
      note: sourceOk ? 'No quota readings for mapped pool' : sourceError ?? 'Quota source unavailable'
    }
  }

  if (!pool.mappedBots.includes(bot.name)) {
    pool.mappedBots.push(bot.name)
  }

  const windows = [...pool.windows].sort(compareWindows)
  const freshness = worstFreshness(windows.map((w) => w.freshness))
  let overallStatus = strictestStatus(windows.map((w) => w.status))
  if (freshness === 'Stale' && overallStatus !== 'Wait reset' && overallStatus !== 'Malformed') {
    overallStatus = 'Stale'
  }

  return {
    botId: bot.id,
    bot: bot.name,
    provider,
    account: resolvedAccount,
    pool: targetPoolGroup,
    poolLabel: targetPoolLabel,
    ...(liveModel ? { model: liveModel } : {}),
    mappingVerified: true,
    isFreeLocal: false,
    overallStatus,
    freshness,
    windows,
    ...(provider === 'copilot'
      ? { note: 'Bot routing uses Copilot Chat; Completions shown separately in Pools' }
      : {})
  }
}

export interface BuildSnapshotOptions {
  rows: readonly RawQuotaRow[]
  roster?: readonly RosterBot[]
  assignments?: Readonly<BotAssignmentMap>
  nowUnix: number
  capturedAtUnixBySeries?: Readonly<Record<string, number>>
  fallbackCapturedAtUnix?: number | null
  staleAfterSec?: number
  sourceOk?: boolean
  sourceError?: string
  rosterOk?: boolean
  rosterError?: string
}

function applyAssignmentOverride(
  bot: RosterBot,
  assignments: Readonly<BotAssignmentMap>,
  poolMap: Map<string, PoolSummary>,
  poolsByProvider: Map<string, PoolSummary[]>,
  sourceOk: boolean,
  sourceError?: string
): BotQuotaCard {
  const override = (assignments[bot.id] ?? assignments[bot.name] ?? 'auto').trim()
  if (!override || override === 'auto') {
    return resolveBotQuotaCard(bot, poolMap, poolsByProvider, sourceOk, sourceError)
  }

  const provider = bot.agent.trim()
  const liveModel = bot.model && bot.model.trim() ? bot.model.trim() : undefined

  if (override === 'free/local') {
    return {
      botId: bot.id,
      bot: bot.name,
      provider,
      account: 'local',
      pool: 'free/local',
      poolLabel: 'local/free (assigned)',
      ...(liveModel ? { model: liveModel } : {}),
      mappingVerified: true,
      isFreeLocal: true,
      overallStatus: 'Free/Local',
      freshness: 'Fresh',
      windows: [],
      note: 'Assigned to local/free pool'
    }
  }

  const pool = poolMap.get(override)
  if (!pool || pool.windows.length === 0) {
    return {
      botId: bot.id,
      bot: bot.name,
      provider,
      account: 'unverified',
      pool: override,
      poolLabel: `${override} (assigned, no readings)`,
      ...(liveModel ? { model: liveModel } : {}),
      mappingVerified: false,
      isFreeLocal: false,
      overallStatus: 'Unknown',
      freshness: 'Unknown',
      windows: [],
      note: `Assigned to ${override}, but no quota readings found`
    }
  }

  if (!pool.mappedBots.includes(bot.name)) {
    pool.mappedBots.push(bot.name)
  }
  const windows = [...pool.windows].sort(compareWindows)
  const freshness = worstFreshness(windows.map((w) => w.freshness))
  let overallStatus = strictestStatus(windows.map((w) => w.status))
  if (freshness === 'Stale' && overallStatus !== 'Wait reset' && overallStatus !== 'Malformed') {
    overallStatus = 'Stale'
  }
  return {
    botId: bot.id,
    bot: bot.name,
    provider: pool.provider,
    account: pool.account,
    pool: pool.pool,
    poolLabel: `${pool.label} (assigned)`,
    ...(liveModel ? { model: liveModel } : {}),
    mappingVerified: true,
    isFreeLocal: false,
    overallStatus,
    freshness,
    windows,
    note: `Assigned to ${pool.label}`
  }
}

export function buildQuotaSnapshot(opts: BuildSnapshotOptions): QuotaSnapshot {
  const {
    rows,
    roster = [],
    assignments = {},
    nowUnix,
    capturedAtUnixBySeries,
    fallbackCapturedAtUnix = null,
    staleAfterSec = STALE_AFTER_SEC,
    sourceOk = true,
    sourceError,
    rosterOk = true,
    rosterError
  } = opts

  const evaluated = rows.map((r) =>
    evaluateWindowRow(r, nowUnix, capturedAtUnixBySeries, fallbackCapturedAtUnix, staleAfterSec)
  )

  const unmappedOrMalformedRows: WindowMetric[] = []
  const poolMap = new Map<string, PoolSummary>()

  for (const w of evaluated) {
    const parts = parseSeriesParts(w.seriesKey)
    if (!parts || w.status === 'Malformed') {
      unmappedOrMalformedRows.push(w)
      continue
    }
    const groupKey = `${parts.provider}|${parts.account}|${parts.poolGroup}`
    let pool = poolMap.get(groupKey)
    if (!pool) {
      const label =
        parts.provider === 'antigravity' && parts.poolGroup === 'gemini'
          ? 'AGY Gemini'
          : parts.provider === 'antigravity' && parts.poolGroup === '3p'
            ? 'AGY 3P (Third-Party)'
            : parts.provider === 'copilot' && parts.poolGroup === 'copilot-chat'
              ? 'Copilot Chat'
              : parts.provider === 'copilot' && parts.poolGroup === 'copilot-completions'
                ? 'Copilot Completions'
                : parts.account && parts.account !== 'default'
                  ? `${parts.provider} (${parts.account})`
                  : parts.provider
      pool = {
        seriesGroup: groupKey,
        provider: parts.provider,
        account: parts.account,
        pool: parts.poolGroup,
        label,
        overallStatus: 'Unknown',
        freshness: 'Unknown',
        windows: [],
        mappedBots: []
      }
      poolMap.set(groupKey, pool)
    }
    pool.windows.push(w)
  }

  const poolsByProvider = new Map<string, PoolSummary[]>()
  for (const pool of poolMap.values()) {
    pool.windows.sort(compareWindows)
    pool.overallStatus = strictestStatus(pool.windows.map((w) => w.status))
    pool.freshness = worstFreshness(pool.windows.map((w) => w.freshness))
    const list = poolsByProvider.get(pool.provider) ?? []
    list.push(pool)
    poolsByProvider.set(pool.provider, list)
  }

  unmappedOrMalformedRows.sort(compareWindows)

  const localBots = rosterOk ? filterLocalRosterBots(roster) : []
  const bots: BotQuotaCard[] = localBots.map((b) =>
    applyAssignmentOverride(b, assignments, poolMap, poolsByProvider, sourceOk, sourceError)
  )

  const allFreshness = [
    ...Array.from(poolMap.values()).map((p) => p.freshness),
    ...unmappedOrMalformedRows.map((r) => r.freshness)
  ]

  return {
    generatedAtUnix: nowUnix,
    generatedAtLabel: new Date(nowUnix * 1000).toLocaleTimeString(),
    sourceOk,
    ...(sourceError ? { sourceError } : {}),
    rosterOk,
    ...(rosterError ? { rosterError } : {}),
    freshness: allFreshness.length > 0 ? worstFreshness(allFreshness) : sourceOk ? 'Fresh' : 'Stale',
    bots,
    pools: Array.from(poolMap.values()),
    unmappedOrMalformedRows,
    assignments: { ...assignments }
  }
}
