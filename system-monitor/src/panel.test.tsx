import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('recovers from missing cards and shows per-card capacities', async () => {
  const cpuInfo = { model: 'Test CPU', cores: [12, 20], cpuWatts: null, temperature: null, source: 'No sensor' }
  const host = mockHost({ requests: { sample: () => ({ ...cpuInfo, cpu: 4, cards: [], time: 'now' }) } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ role: 'status' })?.text, '4%')
  assert.ok(view.find({ text: 'LP 1 · 20%' }))
  assert.ok(view.find({ text: 'No sensor' }))
  const gpu = { watts: null, load: 3, temp: null, used: 25, total: 100, percent: 25, name: 'A' }
  await view.post('metrics', { ...cpuInfo, cpu: 9, cards: [gpu, { ...gpu, name: 'B', total: 200, percent: 12.5 }], time: 'later' })
  assert.ok(view.find({ text: '25 MiB used of 200 MiB' }))
  assert.ok(view.find({ text: '25 MiB used of 100 MiB' }))
  assert.ok(view.find({ text: 'N/A' }))
  await view.post('metrics', { ...cpuInfo, cpuWatts: 34.8, temperature: 42.5, cpu: 9, cards: [{ ...gpu, watts: 23.52, temp: 0 }], time: 'now' })
  assert.ok(view.find({ text: '42.5°C / 108.5°F' }))
  assert.ok(view.find({ text: '0°C / 32°F' }))
  assert.ok(view.find({ text: '34.8 W' }))
  assert.ok(view.find({ text: '23.52 W' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
