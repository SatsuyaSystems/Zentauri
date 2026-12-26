import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, X, Search, Check, ChevronDown, Copy, ArrowRight, LoaderCircle } from 'lucide-react'
import {
  siNginx,
  siPostgresql,
  siRedis,
  siNodedotjs,
  siGrafana,
  siPrometheus,
  siMongodb,
  siPython,
  siTraefikproxy,
  siRabbitmq,
  siMysql,
  siDocker,
  siUbuntu,
  siAlpinelinux,
  siMinio,
} from 'simple-icons'

export function Modal({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector<HTMLInputElement>('input:not([type=checkbox],[readonly],[disabled])')?.focus({
      preventScroll: true,
    })
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={dialog}
      className={wide ? 'large' : ''}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose()
      }}
    >
      <div>
        <header className="panel-head">
          <h2>{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X />
          </IconButton>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </dialog>
  )
}

export function IconButton({
  label,
  onClick,
  children,
  disabled = false,
  className = '',
}: {
  label: string
  onClick: () => void
  children: ReactNode
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      className={'icon-btn ' + className}
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}
export function SearchBox({
  value,
  change,
  placeholder = 'Search…',
}: {
  value: string
  change: (v: string) => void
  placeholder?: string
}) {
  return (
    <div className="search">
      <Search />
      <input
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      {!!value && (
        <IconButton label="Clear search" onClick={() => change('')}>
          <X />
        </IconButton>
      )}
    </div>
  )
}
export function Drop({
  trigger,
  children,
  label,
  className = '',
  right = true,
}: {
  trigger: ReactNode
  children: ReactNode
  label: string
  className?: string
  right?: boolean
}) {
  const [open, set] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    function outside(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) set(false)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') set(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <div className="drop" ref={ref}>
      <button className={className} aria-label={label} aria-expanded={open} onClick={() => set(!open)}>
        {trigger}
      </button>
      {open && (
        <div
          className={'dropdown ' + (right ? 'right' : 'left')}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) set(false)
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
export function Select({
  value,
  change,
  options,
  label,
}: {
  value: string
  change: (s: string) => void
  options: string[]
  label: string
}) {
  return (
    <div className="select">
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {options.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
      <ChevronDown />
    </div>
  )
}
export function ViewAll({ click }: { click: () => void }) {
  return (
    <button className="link" onClick={click}>
      View all <ArrowRight />
    </button>
  )
}
export function CopyText({ text }: { text: string }) {
  const [done, set] = useState(false)
  return (
    <IconButton
      label={done ? 'Copied' : 'Copy'}
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        set(true)
        setTimeout(() => set(false), 1500)
      }}
    >
      {done ? <Check /> : <Copy />}
    </IconButton>
  )
}
export const Loading = () => (
  <div className="empty row">
    <LoaderCircle className="spin" /> Loading…
  </div>
)
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}
const logos: Record<string, [typeof siNginx, string]> = {
  nginx: [siNginx, '#18bc62'],
  postgres: [siPostgresql, '#64a4e8'],
  redis: [siRedis, '#ff504b'],
  node: [siNodedotjs, '#8ac84b'],
  grafana: [siGrafana, '#ff963f'],
  prom: [siPrometheus, '#ff603e'],
  mongo: [siMongodb, '#49c952'],
  python: [siPython, '#78abe5'],
  traefik: [siTraefikproxy, '#57d2df'],
  rabbitmq: [siRabbitmq, '#ff6900'],
  mysql: [siMysql, '#73bcf9'],
  docker: [siDocker, '#429aff'],
  ubuntu: [siUbuntu, '#e5572e'],
  alpine: [siAlpinelinux, '#5d97c6'],
  minio: [siMinio, '#e95171'],
}
export function AppIcon({ image }: { image: string }) {
  const repo = image.split('@')[0].split('/')
  const logo = logos[repo.at(-1)!.split(':')[0]] || logos[repo[0]]
  return (
    <span className="app-icon">
      {logo ? (
        <svg viewBox="0 0 24 24" fill={logo[1]}>
          <path d={logo[0].path} />
        </svg>
      ) : (
        <Box />
      )}
    </span>
  )
}
export function Status({ state }: { state: string }) {
  return (
    <span
      className={
        'pill ' +
        (state === 'unhealthy'
          ? 'bad'
          : state === 'running' || state === 'healthy'
            ? 'good'
            : state === 'paused' || state === 'starting'
              ? 'warn'
              : state === 'restarting'
                ? 'info'
                : '')
      }
    >
      <i />
      {state === 'exited' ? 'Stopped' : state[0]?.toUpperCase() + state.slice(1)}
    </span>
  )
}
