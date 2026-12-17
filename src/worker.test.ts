import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  applySessionRecordToBot,
  createActivate,
  resolveOrcaCliPath,
  sanitizedChildEnv
} from './worker'

const NOW = 1797505000

test('worker returns live roster + quota snapshot on quota.get, refreshes, and handles source failure read-only', async () => {
  let used = '30%'
  const host = mockHost()
  const activate = createActivate({
    nowUnix: () => NOW,
    readBotRoster: async () => [
      { id: 'id-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' },
      { id: 'id-hangar', name: 'Hangar', agent: 'goose' }
    ],
    readSeriesTimestamps: async () => ({
      'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h': NOW - 45
    }),
    readQuotaRows: async () => [
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h',
        Window: '5h',
        UsedPct: used,
        RemainingPct: used === '30%' ? '70%' : '8%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      }
    ]
  })

  const worker = await mountWorker({ default: activate }, { host })
  const first = await worker.request('quota.get')
  assert.equal(first.sourceOk, true)
  assert.equal(first.rosterOk, true)
  assert.equal(first.bots.find((b) => b.bot === 'Wingman')?.overallStatus, 'Surplus')

  used = '92%'
  const refreshed = await worker.request('quota.refresh')
  assert.equal(refreshed.bots.find((b) => b.bot === 'Wingman')?.overallStatus, 'Throttle')
  assert.equal(worker.posts.length, 1)
  assert.equal(worker.posts[0].event, 'quota.changed')
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('worker surfaces quota and roster errors honestly without static fallback', async () => {
  const host = mockHost()
  const activate = createActivate({
    nowUnix: () => NOW,
    readBotRoster: async () => {
      throw new Error('orca bot list failed')
    },
    readSeriesTimestamps: async () => ({}),
    readQuotaRows: async () => {
      throw new Error('pwsh unavailable')
    }
  })

  const worker = await mountWorker({ default: activate }, { host })
  const snap = await worker.request('quota.get')
  assert.equal(snap.sourceOk, false)
  assert.equal(snap.sourceError, 'pwsh unavailable')
  assert.equal(snap.rosterOk, false)
  assert.equal(snap.rosterError, 'orca bot list failed')
  assert.equal(snap.bots.length, 0)
  await worker.deactivate()
})

test('sanitizedChildEnv strips ELECTRON_RUN_AS_NODE and resolveOrcaCliPath finds orca CLI binary', () => {
  const clean = sanitizedChildEnv({ ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--inspect', PATH: 'x' })
  assert.equal('ELECTRON_RUN_AS_NODE' in clean, false)
  assert.equal('NODE_OPTIONS' in clean, false)
  assert.equal(clean.PATH, 'x')
  const cli = resolveOrcaCliPath()
  assert.ok(cli.toLowerCase().endsWith('orca.exe') || cli === 'orca')
})

test('worker persists botAssignments via quota.setAssignment as fallback when live read is Unknown', async () => {
  const host = mockHost()
  const activate = createActivate({
    nowUnix: () => NOW,
    readBotRoster: async () => [{ id: 'id-wingman', name: 'Wingman', agent: 'antigravity' }],
    readSeriesTimestamps: async () => ({
      'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h': NOW - 30
    }),
    readQuotaRows: async () => [
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h',
        Window: '5h',
        UsedPct: '30%',
        RemainingPct: '70%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      }
    ]
  })

  const worker = await mountWorker({ default: activate }, { host })
  const before = await worker.request('quota.get')
  assert.equal(before.bots[0].overallStatus, 'Unknown')

  const after = await worker.request('quota.setAssignment', {
    botId: 'id-wingman',
    botName: 'Wingman',
    poolKey: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini'
  })
  assert.equal(after.bots[0].overallStatus, 'Surplus')
  assert.equal(after.assignments['id-wingman'], 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini')

  const cleared = await worker.request('quota.setAssignment', {
    botId: 'id-wingman',
    botName: 'Wingman',
    poolKey: 'auto'
  })
  assert.equal(cleared.bots[0].overallStatus, 'Unknown')
  await worker.deactivate()
})

test('applySessionRecordToBot reads stagedTargetSelection.agent over rec.provider', () => {
  const labels = new Map<string, string>([['antigravity:gemini-4-hydrogen', 'Gemini 4 Hydrogen']])
  const enriched = applySessionRecordToBot(
    { id: 'id-atlas', name: 'Atlas', agent: 'claude' },
    {
      provider: 'claude',
      stagedTargetSelection: {
        agent: 'antigravity',
        options: { model: 'gemini-4-hydrogen', effort: 'medium' }
      }
    },
    labels
  )
  assert.equal(enriched.agent, 'antigravity')
  assert.equal(enriched.modelId, 'gemini-4-hydrogen')
  assert.equal(enriched.model, 'Gemini 4 Hydrogen (medium)')
})

test('worker persists refreshIntervalMinutes (manual and 5/15/30/60/120m) and triggers auto refresh', async () => {
  let reads = 0
  const host = mockHost()
  const activate = createActivate({
    nowUnix: () => NOW,
    intervalMsForMinutes: () => 25,
    readBotRoster: async () => [{ id: 'id-wingman', name: 'Wingman', agent: 'antigravity' }],
    readSeriesTimestamps: async () => ({ 'antigravity|p|gemini-5h': NOW }),
    readQuotaRows: async () => {
      reads += 1
      return []
    }
  })
  const worker = await mountWorker({ default: activate }, { host })

  const initial = await worker.request('quota.get')
  assert.equal(initial.refreshIntervalMinutes, 0)
  assert.equal(reads, 1)

  for (const minutes of [5, 15, 30, 60, 120] as const) {
    const updated = await worker.request('quota.setRefreshInterval', { minutes })
    assert.equal(updated.refreshIntervalMinutes, minutes)
  }

  // Wait for at least one timer-driven auto-refresh at 25ms.
  await new Promise((r) => setTimeout(r, 90))
  assert.ok(reads >= 2, `expected timer-driven refresh, got reads=${reads}`)

  // Switch back to Manual (0) and verify no more auto-refreshes fire.
  const manual = await worker.request('quota.setRefreshInterval', { minutes: 0 })
  assert.equal(manual.refreshIntervalMinutes, 0)
  const readsAtManual = reads
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(reads, readsAtManual)

  await worker.deactivate()
})
