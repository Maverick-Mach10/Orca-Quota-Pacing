import { assert, test } from 'orca/testing'
import { buildQuotaSnapshot, evaluateWindowRow, sortBots, STALE_AFTER_SEC } from './pacing'
import type { RosterBot } from './protocol'

const NOW = 1797505000

const BASE_ROSTER: RosterBot[] = [
  { id: 'id-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' },
  { id: 'id-atlas', name: 'Atlas', agent: 'claude' },
  { id: 'id-eagle', name: 'Eagle', agent: 'codex' },
  { id: 'id-copilot', name: 'GitHub CoPilot', agent: 'copilot' },
  { id: 'id-hangar', name: 'Hangar', agent: 'goose', model: 'qwen3.5:9b' },
  { id: 'id-otto', name: 'Otto', agent: 'opencode2' },
  { id: 'id-remote', name: 'RemoteBot', agent: 'claude', host: 'paired-mac' }
]

test('reordered 7d/5h/30d source data is deterministically sorted 5h, 7d, 30d in Bots and Pools', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [
      { id: 'id-eagle', name: 'Eagle', agent: 'codex' },
      { id: 'id-atlas', name: 'Atlas', agent: 'claude' }
    ],
    fallbackCapturedAtUnix: NOW - 60,
    rows: [
      {
        Provider: 'codex|default|monthly',
        Window: '30d',
        UsedPct: '10%',
        RemainingPct: '90%',
        TimeLeft: '15d 0h',
        TimeLeftPct: '50%',
        ResetLocal: '12-31 4:00 PM'
      },
      {
        Provider: 'codex|default|weekly',
        Window: '7d',
        UsedPct: '24%',
        RemainingPct: '76%',
        TimeLeft: '6d 9h',
        TimeLeftPct: '91%',
        ResetLocal: '12-23 12:41 PM'
      },
      {
        Provider: 'codex|default|session',
        Window: '5h',
        UsedPct: '49%',
        RemainingPct: '51%',
        TimeLeft: '0h 30m',
        TimeLeftPct: '10%',
        ResetLocal: '12-17 3:41 AM'
      }
    ]
  })

  const eagle = snap.bots.find((b) => b.bot === 'Eagle')
  const codexPool = snap.pools.find((p) => p.provider === 'codex')
  assert.deepEqual(
    eagle?.windows.map((w) => w.window),
    ['5h', '7d', '30d']
  )
  assert.deepEqual(
    codexPool?.windows.map((w) => w.window),
    ['5h', '7d', '30d']
  )
  assert.equal(eagle?.overallStatus, 'Throttle')
})

test('either 5h or 7d Wait reset (<=5% or 5h lock) forces overall Wait reset', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [
      { id: 'id-atlas', name: 'Atlas', agent: 'claude' },
      { id: 'id-eagle', name: 'Eagle', agent: 'codex' }
    ],
    fallbackCapturedAtUnix: NOW - 30,
    rows: [
      {
        Provider: 'claude|default|weekly',
        Window: '7d',
        UsedPct: '10%',
        RemainingPct: '90%',
        TimeLeft: '4d 0h',
        TimeLeftPct: '57%',
        ResetLocal: '12-21 4:00 AM'
      },
      {
        Provider: 'claude|default|session',
        Window: '5h',
        UsedPct: '85%',
        RemainingPct: '15%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:00 AM',
        Locked: true
      },
      {
        Provider: 'codex|default|weekly',
        Window: '7d',
        UsedPct: '95%',
        RemainingPct: '5%',
        TimeLeft: '2d 0h',
        TimeLeftPct: '29%',
        ResetLocal: '12-19 4:00 AM'
      },
      {
        Provider: 'codex|default|session',
        Window: '5h',
        UsedPct: '10%',
        RemainingPct: '90%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:00 AM'
      }
    ]
  })

  assert.equal(snap.bots.find((b) => b.bot === 'Atlas')?.overallStatus, 'Wait reset')
  assert.equal(snap.bots.find((b) => b.bot === 'Eagle')?.overallStatus, 'Wait reset')
})

test('dynamic renamed, added, removed bots, local-host filter, and provider changes', () => {
  const rows = [
    {
      Provider: 'claude|default|session',
      Window: '5h',
      UsedPct: '20%',
      RemainingPct: '80%',
      TimeLeft: '2h 0m',
      TimeLeftPct: '40%',
      ResetLocal: '12-17 5:00 AM'
    },
    {
      Provider: 'codex|default|session',
      Window: '5h',
      UsedPct: '70%',
      RemainingPct: '30%',
      TimeLeft: '3h 0m',
      TimeLeftPct: '60%',
      ResetLocal: '12-17 6:00 AM'
    }
  ]

  const snap1 = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: BASE_ROSTER,
    fallbackCapturedAtUnix: NOW - 60,
    rows
  })
  assert.equal(snap1.bots.some((b) => b.bot === 'RemoteBot'), false)
  assert.equal(snap1.bots.find((b) => b.botId === 'id-atlas')?.overallStatus, 'Surplus')

  // Rename Atlas -> Planner, switch provider claude -> codex, remove Otto, add NewBot
  const updatedRoster: RosterBot[] = [
    { id: 'id-atlas', name: 'Planner', agent: 'codex' },
    { id: 'id-new', name: 'NewBot', agent: 'claude' }
  ]
  const snap2 = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: updatedRoster,
    fallbackCapturedAtUnix: NOW - 60,
    rows
  })
  assert.equal(snap2.bots.find((b) => b.bot === 'Otto'), undefined)
  const renamed = snap2.bots.find((b) => b.botId === 'id-atlas')
  assert.equal(renamed?.bot, 'Planner')
  assert.equal(renamed?.provider, 'codex')
  assert.equal(renamed?.overallStatus, 'Throttle')
  const added = snap2.bots.find((b) => b.botId === 'id-new')
  assert.equal(added?.overallStatus, 'Surplus')
})

test('AGY Gemini vs 3P split and never inferring AGY family or multi-account from bot name', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [
      { id: 'id-wingman', name: 'Wingman', agent: 'antigravity' }, // no model -> must stay Unknown!
      { id: 'id-agy-gem', name: 'CustomAgy', agent: 'antigravity', model: 'gemini-4-hydrogen' },
      { id: 'id-agy-3p', name: 'OtherAgy', agent: 'antigravity', model: 'claude-sonnet-4' },
      { id: 'id-copilot', name: 'GitHub CoPilot', agent: 'copilot' }
    ],
    fallbackCapturedAtUnix: NOW - 60,
    rows: [
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-weekly',
        Window: '7d',
        UsedPct: '14%',
        RemainingPct: '86%',
        TimeLeft: '4d 18h',
        TimeLeftPct: '68%',
        ResetLocal: '12-21 9:39 PM'
      },
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h',
        Window: '5h',
        UsedPct: '30%',
        RemainingPct: '70%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      },
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|3p-5h',
        Window: '5h',
        UsedPct: '96%',
        RemainingPct: '4%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      },
      {
        Provider: 'copilot|default|Chat',
        Window: '30d',
        UsedPct: '71%',
        RemainingPct: '29%',
        TimeLeft: '14d 12h',
        TimeLeftPct: '48%',
        ResetLocal: '12-31 4:00 PM'
      },
      {
        Provider: 'copilot|default|Completions',
        Window: '30d',
        UsedPct: '0%',
        RemainingPct: '100%',
        TimeLeft: '14d 12h',
        TimeLeftPct: '48%',
        ResetLocal: '12-31 4:00 PM'
      }
    ]
  })

  // Wingman without explicit model must NOT infer gemini from its name.
  const wingman = snap.bots.find((b) => b.botId === 'id-wingman')
  assert.equal(wingman?.overallStatus, 'Unknown')
  assert.equal(wingman?.mappingVerified, false)

  // Explicit model resolves AGY Gemini vs AGY 3P separately.
  const agyGem = snap.bots.find((b) => b.botId === 'id-agy-gem')
  assert.equal(agyGem?.overallStatus, 'Surplus')
  assert.deepEqual(
    agyGem?.windows.map((w) => w.window),
    ['5h', '7d']
  )
  const agy3p = snap.bots.find((b) => b.botId === 'id-agy-3p')
  assert.equal(agy3p?.overallStatus, 'Wait reset')

  // Copilot Chat vs Completions remain separate.
  const copilot = snap.bots.find((b) => b.botId === 'id-copilot')
  assert.equal(copilot?.overallStatus, 'Throttle')
  assert.equal(copilot?.windows.length, 1)
  assert.equal(copilot?.windows[0].pool, 'Chat')
  assert.equal(snap.pools.find((p) => p.pool === 'copilot-completions')?.overallStatus, 'Surplus')
})

test('missing, stale, malformed, free/local vs unknown, and roster failure without static fallback', () => {
  const malformed = evaluateWindowRow(
    {
      Provider: 'bad-format',
      Window: '5h',
      UsedPct: 'oops%',
      RemainingPct: '100%'
    },
    NOW
  )
  assert.equal(malformed.status, 'Malformed')

  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [
      { id: 'id-atlas', name: 'Atlas', agent: 'claude' },
      { id: 'id-hangar', name: 'Hangar', agent: 'goose' },
      { id: 'id-otto', name: 'Otto', agent: 'opencode2' },
      { id: 'id-mystery', name: 'Mystery', agent: 'unknown-agent' }
    ],
    capturedAtUnixBySeries: {
      'claude|default|session': NOW - (STALE_AFTER_SEC + 120)
    },
    rows: [
      {
        Provider: 'claude|default|session',
        Window: '5h',
        UsedPct: '20%',
        RemainingPct: '80%',
        TimeLeft: '2h 0m',
        TimeLeftPct: '40%',
        ResetLocal: '12-17 5:00 AM'
      }
    ]
  })

  assert.equal(snap.bots.find((b) => b.bot === 'Atlas')?.overallStatus, 'Stale')
  assert.equal(snap.bots.find((b) => b.bot === 'Hangar')?.overallStatus, 'Free/Local')
  assert.equal(snap.bots.find((b) => b.bot === 'Otto')?.overallStatus, 'Free/Local')
  assert.equal(snap.bots.find((b) => b.bot === 'Mystery')?.overallStatus, 'Unknown')

  const failedRoster = buildQuotaSnapshot({
    nowUnix: NOW,
    rosterOk: false,
    rosterError: 'orca CLI error',
    roster: BASE_ROSTER,
    rows: []
  })
  assert.equal(failedRoster.rosterOk, false)
  assert.equal(failedRoster.bots.length, 0)
})

test('sortBots supports A-Z default and Remaining quota sort with ties and unknown/free last', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    fallbackCapturedAtUnix: NOW - 60,
    roster: [
      { id: 'id-zara', name: 'Zara', agent: 'codex' },
      { id: 'id-atlas', name: 'Atlas', agent: 'claude' },
      { id: 'id-radar', name: 'Radar', agent: 'claude' },
      { id: 'id-hangar', name: 'Hangar', agent: 'goose' },
      { id: 'id-mystery', name: 'AlphaUnknown', agent: 'unknown-agent' }
    ],
    rows: [
      {
        Provider: 'claude|default|session',
        Window: '5h',
        UsedPct: '39%',
        RemainingPct: '61%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:00 AM'
      },
      {
        Provider: 'claude|default|weekly',
        Window: '7d',
        UsedPct: '77%',
        RemainingPct: '23%',
        TimeLeft: '1d 6h',
        TimeLeftPct: '18%',
        ResetLocal: '12-18 10:00 AM'
      },
      {
        Provider: 'codex|default|session',
        Window: '5h',
        UsedPct: '85%',
        RemainingPct: '15%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:00 AM'
      }
    ]
  })

  assert.deepEqual(
    sortBots(snap.bots, 'az').map((b) => b.bot),
    ['AlphaUnknown', 'Atlas', 'Hangar', 'Radar', 'Zara']
  )

  // Remaining: Zara (15%), Atlas (23%), Radar (23%, alphabetical tie), then AlphaUnknown & Hangar last (alphabetical)
  const byRem = sortBots(snap.bots, 'remaining')
  assert.deepEqual(
    byRem.map((b) => b.bot),
    ['Zara', 'Atlas', 'Radar', 'AlphaUnknown', 'Hangar']
  )
  assert.equal(byRem[3].overallStatus, 'Unknown')
  assert.equal(byRem[4].overallStatus, 'Free/Local')
})

test('live modelId, orchestrator AGY routing, free/local patterns, and assignment fallback', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    fallbackCapturedAtUnix: NOW - 60,
    roster: [
      { id: 'id-wingman', name: 'Wingman', agent: 'antigravity', modelId: 'orchestrator-v1', model: 'Orchestrator' },
      { id: 'id-atlas', name: 'Atlas', agent: 'antigravity' }, // live gives nothing -> uses assignment fallback
      { id: 'id-local', name: 'LocalModelBot', agent: 'gemini', modelId: 'ollama/qwen3.5:9b' },
      { id: 'id-free', name: 'FreeModelBot', agent: 'gemini', modelId: 'opencode/deepseek-v4.1-flash-free' }
    ],
    assignments: {
      'id-atlas': 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|3p'
    },
    rows: [
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h',
        Window: '5h',
        UsedPct: '30%',
        RemainingPct: '70%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      },
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|3p-5h',
        Window: '5h',
        UsedPct: '45%',
        RemainingPct: '55%',
        TimeLeft: '2h 0m',
        TimeLeftPct: '40%',
        ResetLocal: '12-17 5:11 AM'
      }
    ]
  })

  assert.equal(snap.bots.find((b) => b.bot === 'Wingman')?.overallStatus, 'Surplus')
  assert.equal(snap.bots.find((b) => b.bot === 'Wingman')?.model, 'Orchestrator')
  assert.equal(snap.bots.find((b) => b.bot === 'Atlas')?.overallStatus, 'Surplus')
  assert.equal(snap.bots.find((b) => b.bot === 'Atlas')?.pool, '3p')
  assert.equal(snap.bots.find((b) => b.bot === 'LocalModelBot')?.overallStatus, 'Free/Local')
  assert.equal(snap.bots.find((b) => b.bot === 'FreeModelBot')?.overallStatus, 'Free/Local')
})

test('explicit assignment overrides an auto-detected mappingVerified pool and updates mappedBots', () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    fallbackCapturedAtUnix: NOW - 60,
    roster: [{ id: 'id-atlas', name: 'Atlas', agent: 'claude' }],
    assignments: {
      'id-atlas': 'codex|default|codex'
    },
    rows: [
      {
        Provider: 'claude|default|session',
        Window: '5h',
        UsedPct: '10%',
        RemainingPct: '90%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      },
      {
        Provider: 'codex|default|session',
        Window: '5h',
        UsedPct: '90%',
        RemainingPct: '10%',
        TimeLeft: '1h 30m',
        TimeLeftPct: '30%',
        ResetLocal: '12-17 4:11 AM'
      }
    ]
  })

  const atlas = snap.bots.find((b) => b.bot === 'Atlas')
  assert.equal(atlas?.provider, 'codex')
  assert.equal(atlas?.overallStatus, 'Throttle')
  assert.deepEqual(snap.pools.find((p) => p.provider === 'claude')?.mappedBots, [])
  assert.deepEqual(snap.pools.find((p) => p.provider === 'codex')?.mappedBots, ['Atlas'])
})
