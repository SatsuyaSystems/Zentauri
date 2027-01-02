/// <reference types="vite/client" />
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Boxes,
  ChevronRight,
  CircleAlert,
  Clipboard,
  ClipboardCheck,
  Container,
  FolderGit2,
  KeyRound,
  Layers3,
  Link2,
  List,
  Search,
  Server,
  ShieldCheck,
  TerminalSquare,
  Wrench,
  X,
} from 'lucide-react'
import { address, findTopics, linkTarget, parts, type Block, type Topic } from './docs-model'
import { compileGuides, groups, sources } from './docs-content'
import guides from './docs-guides.md?raw'
import readme from '../README.md?raw'
import { version } from '../package.json'
import './docs.css'

const manual = import.meta.glob<string>(
  '../docs/{workspace-6,cleaner,visual-compose,runtime6,data6,infra6,assistant,home-5,applications,resilience,players,network-center,automation-studio,security-5,host-manager,marketplace,state-lab,workspace-4,game-center,store-pro,security-center,files,update-lab,desktop,workbench,app-catalog,archive-center,game-hub,insights,game-servers-2,app-store-2,sites,pwa,local-v1,docker-v1,stack-v1,access-v1,backup-v1,registry-permissions,workloads,external,stacks,git,changes,images,updates,storage,local-tools,monitoring,groups,governance,policy,audit,directory,sso,https,providers,gateway-tests,backup,config-backup,swarm,kubernetes,omni,podman,operations}.md',
  { eager: true, query: '?raw', import: 'default' },
)
const topics = compileGuides(
  guides,
  readme,
  Object.fromEntries(sources.map((name) => [name, manual['../docs/' + name + '.md']])),
)
const byId = new Map(topics.map((t) => [t.id, t]))
const icons = [BookOpen, Container, Layers3, Boxes, KeyRound, ShieldCheck, Server, TerminalSquare]
const aliases: Record<string, string> = {
  home: '',
  index: '',
  start: 'quickstart',
  setup: 'installation',
  docker: 'containers',
  terminal: 'console',
  'update-center': 'updates',
  registries: 'registry',
  volumes: 'storage',
  roles: 'accounts',
  'first-steps': 'quickstart',
  restore: 'recovery',
  webhooks: 'git',
}

function Inline({ text, id }: { text: string; id: string }) {
  return (
    <>
      {parts(text).map((part, i) => {
        if (part.kind === 'text') return part.text
        if (part.kind === 'code') return <code key={i}>{part.text}</code>
        if (part.kind === 'bold')
          return (
            <strong key={i}>
              <Inline id={id} text={part.text} />
            </strong>
          )
        const href = linkTarget(part.href, id)
        if (!href)
          return (
            <span key={i}>
              {part.text} <code>{part.href.replace(/^\.\.\//, '')}</code>
            </span>
          )
        const external = href.startsWith('http')
        return (
          <a
            key={i}
            href={href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noopener noreferrer' : undefined}
          >
            {part.text}
            {external && <ArrowUpRight aria-hidden="true" />}
          </a>
        )
      })}
    </>
  )
}

function Copy({ text, url = false }: { text: string; url?: boolean }) {
  const [state, set] = useState('')
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      set('Copied')
    } catch {
      set(url ? 'Select the page address' : 'Select the code to copy')
    }
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => set(''), 2500)
  }
  return (
    <button className="zd-copy" onClick={() => void copy()} aria-live="polite">
      {state === 'Copied' ? <ClipboardCheck /> : url ? <Link2 /> : <Clipboard />}
      {state || (url ? 'Copy link' : 'Copy')}
    </button>
  )
}
function RenderBlock({ block: b, id }: { block: Block; id: string }) {
  const inline = (s: string) => <Inline text={s} id={id} />
  switch (b.kind) {
    case 'heading': {
      const Heading = b.level > 2 ? 'h3' : 'h2'
      return (
        <Heading id={'zd-' + b.anchor} tabIndex={-1}>
          <a href={address(id, b.anchor)}>
            {inline(b.text)} <Link2 aria-hidden="true" />
          </a>
        </Heading>
      )
    }
    case 'code':
      return (
        <div className="zd-code">
          <div>
            <span>{b.language || 'Example'}</span>
            <Copy text={b.text} />
          </div>
          <pre tabIndex={0}>
            <code>{b.text}</code>
          </pre>
        </div>
      )
    case 'note':
      return (
        <div className="zd-note">
          <CircleAlert />
          <span>{inline(b.text)}</span>
        </div>
      )
    case 'paragraph':
      return <p>{inline(b.text)}</p>
    case 'list': {
      const Tag = b.numbered ? 'ol' : 'ul'
      return (
        <Tag>
          {b.items.map((s, i) => (
            <li key={i}>{inline(s)}</li>
          ))}
        </Tag>
      )
    }
    case 'table':
      return (
        <div className="zd-table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {b.rows[0].map((cell, j) => (
                  <th key={j} scope="col">
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.slice(1).map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{inline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
  }
}

function Index() {
  return (
    <div className="zd-index">
      <div className="zd-intro">
        <span>
          <Container /> Local Docker
        </span>
        <h1>Start with your Docker host</h1>
        <p>Connect an engine, explore what’s running and decide which workloads to manage.</p>
        <a href={address('quickstart')}>
          Read the first steps <ArrowRight />
        </a>
        <div aria-hidden="true" className="zd-illustration">
          <Layers3 />
        </div>
      </div>
      <div className="zd-picks">
        {(
          [
            ['external', FolderGit2],
            ['compose', Layers3],
            ['troubleshooting', Wrench],
          ] as const
        ).map(([id, Icon]) => {
          const topic = byId.get(id)!
          return (
            <a key={id} href={address(id)}>
              <Icon />
              <strong>{topic.title}</strong>
              <span>{topic.description}</span>
            </a>
          )
        })}
      </div>
      <div className="zd-section-title">
        <h2>Browse by topic</h2>
        <span>{topics.length} guides</span>
      </div>
      <div className="zd-directory">
        {groups.map((group, i) => {
          const Icon = icons[i]
          return (
            <section key={group}>
              <h3>
                <Icon />
                {group}
              </h3>
              {topics
                .filter((t) => t.group === group)
                .map((t) => (
                  <a href={address(t.id)} key={t.id}>
                    {t.title}
                    <ChevronRight />
                  </a>
                ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function Reader({ topic, anchor }: { topic: Topic; anchor: string }) {
  const [active, setActive] = useState(anchor)
  const index = topics.indexOf(topic)
  const headings = topic.index.slice(1)
  useEffect(() => {
    const sections = topic.index.slice(1).map((s) => document.getElementById('zd-' + s.anchor))
    function update() {
      let current = ''
      for (const node of sections) {
        if (!node || node.getBoundingClientRect().top > 115) break
        current = node.id.slice(3)
      }
      setActive(current)
    }
    window.addEventListener('scroll', update, { passive: true })
    const frame = requestAnimationFrame(() => {
      const target = anchor && document.getElementById('zd-' + anchor)
      if (target) {
        target.scrollIntoView({ block: 'start' })
        target.focus({ preventScroll: true })
      }
      update()
    })
    return () => {
      window.removeEventListener('scroll', update)
      cancelAnimationFrame(frame)
    }
  }, [topic, anchor])
  const toc = (
    <nav aria-label="On this page">
      {headings.map((h) => (
        <a
          key={h.anchor}
          aria-current={active === h.anchor ? 'location' : undefined}
          href={address(topic.id, h.anchor)}
        >
          {h.title}
        </a>
      ))}
    </nav>
  )
  return (
    <div className="zd-reader">
      <article>
        <div className="zd-crumb">
          <a href={address('')}>Docs</a>
          <ChevronRight />
          {topic.group}
          <Copy text={location.href} url />
        </div>
        <h1>{topic.title}</h1>
        <p className="zd-lead">{topic.description}</p>
        {headings.length > 0 && (
          <details className="zd-inline-toc">
            <summary>On this page</summary>
            {toc}
          </details>
        )}
        <div className="zd-body">
          {topic.blocks.map((block, i) => (
            <RenderBlock id={topic.id} key={i} block={block} />
          ))}
        </div>
        <footer>
          {[index - 1, index + 1].map((n, i) =>
            topics[n] ? (
              <a key={n} href={address(topics[n].id)}>
                <span>
                  {i === 0 ? (
                    <>
                      <ArrowLeft /> Previous
                    </>
                  ) : (
                    <>
                      Next <ArrowRight />
                    </>
                  )}
                </span>
                {topics[n].title}
              </a>
            ) : (
              <span key={n} />
            ),
          )}
        </footer>
      </article>
      {headings.length > 0 && (
        <aside className="zd-toc">
          <strong>On this page</strong>
          {toc}
          <a className="zd-top" href={address(topic.id)} onClick={() => window.scrollTo(0, 0)}>
            Back to top ↑
          </a>
        </aside>
      )}
    </div>
  )
}

function highlighted(s: string, query: string): ReactNode {
  const words = query.slice(0, 128).trim().toLowerCase().split(/\s+/)
  const lower = s.toLowerCase()
  let at = 0
  const pieces: ReactNode[] = []
  while (at < s.length) {
    const match = words
      .map((w) => ({ w, pos: lower.indexOf(w, at) }))
      .filter((item) => item.w && item.pos >= 0)
      .sort((a, b) => a.pos - b.pos)[0]
    if (!match) break
    pieces.push(
      s.slice(at, match.pos),
      <mark key={match.pos}>{s.slice(match.pos, match.pos + match.w.length)}</mark>,
    )
    at = match.pos + match.w.length
  }
  return (
    <>
      {pieces}
      {s.slice(at)}
    </>
  )
}

export function Docs({ hash }: { hash: string }) {
  const [, , raw = '', anchor = ''] = hash.split('?')[0].split('/')
  const id = Object.hasOwn(aliases, raw) ? aliases[raw] : raw
  const topic = byId.get(id)
  const [query, search] = useState('')
  const [expanded, toggle] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLElement>(null)
  const searching = !!query.trim()
  const matches = searching ? findTopics(topics, query) : []
  const clear = () => {
    search('')
    toggle(false)
  }
  useEffect(() => {
    clear()
    document.title = (topic ? topic.title + ' · ' : '') + 'Docs · Zentauri'
    const frame = requestAnimationFrame(() => {
      const active = menu.current?.querySelector<HTMLElement>('[aria-current="page"]')
      if (active && menu.current) {
        const root = menu.current
        if (!id) root.scrollTop = 0
        else if (
          active.offsetTop < root.scrollTop ||
          active.offsetTop > root.scrollTop + root.clientHeight - 45
        )
          root.scrollTop = active.offsetTop - 78
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [hash, topic, id])
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        e.key !== '/' ||
        e.ctrlKey ||
        e.altKey ||
        e.metaKey ||
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest?.('input,textarea,select,[contenteditable=true]')
      )
        return
      e.preventDefault()
      input.current?.focus()
      input.current?.select()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <div
      className="zd"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        if (a?.hash === hash && !e.ctrlKey && !e.metaKey) {
          clear()
          requestAnimationFrame(() => {
            const section = anchor && document.getElementById('zd-' + anchor)
            if (section) section.scrollIntoView()
            else window.scrollTo(0, 0)
          })
        }
      }}
    >
      <header className="zd-header">
        <a href={address('')} className="zd-brand">
          <span>
            <BookOpen />
          </span>
          Documentation
        </a>
        <a href={address('release')} className="zd-version">
          v{version}
        </a>
        <div className="zd-search">
          <Search />
          <input
            type="search"
            maxLength={128}
            ref={input}
            aria-label="Search documentation"
            placeholder="Search guides, settings and commands"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              toggle(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                clear()
                input.current?.blur()
              }
              if (e.key === 'Enter' && matches.length) {
                const match = matches[0]
                clear()
                location.hash = address(match.topic.id, match.anchor)
              }
            }}
          />
          {query ? (
            <button
              aria-label="Clear documentation search"
              onClick={() => {
                clear()
                input.current?.focus()
              }}
            >
              <X />
            </button>
          ) : (
            <kbd>/</kbd>
          )}
        </div>
      </header>
      <button
        className="zd-menu"
        aria-expanded={expanded}
        aria-controls="zd-topics"
        onClick={() => toggle(!expanded)}
      >
        <List />
        {expanded ? 'Hide topics' : 'Browse topics'}
        <ChevronRight />
      </button>
      <div className="zd-layout">
        <nav
          id="zd-topics"
          ref={menu}
          className={'zd-nav' + (expanded ? ' zd-expanded' : '')}
          aria-label="Documentation topics"
        >
          <a href={address('')} aria-current={!id && !searching ? 'page' : undefined}>
            <BookOpen /> All guides
          </a>
          {groups.map((group, i) => {
            const Icon = icons[i]
            return (
              <section key={group}>
                <strong>
                  <Icon />
                  {group}
                </strong>
                {topics
                  .filter((t) => t.group === group)
                  .map((t) => (
                    <a
                      href={address(t.id)}
                      key={t.id}
                      aria-current={!searching && t.id === id ? 'page' : undefined}
                    >
                      {t.title}
                    </a>
                  ))}
              </section>
            )
          })}
        </nav>
        {searching ? (
          <div className="zd-results">
            <div className="zd-section-title">
              <h2 role="status">
                {matches.length} {matches.length === 1 ? 'result' : 'results'}
              </h2>
              <button onClick={clear}>Close search</button>
            </div>
            {!matches.length && (
              <p>
                No matching guide. Try <button onClick={() => search('logs')}>logs</button>,{' '}
                <button onClick={() => search('GPU')}>GPU</button> or{' '}
                <button onClick={() => search('backup')}>backup</button>.
              </p>
            )}
            {matches.map(({ topic: t, anchor: a, section, excerpt }) => (
              <a key={t.id} href={address(t.id, a)}>
                <small>
                  {t.group}
                  {a && ' / ' + section}
                </small>
                <strong>
                  {highlighted(t.title, query)} <ArrowRight />
                </strong>
                <span>{highlighted(excerpt, query)}</span>
              </a>
            ))}
          </div>
        ) : topic ? (
          <Reader key={topic.id} topic={topic} anchor={anchor} />
        ) : id ? (
          <div className="zd-missing">
            <h2>Guide unavailable</h2>
            <p>
              Search the current documentation or <a href={address('')}>browse all guides</a>.
            </p>
          </div>
        ) : (
          <Index />
        )}
      </div>
    </div>
  )
}
