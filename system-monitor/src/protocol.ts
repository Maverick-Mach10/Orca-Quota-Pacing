export type GPU = {
  name: string
  load: number | null
  watts: number | null
  temp: number | null
  used: number | null
  total: number | null
  percent: number | null
}
export type Sample = { cpuWatts: number | null; cpu: number | null; model: string; cores: (number | null)[]; temperature: number | null; source: string; cards: GPU[]; diagnostic?: string; time: string }

declare module 'orca' {
  interface PluginRequests { sample: { output: Sample } }
  interface PluginPanelEvents { metrics: Sample }
}

export function formatTemperature(celsius: number | null, compact = false) {
  if (celsius === null) return 'N/A'
  const scale = compact ? 1 : 10
  const round = (value: number) => Math.round(value * scale) / scale
  return round(celsius) + '°C' + (compact ? '/' : ' / ') + round(celsius * 9 / 5 + 32) + '°F'
}

export function metric(value: number | null, unit = '%') {
  return value === null ? 'N/A' : value + unit
}
