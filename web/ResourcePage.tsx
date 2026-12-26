import { ArrowLeft, ChevronRight } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import './resource-page.css'

export const ResourceParent = createContext('Resources')

export function ResourcePage({
  title,
  onClose,
  subtitle,
  actions,
  children,
  icon,
  status,
}: {
  title: string
  onClose: () => void
  wide?: boolean
  children: ReactNode
  actions?: ReactNode
  subtitle?: ReactNode
  icon?: ReactNode
  status?: ReactNode
}) {
  const parent = useContext(ResourceParent)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    document.title = title + ' · ' + parent + ' · Zentauri'
  }, [title, parent])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <section className="resource-page" aria-label={title}>
      <nav className="resource-crumb" aria-label="Breadcrumb">
        <button type="button" onClick={onClose}>
          <ArrowLeft /> {parent}
        </button>
        <ChevronRight />
        <span aria-current="page">{title}</span>
      </nav>
      <header className="resource-heading">
        <div className="resource-identity">
          {icon}
          <div>
            <div className="resource-title">
              <h1 tabIndex={-1} ref={heading}>
                {title}
              </h1>
              {status}
            </div>
            {subtitle && <div className="resource-subtitle">{subtitle}</div>}
          </div>
        </div>
        {actions && <div className="row resource-actions">{actions}</div>}
      </header>
      <div className="resource-body">{children}</div>
    </section>
  )
}
