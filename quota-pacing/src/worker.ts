import { execFile } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'
import type { OrcaWorkerApi } from 'orca/worker'
import { buildQuotaSnapshot, filterLocalRosterBots } from './pacing'
import type {
  BotAssignmentMap,
  QuotaSnapshot,
  RawQuotaRow,
  RefreshIntervalMinutes,
  RosterBot
} from './protocol'

const execFileAsync = promisify(execFile)

const SNAPSHOT_STORAGE_KEY = 'lastSnapshot'
const ASSIGNMENTS_STORAGE_KEY = 'botAssignments'
const REFRESH_INTERVAL_STORAGE_KEY = 'refreshIntervalMinutes'

export const VALID_REFRESH_INTERVALS: readonly RefreshIntervalMinutes[] = [0, 5, 15, 30, 60, 120]

export function normalizeRefreshInterval(raw: unknown): RefreshIntervalMinutes {
  const num = typeof raw === 'number' ? raw : Number(raw)
  return (VALID_REFRESH_INTERVALS as readonly number[]).includes(num)
    ? (num as RefreshIntervalMinutes)
    : 0
}

function resolvePluginRoot(): string {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
}

export function resolveQuotaScriptPath(): string {
  const candidates = [
    path.join(resolvePluginRoot(), 'check_orca_quota.ps1'),
    path.join(os.homedir(), 'Projects', 'orca-quota-pacing', 'check_orca_quota.ps1')
  ]
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.F_OK)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return candidates[1]
}

export interface QuotaSourceDeps {
  readQuotaRows?: () => Promise<RawQuotaRow[]>
  readSeriesTimestamps?: () => Promise<Record<string, number>>
  readBotRoster?: () => Promise<RosterBot[]>
  nowUnix?: () => number
}

export function sanitizedChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  return env
}

export function resolveOrcaCliPath(): string {
  const candidates = [
    path.join(path.dirname(process.execPath), 'resources', 'bin', 'orca.exe'),
    path.join(
      process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
      'Programs',
      'orca',
      'resources',
      'bin',
      'orca.exe'
    )
  ]
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.F_OK)
      return candidate
    } catch {
      // try next candidate
    }
  }
  return 'orca'
}

function summarizeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  const firstLine = raw.split(/\r?\n/)[0]?.trim() || 'Unknown error'
  return firstLine.length > 140 ? `${firstLine.slice(0, 137)}...` : firstLine
}

export async function readRowsFromScript(
  scriptPath: string = resolveQuotaScriptPath()
): Promise<RawQuotaRow[]> {
  const { stdout } = await execFileAsync(
    'pwsh',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Json'],
    { timeout: 10000, windowsHide: true, env: sanitizedChildEnv() }
  )
  const trimmed = stdout.trim()
  if (!trimmed) return []
  const parsed: unknown = JSON.parse(trimmed)
  if (Array.isArray(parsed)) return parsed as RawQuotaRow[]
  if (parsed && typeof parsed === 'object') return [parsed as RawQuotaRow]
  throw new Error('Unexpected JSON shape from check_orca_quota.ps1 -Json')
}

function decodeOrcaValue(v: unknown): unknown {
  if (typeof v === 'string' && v.startsWith('z1:')) {
    return JSON.parse(zstdDecompressSync(Buffer.from(v.slice(3), 'base64')).toString('utf8'))
  }
  return typeof v === 'string' ? JSON.parse(v) : v
}

const BACKGROUND_SESSION_TITLES = new Set([
  'Tidy-up',
  'Look around',
  '🔎 Find and suggest owner actions'
])

export function applySessionRecordToBot(
  bot: RosterBot,
  rec: Record<string, unknown>,
  modelLabels: ReadonlyMap<string, string> = new Map()
): RosterBot {
  const staged = rec?.stagedTargetSelection as
    | { agent?: string; provider?: string; options?: Record<string, unknown> }
    | undefined
  const rawProvider = staged?.agent ?? staged?.provider ?? (rec?.provider as string | undefined)
  const opts = staged?.options ?? (rec?.options as Record<string, unknown> | undefined) ?? {}
  const normProvider = rawProvider === 'opencode' ? 'opencode2' : rawProvider
  const modelId = typeof opts.model === 'string' && opts.model.trim() ? opts.model.trim() : undefined
  const rawEffort = opts.effort ?? opts.reasoningEffort
  const effort = typeof rawEffort === 'string' && rawEffort.trim() ? rawEffort.trim() : undefined
  const label = modelId
    ? (normProvider ? modelLabels.get(`${normProvider}:${modelId}`) : undefined) ??
      (rawProvider ? modelLabels.get(`${rawProvider}:${modelId}`) : undefined) ??
      modelLabels.get(modelId) ??
      modelId
    : undefined
  return {
    ...bot,
    ...(normProvider ? { agent: normProvider } : {}),
    ...(modelId ? { modelId } : {}),
    ...(label
      ? { model: effort && effort !== 'default' ? `${label} (${effort})` : label }
      : {})
  }
}

export function enrichRosterFromOrcaDbs(bots: RosterBot[]): RosterBot[] {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  const botsDir = path.join(os.homedir(), '.orca', 'bots')
  const catalogDbPath = path.join(appData, 'orca', 'agent-model-catalog.db')
  const sessionDbPath = path.join(appData, 'orca', 'agent-session-domain.db')

  if (!existsSync(botsDir) || !existsSync(sessionDbPath)) {
    return bots
  }

  const botIdByDir = new Map<string, string>()
  for (const entry of readdirSync(botsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = path.join(botsDir, entry.name)
    const bjPath = path.join(dir, 'bot.json')
    if (!existsSync(bjPath)) continue
    try {
      const bj = JSON.parse(readFileSync(bjPath, 'utf8')) as { id?: string }
      if (bj?.id) botIdByDir.set(path.resolve(dir).toLowerCase(), bj.id)
    } catch {
      // skip unreadable bot.json
    }
  }
  if (botIdByDir.size === 0) return bots

  const modelLabels = new Map<string, string>()
  if (existsSync(catalogDbPath)) {
    const catDb = new DatabaseSync(catalogDbPath, { readOnly: true })
    try {
      for (const r of catDb.prepare('SELECT value FROM rows').all() as { value: unknown }[]) {
        try {
          const obj = decodeOrcaValue(r.value) as {
            agent?: string
            discovered?: { models?: { id?: string; label?: string }[] }
            live?: { models?: { id?: string; label?: string }[] }
          }
          const agent = obj?.agent
          const models = obj?.discovered?.models ?? obj?.live?.models ?? []
          for (const m of models) {
            if (m?.id && m?.label) {
              if (agent) modelLabels.set(`${agent}:${m.id}`, m.label)
              if (!modelLabels.has(m.id)) modelLabels.set(m.id, m.label)
            }
          }
        } catch {
          // ignore malformed catalog row
        }
      }
    } finally {
      catDb.close()
    }
  }

  const sesDb = new DatabaseSync(sessionDbPath, { readOnly: true })
  const bestByBotId = new Map<
    string,
    { isBg: boolean; score: number; rec: Record<string, unknown> }
  >()
  try {
    const rendererOpTs = new Map<string, number>()
    for (const r of sesDb
      .prepare("SELECT row_json FROM agent_session_operations WHERE operation_key LIKE 'desktop-renderer%'")
      .all() as { row_json: string }[]) {
      try {
        const op = JSON.parse(r.row_json) as {
          outcome?: { sessionId?: string }
          operationTimestamp?: number
          recordedAt?: number
        }
        const sid = op?.outcome?.sessionId
        const ts = Number(op?.operationTimestamp ?? op?.recordedAt ?? 0)
        if (sid && ts > (rendererOpTs.get(sid) ?? 0)) {
          rendererOpTs.set(sid, ts)
        }
      } catch {
        // skip
      }
    }

    const lastActBySession = new Map<string, number>()
    for (const r of sesDb
      .prepare('SELECT session_id, last_activity_at FROM journal_chat_state')
      .all() as { session_id: string; last_activity_at: number }[]) {
      lastActBySession.set(r.session_id, Number(r.last_activity_at ?? 0))
    }

    for (const r of sesDb
      .prepare('SELECT session_id, record_json FROM agent_session_records')
      .all() as { session_id: string; record_json: string }[]) {
      try {
        const rec = JSON.parse(r.record_json) as Record<string, unknown>
        const loc = rec?.location as { workspacePath?: string } | undefined
        const launchDir = (rec?.launchDirectory as string | undefined) || loc?.workspacePath
        if (!launchDir || typeof launchDir !== 'string') continue
        const botId = botIdByDir.get(path.resolve(launchDir).toLowerCase())
        if (!botId) continue
        const title = typeof rec?.title === 'string' ? rec.title : ''
        const isBg = Boolean(rec?.background) || BACKGROUND_SESSION_TITLES.has(title)
        const opTs = rendererOpTs.get(r.session_id) ?? 0
        const act = lastActBySession.get(r.session_id) ?? 0
        const created = Number(rec?.createdAt ?? 0)
        const score = Math.max(opTs, isBg ? 0 : act, isBg ? 0 : created)
        const prev = bestByBotId.get(botId)
        if (!prev || (!isBg && prev.isBg) || (isBg === prev.isBg && score > prev.score)) {
          bestByBotId.set(botId, { isBg, score, rec })
        }
      } catch {
        // skip malformed session record
      }
    }
  } finally {
    sesDb.close()
  }

  return bots.map((bot) => {
    const match = bestByBotId.get(bot.id)
    if (!match) return bot
    return applySessionRecordToBot(bot, match.rec, modelLabels)
  })
}

export async function readBotRosterFromCli(): Promise<RosterBot[]> {
  const orcaExe = resolveOrcaCliPath()
  const { stdout } = await execFileAsync(
    orcaExe,
    ['bot', 'list', '--json'],
    { timeout: 10000, windowsHide: true, env: sanitizedChildEnv() }
  )
  const idx = stdout.indexOf('{')
  if (idx < 0) throw new Error('No JSON payload from orca bot list --json')
  const parsed = JSON.parse(stdout.slice(idx)) as {
    ok?: boolean
    error?: { message?: string }
    result?: { bots?: RosterBot[] }
  }
  if (!parsed || parsed.ok !== true || !Array.isArray(parsed.result?.bots)) {
    throw new Error(parsed?.error?.message ?? 'Unexpected JSON shape from orca bot list --json')
  }
  const localBots = filterLocalRosterBots(parsed.result.bots)
  try {
    return enrichRosterFromOrcaDbs(localBots)
  } catch (err) {
    console.warn('[orca-quota-pacing] Orca DB enrichment skipped:', summarizeError(err))
    return localBots
  }
}

export async function readSeriesTimestampsFromDisk(): Promise<Record<string, number>> {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  const readingsPath = path.join(appData, 'orca', 'orca-usage-readings.json')
  const raw = await readFile(readingsPath, 'utf8')
  const parsed = JSON.parse(raw) as { series?: Record<string, { points?: unknown[][] }> }
  const result: Record<string, number> = {}
  if (!parsed || typeof parsed !== 'object' || !parsed.series) return result
  for (const [key, entry] of Object.entries(parsed.series)) {
    const pts = entry?.points
    if (Array.isArray(pts) && pts.length > 0) {
      const last = pts[pts.length - 1]
      if (Array.isArray(last) && typeof last[0] === 'number' && Number.isFinite(last[0])) {
        result[key] = last[0]
      }
    }
  }
  return result
}

export async function collectQuotaSnapshot(
  deps: QuotaSourceDeps = {},
  assignments: BotAssignmentMap = {}
): Promise<QuotaSnapshot> {
  const now = (deps.nowUnix ?? (() => Math.floor(Date.now() / 1000)))()
  const readRows = deps.readQuotaRows ?? (() => readRowsFromScript())
  const readTs = deps.readSeriesTimestamps ?? (() => readSeriesTimestampsFromDisk())
  const readRoster = deps.readBotRoster ?? (() => readBotRosterFromCli())

  let capturedAtUnixBySeries: Record<string, number> = {}
  try {
    capturedAtUnixBySeries = await readTs()
  } catch {
    // Missing or unreadable readings file; window freshness falls back honestly.
  }

  let roster: RosterBot[] = []
  let rosterOk = true
  let rosterError: string | undefined
  try {
    roster = await readRoster()
  } catch (err) {
    console.error('[orca-quota-pacing] live roster read failed:', err)
    rosterOk = false
    rosterError = summarizeError(err)
  }

  try {
    const rows = await readRows()
    return buildQuotaSnapshot({
      rows,
      roster,
      assignments,
      nowUnix: now,
      capturedAtUnixBySeries,
      fallbackCapturedAtUnix: Object.keys(capturedAtUnixBySeries).length === 0 ? now : null,
      sourceOk: true,
      rosterOk,
      rosterError
    })
  } catch (err) {
    console.error('[orca-quota-pacing] quota script read failed:', err)
    const msg = summarizeError(err)
    return buildQuotaSnapshot({
      rows: [],
      roster,
      assignments,
      nowUnix: now,
      capturedAtUnixBySeries,
      sourceOk: false,
      sourceError: msg,
      rosterOk,
      rosterError
    })
  }
}

async function readStoredAssignments(orca: OrcaWorkerApi): Promise<BotAssignmentMap> {
  const raw = await orca.storage.get(ASSIGNMENTS_STORAGE_KEY)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: BotAssignmentMap = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim()
  }
  return out
}

async function readStoredRefreshInterval(orca: OrcaWorkerApi): Promise<RefreshIntervalMinutes> {
  const raw = await orca.storage.get(REFRESH_INTERVAL_STORAGE_KEY)
  return normalizeRefreshInterval(raw)
}

export interface ActivateOptions extends QuotaSourceDeps {
  intervalMsForMinutes?: (minutes: RefreshIntervalMinutes) => number
}

export function createActivate(deps: ActivateOptions = {}) {
  return function activate(orca: OrcaWorkerApi): void {
    let refreshTimer: ReturnType<typeof setInterval> | null = null
    let refreshInFlight: Promise<QuotaSnapshot> | null = null

    const runRefresh = async (broadcast: boolean): Promise<QuotaSnapshot> => {
      if (refreshInFlight) return refreshInFlight
      refreshInFlight = (async () => {
        const [assignments, refreshIntervalMinutes] = await Promise.all([
          readStoredAssignments(orca),
          readStoredRefreshInterval(orca)
        ])
        const fresh: QuotaSnapshot = {
          ...(await collectQuotaSnapshot(deps, assignments)),
          refreshIntervalMinutes
        }
        await orca.storage.set(SNAPSHOT_STORAGE_KEY, fresh)
        if (broadcast) {
          orca.panels.post('quota.changed', fresh)
        }
        return fresh
      })()
      try {
        return await refreshInFlight
      } finally {
        refreshInFlight = null
      }
    }

    const scheduleAutoRefresh = (minutes: RefreshIntervalMinutes): void => {
      if (refreshTimer) {
        clearInterval(refreshTimer)
        refreshTimer = null
      }
      if (minutes > 0) {
        const ms = deps.intervalMsForMinutes ? deps.intervalMsForMinutes(minutes) : minutes * 60_000
        refreshTimer = setInterval(() => {
          void runRefresh(true)
        }, ms)
        refreshTimer.unref?.()
      }
    }

    void readStoredRefreshInterval(orca).then((minutes) => {
      scheduleAutoRefresh(minutes)
    })

    orca.panels.handle('quota.get', async () => runRefresh(false))

    orca.panels.handle('quota.refresh', async () => runRefresh(true))

    orca.panels.handle('quota.setRefreshInterval', async ({ minutes }) => {
      const normalized = normalizeRefreshInterval(minutes)
      await orca.storage.set(REFRESH_INTERVAL_STORAGE_KEY, normalized)
      scheduleAutoRefresh(normalized)
      const stored = (await orca.storage.get(SNAPSHOT_STORAGE_KEY)) as QuotaSnapshot | undefined
      if (stored && typeof stored === 'object') {
        const updated: QuotaSnapshot = { ...stored, refreshIntervalMinutes: normalized }
        await orca.storage.set(SNAPSHOT_STORAGE_KEY, updated)
        orca.panels.post('quota.changed', updated)
        return updated
      }
      return runRefresh(true)
    })

    orca.panels.handle('quota.setAssignment', async ({ botId, botName, poolKey }) => {
      const assignments = await readStoredAssignments(orca)
      if (!poolKey || poolKey === 'auto') {
        delete assignments[botId]
        delete assignments[botName]
      } else {
        assignments[botId] = poolKey
      }
      await orca.storage.set(ASSIGNMENTS_STORAGE_KEY, assignments)
      return runRefresh(true)
    })
  }
}

export default createActivate()
