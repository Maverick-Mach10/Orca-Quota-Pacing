import { coreTempSnapshot, parseCoreTemp } from './coretemp'
import { Buffer } from 'node:buffer'
import { parseHwinfo, snapshot } from './hwinfo'
import { cpus } from 'node:os'
import { execFile } from 'node:child_process'
import { win32 } from 'node:path'

export function ticks() {
  const processors = cpus()
  const cores = processors.map(({ times: t }) => ({
    idle: t.idle, total: t.idle + t.user + t.sys + t.nice + t.irq
  }))
  const sum = cores.reduce((a,b) => ({idle:a.idle+b.idle, total:a.total+b.total}), { idle:0, total:0 })
  return { ...sum, cores, model: processors[0]?.model.trim() || 'CPU' }
}

export function parseSensor(output: string) {
  const raw = output.trim()
  const tenths = /^\d{4}$/.test(raw) ? Number(raw) : NaN
  // Round to the nearest tenth using integer hundredths to avoid floating point ties.
  const hundredths = tenths * 10 - 27315
  return hundredths >= 0 && hundredths <= 15000
    ? { cpuWatts: null, temperature: Math.round(hundredths / 10) / 10, source: 'ACPI thermal zone (may differ from CPU package)' }
    : { cpuWatts: null, temperature: null, source: 'ACPI thermal zone unavailable' }
}

export async function sensor(root: string) {
  const exe = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const query = 'Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1 -ExpandProperty CurrentTemperature'
  const run = (command: string, maxBuffer = 65536) => new Promise<string>(resolve => {
    execFile(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', command],
      { maxBuffer, shell: false, windowsHide: true, timeout: 2500, encoding: 'utf8' },
      (error, stdout) => resolve(error ? '' : stdout))
  })
  const core = parseCoreTemp(Buffer.from(await run(coreTempSnapshot), 'base64'))
  if (core && core.temperature !== null && core.cpuWatts !== null) return core
  const raw = await run(snapshot, 6 * 1024 * 1024)
  const hw = parseHwinfo(Buffer.from(raw, 'base64'))
  const heat = core?.temperature != null ? core : hw?.temperature != null ? hw : parseSensor(await run(query))
  return { ...heat, cpuWatts: core?.cpuWatts ?? hw?.cpuWatts ?? null }
}
