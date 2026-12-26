export type Gpu = {
  name: string
  index: string
  uuid: string
  pci: string
  driver?: string
  total?: number
  used?: number
  utilization?: number
  temperature?: number
  power?: number
  limit?: number
  compute?: string
}
export type GpuResult = {
  gpus: Gpu[]
  source: string
  running: boolean
  seconds?: number
  status?: string
  sampled?: number
}
export const gpuCapabilities = ['compute', 'utility', 'video', 'graphics', 'display', 'compat32']
export function gpuOption(value: string, caps: string) {
  if (!value) return ''
  if (value === 'nvidia-direct') {
    const lib = '/usr/lib/x86_64-linux-gnu/'
    return ['nvidia0', 'nvidiactl', 'nvidia-uvm']
      .map((d) => '--device /dev/' + d)
      .concat(
        [
          '/usr/bin/nvidia-smi',
          ...['libcuda.so.1', 'libnvidia-ml.so.1', 'libnvidia-ptxjitcompiler.so.1'].map((n) => lib + n),
        ].map((path) => '--mount type=bind,src=' + path + ',dst=' + path + ',readonly'),
      )
      .join(' ')
  }
  if (
    !/^(?:all|[1-9][0-9]*|device=[A-Za-z0-9_.-]+(?:,[A-Za-z0-9_.-]+)*)$/.test(value) ||
    (caps && !caps.split(',').every((c) => gpuCapabilities.includes(c)))
  )
    return ''
  const quoted = (part: string) => (part.includes(',') ? '"' + part + '"' : part)
  return "--gpus '" + quoted(value) + (caps ? ',' + quoted('capabilities=' + caps) : '') + "'"
}
