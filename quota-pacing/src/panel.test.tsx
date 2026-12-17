import { assert, mockHost, mount, test } from 'orca/testing'
import { buildQuotaSnapshot } from './pacing'
import * as panel from './panel'

const NOW = 1797505000

test('panel renders strictest bot statuses, AGY split, and refreshes on button press', async () => {
  let refreshed = false
  const roster = [
    { id: 'id-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' },
    { id: 'id-eagle', name: 'Eagle', agent: 'codex' },
    { id: 'id-hangar', name: 'Hangar', agent: 'goose' }
  ]
  const initial = buildQuotaSnapshot({
    nowUnix: NOW,
    roster,
    fallbackCapturedAtUnix: NOW - 60,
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
        UsedPct: '0%',
        RemainingPct: '100%',
        TimeLeft: 'Idle',
        TimeLeftPct: 'N/A',
        ResetLocal: 'N/A'
      },
      {
        Provider: 'codex|default|session',
        Window: '5h',
        UsedPct: '49%',
        RemainingPct: '51%',
        TimeLeft: '0h 30m',
        TimeLeftPct: '10%',
        ResetLocal: '12-17 3:41 AM'
      },
      {
        Provider: 'codex|default|weekly',
        Window: '7d',
        UsedPct: '24%',
        RemainingPct: '76%',
        TimeLeft: '6d 9h',
        TimeLeftPct: '91%',
        ResetLocal: '12-23 12:41 PM'
      }
    ]
  })

  const updated = buildQuotaSnapshot({
    nowUnix: NOW + 10,
    roster,
    fallbackCapturedAtUnix: NOW + 10,
    rows: [
      {
        Provider: 'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h',
        Window: '5h',
        UsedPct: '96%',
        RemainingPct: '4%',
        TimeLeft: '1h 0m',
        TimeLeftPct: '20%',
        ResetLocal: '12-17 4:11 AM'
      }
    ]
  })

  const host = mockHost({
    requests: {
      'quota.get': () => initial,
      'quota.refresh': () => {
        refreshed = true
        return updated
      }
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Wingman' }))
  assert.ok(view.find({ text: 'Eagle' }))
  assert.ok(view.find({ text: 'Hangar' }))
  await view.press({ text: 'Sort: A-Z' })
  assert.ok(view.find({ text: 'Sort: Left↑' }))
  await view.press({ text: 'Sort: Left↑' })
  assert.ok(view.find({ text: 'Sort: A-Z' }))

  await view.press({ text: 'Pools' })
  assert.ok(view.find({ text: 'AGY Gemini' }))
  assert.ok(view.find({ text: 'AGY 3P (Third-Party)' }))

  await view.press({ text: 'All Bots' })
  await view.press({ text: 'Refresh' })
  assert.equal(refreshed, true)
  assert.ok(view.find({ text: 'Wait reset' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('Pools view renders both 30d Chat and 30d Completions simultaneously without duplicate keys and orders 5h before 7d', async () => {
  const rep = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [
      { id: 'id-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' },
      { id: 'id-copilot', name: 'GitHub CoPilot', agent: 'copilot' }
    ],
    capturedAtUnixBySeries: {
      'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-weekly': NOW - 300,
      'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h': NOW - 300,
      'copilot|default|Chat': NOW - 45000,
      'copilot|default|Completions': NOW - 470000
    },
    rows: [
      // Deliberately 7d before 5h to prove deterministic 5h-first ordering.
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

  const host = mockHost({
    requests: {
      'quota.get': () => rep,
      'quota.refresh': () => rep
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /5h · gemini-5h/ }))
  assert.ok(view.find({ text: 'Used 30% · Left 70%' }))
  assert.ok(view.find({ text: /Reset 12-17 4:11 AM · Fresh/ }))
  assert.ok(view.find({ text: 'Model: gemini-4-hydrogen' }))

  await view.press({ text: 'Pools' })
  assert.ok(view.find({ text: 'Copilot Chat' }))
  assert.ok(view.find({ text: 'Copilot Completions' }))
  assert.ok(view.find({ text: '30d · Chat' }))
  assert.ok(view.find({ text: 'Used 71% · Left 29%' }))
  assert.ok(view.find({ text: '30d · Completions' }))
  assert.ok(view.find({ text: 'Used 0% · Left 100%' }))
  assert.ok(view.find({ text: /Refreshed .* · 2\/4 series stale/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('panel surfaces roster error honestly without static fallback bots', async () => {
  const errSnap = buildQuotaSnapshot({
    nowUnix: NOW,
    rosterOk: false,
    rosterError: 'orca bot list failed',
    rows: []
  })
  const host = mockHost({
    requests: {
      'quota.get': () => errSnap,
      'quota.refresh': () => errSnap
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /Roster unavailable: orca bot list failed/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('bot with default/no account renders no "default" text or duplicate provider repeat', async () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    fallbackCapturedAtUnix: NOW - 60,
    roster: [{ id: 'id-atlas', name: 'Atlas', agent: 'claude', model: 'Opus 5.5 (medium)' }],
    rows: [
      {
        Provider: 'claude|default|session',
        Window: '5h',
        UsedPct: '39%',
        RemainingPct: '61%',
        TimeLeft: '0h 28m',
        TimeLeftPct: '9%',
        ResetLocal: '12-17 3:40 AM'
      }
    ]
  })
  const host = mockHost({
    requests: {
      'quota.get': () => snap,
      'quota.refresh': () => snap
    }
  })

  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'claude' }))
  assert.equal(view.find({ text: /default/i }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('panel renders auto-refresh interval selector (Manual, 5m, 15m, 30m, 60m, 120m) and dispatches quota.setRefreshInterval', async () => {
  const snap = buildQuotaSnapshot({
    nowUnix: NOW,
    roster: [{ id: 'id-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' }],
    capturedAtUnixBySeries: {},
    rows: []
  })
  const calls: number[] = []
  const host = mockHost({
    requests: {
      'quota.get': () => ({ ...snap, refreshIntervalMinutes: 0 }),
      'quota.setRefreshInterval': ({ minutes }) => {
        calls.push(minutes)
        return { ...snap, refreshIntervalMinutes: minutes }
      }
    }
  })

  const view = await mount(panel, { host })
  assert.equal(view.find({ label: 'Auto refresh' }), null)
  const settingsBtn = view.findAll({ type: 'Button' })[0]
  assert.ok(settingsBtn)
  await view.press(settingsBtn)
  assert.ok(view.find({ text: 'Settings' }))
  assert.ok(view.find({ label: 'Auto refresh' }))
  assert.ok(view.find({ text: 'Assign: Off' }))
  await view.press({ text: 'Assign: Off' })
  assert.ok(view.find({ text: 'Assign: On' }))
  await view.select({ label: 'Auto refresh' }, '15')
  assert.deepEqual(calls, [15])
  await view.select({ label: 'Auto refresh' }, '0')
  assert.deepEqual(calls, [15, 0])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
