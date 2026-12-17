export {}

export type PacingStatus =
  | 'Wait reset'
  | 'Throttle'
  | 'On pace'
  | 'Surplus'
  | 'Ready'
  | 'Free/Local'
  | 'Stale'
  | 'Malformed'
  | 'Unknown'

export type FreshnessState = 'Fresh' | 'Aging' | 'Stale' | 'Unknown'

export interface RosterBot {
  id: string
  name: string
  agent: string
  paused?: boolean
  account?: string
  model?: string
  modelId?: string
  isFreeLocal?: boolean
  host?: string
  on?: string
  server?: string
}

export interface RawQuotaRow {
  Provider?: string
  Window?: string
  UsedPct?: string | number
  RemainingPct?: string | number
  TimeLeft?: string
  TimeLeftPct?: string | number | null
  Pace?: string
  ResetLocal?: string
  Locked?: boolean
}

export interface WindowMetric {
  seriesKey: string
  pool: string
  window: string
  usedPct: number | null
  remainingPct: number | null
  timeLeft: string
  timeLeftPct: number | null
  deltaPct: number | null
  resetLocal: string
  status: PacingStatus
  freshness: FreshnessState
  freshnessAgeLabel: string
  capturedAtUnix: number | null
  locked: boolean
  note?: string
}

export interface BotQuotaCard {
  botId: string
  bot: string
  provider: string
  account: string
  pool: string
  poolLabel: string
  model?: string
  mappingVerified: boolean
  isFreeLocal: boolean
  overallStatus: PacingStatus
  freshness: FreshnessState
  windows: WindowMetric[]
  note?: string
}

export interface PoolSummary {
  seriesGroup: string
  provider: string
  account: string
  pool: string
  label: string
  overallStatus: PacingStatus
  freshness: FreshnessState
  windows: WindowMetric[]
  mappedBots: string[]
}

export type BotAssignmentMap = Record<string, string>

export type RefreshIntervalMinutes = 0 | 5 | 15 | 30 | 60 | 120

export interface QuotaSnapshot {
  generatedAtUnix: number
  generatedAtLabel: string
  sourceOk: boolean
  sourceError?: string
  rosterOk: boolean
  rosterError?: string
  freshness: FreshnessState
  bots: BotQuotaCard[]
  pools: PoolSummary[]
  unmappedOrMalformedRows: WindowMetric[]
  assignments: BotAssignmentMap
  refreshIntervalMinutes?: RefreshIntervalMinutes
}

declare module 'orca' {
  interface PluginRequests {
    'quota.get': { output: QuotaSnapshot }
    'quota.refresh': { output: QuotaSnapshot }
    'quota.setRefreshInterval': {
      input: { minutes: RefreshIntervalMinutes }
      output: QuotaSnapshot
    }
    'quota.setAssignment': {
      input: { botId: string; botName: string; poolKey: string }
      output: QuotaSnapshot
    }
  }
  interface PluginPanelEvents {
    'quota.changed': QuotaSnapshot
  }
}
