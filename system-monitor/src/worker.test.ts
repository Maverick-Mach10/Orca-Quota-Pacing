import { parseSensor } from './cpu'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('CPU deltas and unavailable readings', () => {
  const start = { idle: 20, total: 100 }
  assert.equal(main.utilization(start, start), null)
  assert.equal(main.utilization(start, { idle: 80, total: 200 }), 40)
})
test('multiple cards, unknown temperature and zero capacity', () => {
  const cards = main.parseCards('A, 0, N/A, 30, 90, N/A\nB, 42, 50, 0, 0, 0')
  assert.equal(cards[0].percent, 33.3)
  assert.equal(cards[0].temp, null)
  assert.equal(cards[1].percent, null)
  const bar = main.status({ model:'i9-12900K', cores:[20,0], ...parseSensor(''), cards, cpu: 10, time: 'now' })
  assert.ok(bar.tooltip.includes('B · 42%'))
  assert.ok(bar.text.includes('30/90 33.3%'))
  assert.ok(bar.text.includes('i9-12900K 10% N/A 2LP↑20%'))
  assert.ok(bar.text.length <= 64)
})
test('dual temperatures fit the status bar and retain precision in the tooltip', () => {
  const cards = main.parseCards('A, 100, 100, 12345, 24000, 23.52')
  const bar = main.status({ model: 'i9-12900K', cores: Array(32).fill(100), source: 'test',
    cpuWatts: 34.8, temperature: 42.5, cards, cpu: 100, time: 'now' })
  assert.ok(bar.text.includes('35W'))
  assert.ok(bar.text.includes('24W'))
  assert.ok(bar.tooltip.includes('23.52 W'))
  assert.ok(bar.text.includes('43°C/109°F'))
  assert.ok(bar.text.includes('100°C/212°F'))
  assert.ok(bar.text.length <= 64)
  assert.ok(bar.tooltip.includes('42.5°C / 108.5°F'))
  assert.ok(bar.tooltip.includes('100°C / 212°F'))
})
test('worker schedules temperature polling every five seconds', async () => {
  const original = globalThis.setInterval
  const delays: number[] = []
  try {
    globalThis.setInterval = ((callback: () => void, delay: number) => {
      delays.push(delay)
      return original(callback, delay)
    }) as typeof setInterval
    const worker = await mountWorker(main, { host: mockHost() })
    try {
      await worker.request('sample')
      assert.deepEqual(delays, [5000])
    } finally { await worker.deactivate() }
  } finally { globalThis.setInterval = original }
})

test('local worker sample', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  try {
    const data = await worker.request('sample')
    const call = host.calls.find(c => c.method === 'statusBar.update')
    assert.deepEqual(call?.params, main.status(data))
    console.log(JSON.stringify(call))
    assert.deepEqual(worker.refusals, [])
    assert.ok(data.time)
  } finally { await worker.deactivate() }
})

test('filtered Windows environment supplies NVML paths and finds PATH candidates', () => {
  const { child, paths } = main.discovery({ Path: ';.;"D:\\GPU Tools"', SYSTEMDRIVE: 'C:' })
  assert.equal(child.SystemRoot, 'C:\\Windows')
  assert.equal(child.ProgramFiles, 'C:\\Program Files')
  assert.equal(paths[0], 'C:\\Windows\\System32\\nvidia-smi.exe')
  assert.equal(paths[2], 'D:\\GPU Tools\\nvidia-smi.exe')
})
test('missing executable reports where to look without spawning', async () => {
  const result = await main.queryEnvironment({}, () => false)
  assert.deepEqual(result.cards, [])
  assert.ok(result.diagnostic?.includes('not found'))
})
test('independent logical processor deltas and new cores', () => {
  const zero = { idle: 0, total: 0 }
  assert.deepEqual(main.loads([zero,zero], [{idle:20,total:100},{idle:100,total:100},zero]), [80,0,null])
})
test('converts ACPI tenths of Kelvin to Celsius', () => {
  assert.equal(parseSensor('  3156\r\n').temperature, 42.5)
})
test('missing ACPI output is unavailable', () => {
  assert.equal(parseSensor('').temperature, null)
  assert.equal(parseSensor('  \r\n').temperature, null)
})
test('rejects malformed and implausible ACPI values', () => {
  for (const raw of ['3156 K', '315.6', '3100\n3200', 'NaN', '0', '2000', '5000', '4294967295']) {
    assert.equal(parseSensor(raw).temperature, null)
  }
})

import { Buffer } from 'node:buffer'
import { parseHwinfo } from './hwinfo'
import { sensor } from './cpu'

function fixture() {
  const b = Buffer.alloc(44 + 392 + 920)
  b.write('HWiS')
  b.writeUInt32LE(2, 4)
  ;[44,392,1,436,460,2].forEach((v,i) => b.writeUInt32LE(v,20+i*4))
  b.write('CPU [#0]',52)
  for (const pos of [436,896]) {
    b.writeUInt32LE(1,pos)
    b.write(pos === 436 ? 'CPU (Tctl/Tdie)' : 'CPU Package',pos+12)
    b.write('°C',pos+268,'latin1')
    b.writeDoubleLE(pos === 436 ? 45 : 51.26,pos+284)
  }
  return b
}

test('SM2 prefers package and ignores wrong types, indexes and invalid temperatures', () => {
  const b = fixture()
  assert.equal(parseHwinfo(b)?.temperature,51.3)
  b.writeUInt32LE(2,896)
  assert.equal(parseHwinfo(b)?.temperature,45)
  b.writeUInt32LE(1,440)
  assert.equal(parseHwinfo(b),null)
  b.writeUInt32LE(0,440)
  b.writeDoubleLE(NaN,720)
  assert.equal(parseHwinfo(b),null)
})
test('SM2 rejects unavailable, truncated, unrelated and corrupt data', () => {
  assert.equal(parseHwinfo(Buffer.alloc(0)),null)
  assert.equal(parseHwinfo(fixture().subarray(0,-1)),null)
  for (const [offset,value] of [[0,0],[4,3],[24,20],[32,44],[36,100],[40,0xffffffff]]) {
    const b = fixture()
    b.writeUInt32LE(value,offset)
    assert.equal(parseHwinfo(b),null)
  }
  const gpu = fixture()
  gpu.write('GPU',52)
  assert.equal(parseHwinfo(gpu),null)
})
test('live temperature probe tolerates unavailable providers', async () => {
  const reading = await sensor(main.discovery(process.env).child.SystemRoot)
  console.log(JSON.stringify(reading))
  assert.ok(reading.temperature === null || (reading.temperature >= 0 && reading.temperature <= 150))
})

import { parseCoreTemp } from './coretemp'

function coreFixture() {
  const data = Buffer.alloc(4740)
  data.writeUInt32LE(2, 2688)
  data.writeUInt32LE(2, 1536)
  data.writeUInt32LE(1, 1540)
  data.writeFloatLE(42.25, 1544)
  data.writeFloatLE(57.5, 1548)
  return data
}

test('Core Temp selects the hottest valid active core', () => {
  const b = coreFixture()
  b.writeFloatLE(110, 1552)
  assert.equal(parseCoreTemp(b)?.temperature, 57.5)
  assert.equal(parseCoreTemp(b)?.source, 'Core Temp max core')
  for (const bad of [NaN, Infinity, -1, 151, 0]) {
    b.writeFloatLE(bad, 1548)
    assert.equal(parseCoreTemp(b)?.temperature, 42.3)
  }
  b.writeFloatLE(0, 1544)
  assert.equal(parseCoreTemp(b), null)
})

test('Core Temp converts Fahrenheit and uses each socket TjMax for distances', () => {
  const b = coreFixture()
  b[2684] = 1
  b.writeFloatLE(104, 1544)
  assert.equal(parseCoreTemp(b)?.temperature, 40)
  b[2685] = 1
  assert.equal(parseCoreTemp(b), null)
  b.writeUInt32LE(1, 1536)
  b.writeUInt32LE(2, 1540)
  b.writeUInt32LE(90, 1024)
  b.writeUInt32LE(100, 1028)
  b.writeFloatLE(36, 1548)
  assert.equal(parseCoreTemp(b)?.temperature, 80)
  b[2684] = 0
  assert.equal(parseCoreTemp(b)?.temperature, 64)
})

test('Core Temp rejects truncated, unknown and invalid layouts', () => {
  assert.equal(parseCoreTemp(coreFixture().subarray(0, -1)), null)
  for (const [offset, value] of [[2688, 3], [1536, 0], [1540, 0], [1536, 257], [1540, 129], [2684, 2], [2685, 2]]) {
    const b = coreFixture()
    b.writeUInt32LE(value, offset)
    assert.equal(parseCoreTemp(b), null)
  }
  const b = coreFixture()
  b.writeUInt32LE(100, 1536)
  b.writeUInt32LE(3, 1540)
  assert.equal(parseCoreTemp(b), null)
})

test('power draw preserves card names and load when watts are unavailable', () => {
  const cards = main.parseCards('"A, B", 17, 42, 1, 2, [Not Supported]\nC, 1, 2, 3, 4, -1\nD, 2, 3, 4, 5, 0.00')
  assert.equal(cards[0].name, 'A, B')
  assert.equal(cards[0].load, 17)
  assert.deepEqual(cards.map(card => card.watts), [null, null, 0])
})

test('Core Temp sums active socket power only when complete', () => {
  const b = coreFixture()
  b.writeUInt32LE(2, 1540)
  b.writeFloatLE(34.796, 3204)
  for (const bad of [0, -1, Infinity, NaN]) {
    b.writeFloatLE(bad, 3208)
    assert.equal(parseCoreTemp(b)?.cpuWatts, null)
    assert.equal(parseCoreTemp(b)?.temperature, 57.5)
  }
  b.writeFloatLE(20, 3208)
  assert.equal(parseCoreTemp(b)?.cpuWatts, 54.8)
})

test('SM2 package watts require a CPU sensor and watt unit', () => {
  const b = fixture()
  b.writeUInt32LE(5, 436)
  b.write('CPU Package Power\0', 448)
  b.write('W\0', 704)
  assert.equal(parseHwinfo(b)?.cpuWatts, 45)
  assert.equal(parseHwinfo(b)?.temperature, 51.3)
  b.write('V', 704)
  assert.equal(parseHwinfo(b)?.cpuWatts, null)
  b.write('W', 704)
  b.writeUInt32LE(0, 896)
  assert.equal(parseHwinfo(b)?.cpuWatts, 45)
  b.write('GPU', 52)
  assert.equal(parseHwinfo(b), null)
})
