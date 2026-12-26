import type { Container } from './model.ts'
export function portBindings(containers: Container[]) {
  return containers
    .flatMap((c) => {
      const active = c.state === 'running' || c.state === 'paused'
      return Object.entries({ ...c.bindings, ...(active ? c.published : {}) }).flatMap(([target, ips]) =>
        (ips || []).map(({ HostIp, HostPort }) => {
          const [port, protocol] = target.split('/')
          const addr = HostIp || 'All interfaces'
          return {
            c,
            port,
            protocol,
            addr,
            external: !/^127\.|^::1$/.test(addr),
            host: Number(HostPort) || 0,
            active: active && !!c.published?.[target]?.length,
          }
        }),
      )
    })
    .sort((a, b) => a.host - b.host)
}
export function diagnostics(containers: Container[]) {
  return containers
    .flatMap((c) => {
      const items: { c: Container; issue: string; note: string; tab: string; alert: boolean }[] = []
      function add(issue: string, note: string, tab = 'Logs', alert = true) {
        items.push({ c, issue, note, tab, alert })
      }
      if (/\(unhealthy\)/.test(c.status)) add('Unhealthy', 'Review failing health probes and service logs.')
      if (c.state === 'restarting' || c.state === 'dead') add('Service unavailable', c.status)
      else if (c.state === 'exited' && /Exited \([1-9]/.test(c.status)) add('Non-zero exit', c.status)
      if (c.restartCount)
        add(c.restartCount + ' restarts', 'Check the timeline for repeated failures.', 'Stats', false)
      if (c.state === 'running' && !/\(health|\(unhealthy/.test(c.status))
        add(
          'No health signal',
          'Only process state is available. Check the image or add a healthcheck.',
          'Inspect',
          false,
        )
      return items
    })
    .sort((a, b) => Number(b.alert) - Number(a.alert))
}
