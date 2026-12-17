import { defineCheck } from 'orca/testing'
import { buildQuotaSnapshot } from './pacing'

const NOW = 1797505000

const seeded = buildQuotaSnapshot({
  nowUnix: NOW,
  roster: [
    { id: 'bot-wingman', name: 'Wingman', agent: 'antigravity', model: 'gemini-4-hydrogen' },
    { id: 'bot-atlas', name: 'Atlas', agent: 'claude' },
    { id: 'bot-eagle', name: 'Eagle', agent: 'codex' },
    { id: 'bot-copilot', name: 'GitHub CoPilot', agent: 'copilot' },
    { id: 'bot-hangar', name: 'Hangar', agent: 'goose', model: 'qwen3.5:9b' }
  ],
  capturedAtUnixBySeries: {
    'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-5h': NOW - 60,
    'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|gemini-weekly': NOW - 60,
    'antigravity|6dc2350a-2b42-4067-bbc5-25ac5daffa32|3p-5h': NOW - 60,
    'claude|default|session': NOW - 120,
    'claude|default|weekly': NOW - 120,
    'codex|default|session': NOW - 180,
    'codex|default|weekly': NOW - 180,
    'copilot|default|Chat': NOW - 240,
    'copilot|default|Completions': NOW - 240
  },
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
      UsedPct: '0%',
      RemainingPct: '100%',
      TimeLeft: 'Idle',
      TimeLeftPct: 'N/A',
      ResetLocal: 'N/A'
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
      Provider: 'claude|default|session',
      Window: '5h',
      UsedPct: '39%',
      RemainingPct: '61%',
      TimeLeft: '0h 28m',
      TimeLeftPct: '9%',
      ResetLocal: '12-17 3:40 AM'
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

export default defineCheck({
  seeded: { storage: { lastSnapshot: seeded } }
})
