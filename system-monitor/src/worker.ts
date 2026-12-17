import type { OrcaWorkerApi } from 'orca/worker'
import { ticks, sensor, parseSensor } from './cpu'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'
import { formatTemperature, metric, type GPU, type Sample } from './protocol'

type Tick = { idle: number; total: number }
export function loads(before: Tick[], current: Tick[]) {
  return current.map((t,i) => before[i] ? utilization(before[i], t) : null)
}

export function utilization(before: Tick, after: Tick) {
  const elapsed = after.total - before.total
  const idle = after.idle - before.idle
  return elapsed > 0 && idle >= 0 && idle <= elapsed ? Math.round(100 * (1 - idle / elapsed)) : null
}

export function parseCards(csv: string): GPU[] {
  const cards: GPU[] = []
  for (const row of csv.trim().split(/\r?\n/)) {
    const parts = row.split(',').map(s => s.trim())
    if (parts.length < 6) continue
    const power = parts.pop()!
    const watts = /^\d+(?:\.\d+)?$/.test(power) && Number.isFinite(Number(power)) ? Number(power) : null
    const [load, temp, used, total] = parts.splice(-4).map(s => /^\d+$/.test(s) ? Number(s) : null)
    const percent = used !== null && total ? Math.round(1000 * used / total) / 10 : null
    cards.push({ name: parts.join(', ').replace(/^"|"$/g, ''), load, temp, watts, used, total, percent })
  }
  return cards
}

type Environment = Record<string, string | undefined>

export function discovery(env: Environment) {
  const values = new Map(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]))
  const root = values.get('SYSTEMROOT') || values.get('WINDIR') ||
    win32.join(values.get('SYSTEMDRIVE') || 'C:', '\\Windows')
  // Orca filters ProgramFiles. Without it NVML can exit 255 even from System32.
  const programs = values.get('PROGRAMFILES') || win32.join(win32.parse(root).root, 'Program Files')
  const child = { ...env, SystemRoot: root, ProgramFiles: programs }
  const dirs = [
    win32.join(root, 'System32'),
    win32.join(programs, 'NVIDIA Corporation', 'NVSMI'),
    ...(values.get('PATH') || '').split(';').map(dir => dir.trim().replace(/^"|"$/g, ''))
  ]
  // Ignore empty and relative PATH entries to avoid searching the working directory.
  const paths = dirs.filter(dir => /^[a-z]:[\\/]/i.test(dir))
    .map(dir => win32.join(dir, 'nvidia-smi.exe'))
  return { child, paths: [...new Set(paths)] }
}

export async function queryEnvironment(env: Environment, exists = existsSync): Promise<Pick<Sample, 'cards' | 'diagnostic'>> {
  const { child, paths } = discovery(env)
  const exe = paths.find(path => exists(path))
  if (!exe) return { cards: [], diagnostic: 'nvidia-smi.exe not found in System32, NVSMI or PATH.' }
  return new Promise(resolve => {
    execFile(exe, [
      '--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total,power.draw',
      '--format=csv,noheader,nounits'
    ], { env: child, windowsHide: true, shell: false, timeout: 3000, encoding: 'utf8' },
    (error, stdout, stderr) => {
      const cards = error ? [] : parseCards(stdout)
      if (cards.length) return resolve({ cards })
      const detail = (stderr.trim() || stdout.trim()).split(/\r?\n/)[0].slice(0, 140)
      const reason = error ? (error.killed ? 'timed out' : 'failed (' + error.code + ')') : 'returned no cards'
      resolve({ cards, diagnostic: 'nvidia-smi ' + reason + (detail ? ': ' + detail : '.') })
    })
  })
}

export function status({ cpuWatts, cpu, cards, diagnostic, model, cores, temperature }: Sample) {
  const first = cards[0]
  const peak = Math.max(-1, ...cores.map(x => x ?? -1))
  const chip = model.match(/i[3579]-\w+/i)?.[0] || model.slice(0, 10)
  const cpuStats = ' ' + metric(cpu) + ' ' + formatTemperature(temperature, true)
  const label = chip + cpuStats
  const processors = ' ' + cores.length + 'LP↑' + metric(peak < 0 ? null : peak)
  const gpu = first ? ' GPU ' + metric(first.load) + ' ' + formatTemperature(first.temp, true) : ' GPU N/A'
  const capacity = first ? metric(first.used, '') + '/' + metric(first.total, '') + ' ' : ''
  const vram = first ? ' VRAM ' + metric(first.percent) : ''
  const full = first ? ' VRAM ' + capacity + metric(first.percent) : ''
  const cpuPower = cpuWatts === null ? '' : ' ' + Math.round(cpuWatts) + 'W'
  const gpuPower = first?.watts == null ? '' : ' ' + Math.round(first.watts) + 'W'
  const powered = label + cpuPower + gpu + gpuPower
  const text = [
    ...(cpuPower || gpuPower ? [powered + vram, powered, 'CPU' + cpuStats + cpuPower + gpu + gpuPower] : []),
    label + processors + gpu + full,
    label + processors + gpu + vram,
    label + gpu + vram,
    label + gpu
  ].find(value => value.length <= 64) ?? 'CPU' + cpuStats + gpu
  const tooltip = [model + ' · ' + metric(cpu) + ' · ' + formatTemperature(temperature) + ' · ' + metric(cpuWatts, ' W'),
    ...(diagnostic ? [diagnostic] : []), ...cards.map(g =>
      g.name + ' · ' + metric(g.load) + ' · ' + formatTemperature(g.temp) + ' · ' + metric(g.watts, ' W') + ' · VRAM ' +
      metric(g.used, '') + '/' + metric(g.total, ' MiB') + ' (' + metric(g.percent) + ')'
    ), 'LP 0–' + (cores.length - 1) + ' (%): ' + cores.map(v => v ?? '-').join(' ')
  ].join('\n')
  return { id: 'hardware', text, tooltip: tooltip.slice(0, 256) }
}

let timer: ReturnType<typeof setTimeout> | undefined
let heatTimer: ReturnType<typeof setInterval> | undefined
let stopped = false
export default function activate(orca: OrcaWorkerApi) {
  stopped = false
  let prior = ticks()
  let latest: Sample
  let heat: Awaited<ReturnType<typeof sensor>> = parseSensor('')
  const root = discovery(process.env).child.SystemRoot
  async function refreshHeat() {
    heat = await sensor(root).catch(() => parseSensor(''))
  }
  void refreshHeat()
  heatTimer = setInterval(refreshHeat, 5000)
  async function refresh() {
    const gpu = await queryEnvironment(process.env)
    if (gpu.diagnostic && gpu.diagnostic !== latest?.diagnostic) orca.log(gpu.diagnostic)
    if (stopped) return
    const current = ticks()
    latest = { model: current.model, cores: loads(prior.cores, current.cores), ...heat, cpu: utilization(prior, current), ...gpu, time: new Date().toLocaleTimeString('en-US') }
    prior = current
    orca.panels.post('metrics', latest)
    try {
      await orca.host.call('statusBar.update', status(latest))
    } catch (error) {
      orca.log('Status update failed: ' + String(error))
    }
    if (!stopped) timer = setTimeout(refresh, 2000)
  }
  const ready = new Promise<void>(resolve => { timer = setTimeout(resolve, 300) }).then(refresh)
  orca.panels.handle('sample', async () => { await ready; return latest })
}

export function deactivate() {
  stopped = true
  clearTimeout(timer)
  clearInterval(heatTimer)
}
