import { Buffer } from 'node:buffer'

// Copy a bounded, read-only SM2 snapshot. Never create a mapping when sharing is off.
export const snapshot = String.raw`
$ErrorActionPreference = 'Stop'
foreach ($name in 'Global\HWiNFO_SENS_SM2','Local\HWiNFO_SENS_SM2') {
  try {
    $map = [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting($name,[IO.MemoryMappedFiles.MemoryMappedFileRights]::Read)
  } catch { continue }
  try {
    $view = $map.CreateViewAccessor(0,0,[IO.MemoryMappedFiles.MemoryMappedFileAccess]::Read)
    try {
      if ($view.Capacity -lt 44 -or $view.Capacity -gt 4194304) { return }
      $bytes = New-Object byte[] ([int]$view.Capacity)
      if ($view.ReadArray(0,$bytes,0,$bytes.Length) -eq $bytes.Length) {
        [Console]::Write([Convert]::ToBase64String($bytes))
      }
    } finally { $view.Dispose() }
  } finally { $map.Dispose() }
  return
}
`

export function parseHwinfo(data: Buffer) {
  if (data.length < 44 || data.length > 4194304 || data.toString('latin1',0,4) !== 'HWiS') return null
  const version = data.readUInt32LE(4)
  if (version !== 1 && version !== 2) return null
  // Packed SM2 header. Version 2 appends UTF-8 strings to the original records.
  const section = (offset: number, minimum: number) => {
    const start = data.readUInt32LE(offset)
    const stride = data.readUInt32LE(offset + 4)
    const count = data.readUInt32LE(offset + 8)
    if (start < 44 || stride < minimum || !count || count > (data.length - start) / stride) return null
    return { start, stride, count }
  }
  const sensors = section(20, version === 2 ? 392 : 264)
  const readings = section(32, version === 2 ? 460 : 316)
  if (!sensors || !readings || sensors.start + sensors.count * sensors.stride > readings.start) return null
  const field = (pos: number, size = 128) => data.toString('latin1', pos, pos + size).split('\0')[0].trim()
  const choices = ['CPU Package', 'CPU (Tctl/Tdie)', 'CPU Die (average)', 'CPU (Tdie)', 'Core Temperatures', 'Core Max']
  let best = choices.length
  let result = null
  let cpuWatts: number | null = null
  for (let i = 0; i < readings.count; i++) {
    const pos = readings.start + i * readings.stride
    const index = data.readUInt32LE(pos + 4)
    if (index >= sensors.count) continue
    if (data.readUInt32LE(pos) === 5 && field(pos + 12) === 'CPU Package Power' &&
        field(pos + 268, 16) === 'W' && /^CPU\b/i.test(field(sensors.start + index * sensors.stride + 8))) {
      const watts = data.readDoubleLE(pos + 284)
      if (Number.isFinite(watts) && watts > 0) cpuWatts ??= Math.round(watts * 10) / 10
    }
    if (data.readUInt32LE(pos) !== 1) continue
    const label = field(pos + 12)
    const rank = choices.indexOf(label)
    if (rank < 0 || rank >= best || !/^CPU\b/i.test(field(sensors.start + index * sensors.stride + 8))) continue
    const unit = field(pos + 268, 16)
    if (!/^(?:Â?°)?[CF]$/.test(unit)) continue
    const value = data.readDoubleLE(pos + 284)
    const c = unit.endsWith('F') ? (value - 32) / 1.8 : value
    if (!Number.isFinite(c) || c < 0 || c > 150) continue
    best = rank
    result = { temperature: Math.round(c * 10) / 10, source: 'HWiNFO ' + label }
  }
  if (result) return { ...result, cpuWatts }
  return cpuWatts === null ? null : { cpuWatts, temperature: null, source: '' }
}
