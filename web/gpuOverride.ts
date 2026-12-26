// A separate Compose file leaves the user's base YAML, anchors and comments intact.
export function gpuOverride(service: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(service)) return ''
  const devices = ['/dev/nvidia0', '/dev/nvidiactl', '/dev/nvidia-uvm']
  const files = [
    '/usr/bin/nvidia-smi',
    ...['libcuda.so.1', 'libnvidia-ml.so.1', 'libnvidia-ptxjitcompiler.so.1'].map(
      (file) => '/usr/lib/x86_64-linux-gnu/' + file,
    ),
  ]
  return [
    'services:',
    '  ' + JSON.stringify(service) + ':',
    '    devices:',
    ...devices.map((d) => '      - ' + d + ':' + d + ':rwm'),
    '    volumes:',
    ...files.flatMap((file) => [
      '      - type: bind',
      '        source: ' + file,
      '        target: ' + file,
      '        read_only: true',
      '        bind:',
      '          create_host_path: false',
    ]),
    '',
  ].join('\n')
}
