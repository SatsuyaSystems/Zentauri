import { useLayoutEffect, useRef, useState } from 'react'
import { Modal } from './ui'

type Leave = () => void
let intercept: ((leave: Leave) => void) | undefined
let routeGuard: (() => void) | undefined
export function guardStackRoute() {
  if (!routeGuard) return false
  routeGuard()
  return true
}

/** Called by the environment switcher before changing the scope of an open editor. */
export function deferStackNavigation(leave: Leave): boolean {
  if (!intercept) return false
  intercept(leave)
  return true
}

function position() {
  const nav = (window as Window & { navigation?: { currentEntry?: { index: number } } }).navigation
  return nav?.currentEntry?.index
}

/** Preserve the mounted editor, including .env, without writing draft data to browser storage. */
export function useStackNavigation(dirty: boolean, busy: boolean, options:{title?:string;message?:string;action?:string}={}) {
  const [leaving, ask] = useState(false)
  const next = useRef<Leave | undefined>(undefined)
  const release = useRef<Leave>(() => {})
  useLayoutEffect(() => {
    if (!dirty) return
    const here = location.href
    const index = position()
    const pause = (leave: Leave) => {
      next.current = leave
      ask(true)
    }
    function follow(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      )
        return
      const link =
        event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null
      if (!link || link.href === location.href || link.target) return
      const destination = link.hash
      event.preventDefault()
      event.stopImmediatePropagation()
      pause(() => {
        location.hash = destination
      })
    }
    function changed() {
      if (location.href === here) {
        return
      }
      const target = location.hash
      const now = position()
      if (index !== undefined && now !== undefined && now !== index) {
        // Undo the traversal without consuming Back or Forward. Re-apply only on confirmation.
        next.current = () => history.go(now - index)
        ask(true)
        history.go(index - now)
      } else {
        history.replaceState(history.state, '', here)
        pause(() => {
          location.hash = target
        })
      }
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    function stop() {
      if (intercept === pause) intercept = undefined
      document.removeEventListener('click', follow, true)
      if (routeGuard === changed) routeGuard = undefined
      window.removeEventListener('beforeunload', warn)
    }
    release.current = stop
    intercept = pause
    document.addEventListener('click', follow, true)
    routeGuard = changed
    window.addEventListener('beforeunload', warn)
    return stop
  }, [dirty])
  function stay() {
    ask(false)
    next.current = undefined
  }
  function leave(action?: Leave) {
    release.current()
    stay()
    action?.()
  }
  return {
    leave,
    confirmation: leaving && (
      <Modal title={options.title || 'Discard unsaved changes?'} onClose={stay}>
        <div className="col">
          <p>{options.message || 'Leaving this page discards the stack draft. It is only held in this tab.'}</p>
          <div className="modal-actions">
            <button autoFocus onClick={stay}>
              Stay
            </button>
            <button disabled={busy} className="danger" onClick={() => leave(next.current)}>
              {options.action || 'Discard changes'}
            </button>
          </div>
        </div>
      </Modal>
    ),
  }
}
