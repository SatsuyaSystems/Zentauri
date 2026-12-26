export type Link = {
  id: string
  name: string
  host: string
  port: number
  state: 'pending' | 'linked'
  client: string
  server?: string
  image: string
  peer?: string
}

export function startAgent(link: Link) {
  // The host command only contains public certificate material. Never interpolate shell syntax.
  if (
    !link.peer ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(link.peer) ||
    !/^(?:ghcr\.io\/satsuyasystems\/)?zentauri-agent:\d+\.\d+\.\d+$/.test(link.image) ||
    !/^\d{1,3}(\.\d{1,3}){3}$/.test(link.host) ||
    !Number.isInteger(link.port) ||
    link.port < 1024 ||
    link.port > 65535
  )
    return ''
  return [
    'docker run -d --name zentauri-agent --restart unless-stopped',
    (link.image.startsWith('ghcr.io/') ? '--pull=missing' : '--pull=never') +
      ' --read-only --cap-drop=ALL --security-opt=no-new-privileges:true',
    '--pids-limit=64 --memory=192m --cpus=1',
    '-p ' + link.host + ':' + link.port + ':9001',
    '--mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
    '-v /srv/zentauri/agent:/state',
    '-e ZENTAURI_HOST=' + link.host,
    '-e ZENTAURI_PEER=' + link.peer,
    link.image + ' &&',
    'docker exec zentauri-agent zentauri-agent code',
  ].join(' \\\n  ')
}
