export type Point = {
  time: number
  cpu: number | null
  memory: number | null
  rx: number | null
  tx: number | null
  restarts: number | null
  unhealthy: boolean
  running: boolean
}
export type Signal = { time: number; op: string; source: string }

export function percentile(values: (number | null)[], p: number) {
  const defined = values.filter((v): v is number => v !== null && Number.isFinite(v)).sort((a, b) => a - b)
  return defined.length ? defined[Math.max(0, Math.ceil(p * defined.length) - 1)] : null
}

export function deltas(points: Point[], key: 'rx' | 'tx') {
  return points.map((point, i) => {
    const previous = points[i - 1]
    const before = previous?.[key],
      after = point[key]
    if (!previous || before == null || after == null || before > after || previous.time >= point.time)
      return null
    return (after - before) / (point.time - previous.time)
  })
}

export function diagnose(points: Point[], limit: number) {
  const alerts: Signal[] = []
  let unhealthy = false,
    pressure = false,
    high = false
  for (const [index, row] of points.entries()) {
    const before = points[index - 1]
    const add = (op: string) => alerts.push({ time: row.time, op, source: 'Metrics' })
    if (row.unhealthy && !unhealthy) add('Health check failed')
    unhealthy = row.unhealthy
    if (!row.running && before?.running) add('Container stopped')
    if (row.restarts != null && before?.restarts != null && row.restarts > before.restarts)
      add('Restart count increased by ' + (row.restarts - before.restarts))
    const full = limit > 0 && row.memory != null && row.memory >= limit * 0.9
    if (full && !pressure) add('Memory reached 90% of the current limit')
    pressure = full
    const baseline = points
      .slice(Math.max(index - 24, 0), index)
      .map((p) => p.cpu)
      .filter((v): v is number => v !== null)
    const spike =
      baseline.length >= 6 && row.cpu !== null && row.cpu > Math.max(50, 3 * (percentile(baseline, 0.5) ?? 0))
    if (spike && !high) add('CPU spiked above three times the recent median')
    high = spike
  }
  const cpu = percentile(
    points.map((p) => p.cpu),
    0.95,
  )
  const ram = percentile(
    points.map((p) => p.memory),
    0.95,
  )
  const peak = percentile(
    points.map((p) => p.memory),
    1,
  )
  const enough = points.filter((p) => p.cpu !== null && p.memory !== null).length >= 6
  return {
    alerts,
    cpu,
    ram,
    cores: enough && cpu !== null ? Math.max(0.1, Math.ceil((cpu * 1.25) / 10) / 10) : null,
    memory: enough && peak ? Math.ceil((peak * 1.25) / 1048576) * 1048576 : null,
  }
}

export function logLines(text: string) {
  const rows: Signal[] = []
  for (const line of text.split('\n')) {
    const time = Date.parse(line.split(' ', 1)[0])
    if (Number.isFinite(time) && /^\d{4}-\d\d-\d\dT/.test(line))
      rows.push({ time: Math.floor(time / 1000), source: 'Log', op: line.slice(line.indexOf(' ') + 1, 500) })
  }
  return rows
}
