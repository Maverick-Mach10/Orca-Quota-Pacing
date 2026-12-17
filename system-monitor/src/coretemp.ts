import { Buffer } from 'node:buffer'

// CoreTempSharedDataEx, 4-byte alignment, https://www.alcpu.com/CoreTemp/developers.html
const size = 4740
export const coreTempSnapshot = String.raw`
$ErrorActionPreference = 'Stop'
$map = [IO.MemoryMappedFiles.MemoryMappedFile]::OpenExisting('CoreTempMappingObjectEx',[IO.MemoryMappedFiles.MemoryMappedFileRights]::Read)
try {
  # A fixed-size view fails for undersized mappings and bounds the copy for page-rounded ones.
  $view = $map.CreateViewAccessor(0,${size},[IO.MemoryMappedFiles.MemoryMappedFileAccess]::Read)
  try {
    $bytes = New-Object byte[] ${size}
    if ($view.ReadArray(0,$bytes,0,$bytes.Length) -eq $bytes.Length) {
      [Console]::Write([Convert]::ToBase64String($bytes))
    }
  } finally { $view.Dispose() }
} finally { $map.Dispose() }
`

export function parseCoreTemp(data: Buffer) {
  if (data.length < size || data.readUInt32LE(2688) !== 2) return null
  const cores = data.readUInt32LE(1536)
  const sockets = data.readUInt32LE(1540)
  if (!cores || !sockets || sockets > 128 || cores * sockets > 256) return null
  const fahrenheit = data[2684]
  const delta = data[2685]
  if (fahrenheit > 1 || delta > 1) return null

  let hottest = -Infinity
  for (let i = 0; i < cores * sockets; i++) {
    const raw = data.readFloatLE(1544 + i * 4)
    if (!Number.isFinite(raw) || raw < 0) continue
    let c = fahrenheit ? (raw - 32) / 1.8 : raw
    if (delta) {
      const limit = data.readUInt32LE(1024 + Math.floor(i / cores) * 4)
      if (!limit || limit > 150) continue
      c = limit - (fahrenheit ? raw / 1.8 : raw)
    }
    if (c > 0 && c <= 150) hottest = Math.max(hottest, c)
  }
  // v2 fPower follows uiTdp[128]. Never report a partial socket total.
  let watts = 0
  for (let i = 0; i < sockets; i++) {
    const value = data.readFloatLE(3204 + i * 4)
    if (!Number.isFinite(value) || value <= 0) { watts = 0; break }
    watts += value
  }
  const cpuWatts = watts ? Math.round(watts * 10) / 10 : null
  return hottest === -Infinity ? (cpuWatts === null ? null : { cpuWatts, temperature: null, source: '' })
    : { cpuWatts, temperature: Math.round(hottest * 10) / 10, source: 'Core Temp max core' }
}
