import { atom, Badge, Card, Heading, plugin, read, Row, set, Stack, Text, type PanelContext } from 'orca'
import { formatTemperature, metric, type Sample } from './protocol'

const sample = atom<Sample | null>(null)
const failed = atom(false)

export function setup(ctx: PanelContext) {
  ctx.subscriptions.push(plugin.on('metrics', data => set(sample, data)))
  void plugin.request('sample').then(data => set(sample, data)).catch(() => set(failed, true))
}

export default function Panel() {
  const data = read(sample)
  if (!data) return <Text>{read(failed) ? 'Hardware worker unavailable.' : 'Reading hardware…'}</Text>
  return <Stack gap="md">
    <Card title={data.model}>
      <Row justify="between"><Text>CPU package power</Text><Text>{metric(data.cpuWatts, ' W')}</Text></Row>
      <Row justify="between"><Text>CPU temperature</Text><Text>{formatTemperature(data.temperature)}</Text></Row>
      <Text muted size="xs">{data.source}</Text>
      <Row justify="between">
        <Heading>CPU utilization</Heading>
        <Badge tone="accent">{metric(data.cpu)}</Badge>
      </Row>
    </Card>
    {data.cards.length === 0 && <Text>NVIDIA data unavailable. {data.diagnostic || 'Check the driver and nvidia-smi.'}</Text>}
    {data.cards.map((g, i) => <Card key={i} title={g.name}>
      <Stack gap="sm">
        <Row justify="between"><Text>GPU power</Text><Text>{metric(g.watts, ' W')}</Text></Row>
        <Row justify="between"><Text>GPU temperature</Text><Text>{formatTemperature(g.temp)}</Text></Row>
        <Row justify="between"><Text>GPU utilization</Text><Badge tone="accent">{metric(g.load)}</Badge></Row>
        <Row justify="between"><Text>VRAM utilization</Text><Badge tone="accent">{metric(g.percent)}</Badge></Row>
        <Text muted>{metric(g.used, ' MiB')} used of {metric(g.total, ' MiB')}</Text>
      </Stack>
    </Card>)}
    <Card title={'Logical processors · ' + data.cores.length}>
      <Stack gap="xs">
        {data.cores.map((_, i) => i % 3 === 0 ? <Row key={i} justify="between">
          {data.cores.slice(i, i + 3).map((v, j) =>
            <Text key={j} size="sm">{'LP ' + (i + j) + ' · ' + metric(v)}</Text>)}
        </Row> : null)}
      </Stack>
    </Card>
    <Text muted size="xs">Updated {data.time}</Text>
  </Stack>
}
