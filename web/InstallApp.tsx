import { useState, useSyncExternalStore } from 'react'
import { Download, Smartphone } from 'lucide-react'

type InstallPrompt = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const browser = typeof window !== 'undefined'
const secure =
  browser &&
  window.isSecureContext &&
  (location.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
const standalone =
  browser &&
  (window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone)
const subscribers = new Set<() => void>()
let prompt: InstallPrompt | null = null
let installed = !!standalone
let registrationFailed = false

function notify() {
  subscribers.forEach((update) => update())
}

function subscribe(update: () => void) {
  subscribers.add(update)
  return () => subscribers.delete(update)
}

function state() {
  if (!secure) return 'insecure'
  if (installed) return 'installed'
  if (prompt) return 'ready'
  return registrationFailed ? 'failed' : 'manual'
}

// Register before the user opens Settings. Some browsers send the install
// event only once per document. Keep it in memory for the current page only.
if (secure && !standalone) {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    prompt = event as InstallPrompt
    notify()
  })
  window.addEventListener('appinstalled', () => {
    installed = true
    prompt = null
    notify()
  })
}
if (secure && import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {
    registrationFailed = true
    notify()
  })
}

export function InstallApp() {
  const status = useSyncExternalStore(subscribe, state)
  const [message, setMessage] = useState('')
  async function install() {
    const current = prompt
    if (!current) return
    prompt = null
    notify()
    try {
      await current.prompt()
      const choice = await current.userChoice
      setMessage(
        choice.outcome === 'accepted'
          ? 'Installation requested.'
          : 'Installation dismissed. You can try again from your browser menu.',
      )
    } catch {
      setMessage('Open the browser menu to install Zentauri.')
    }
  }

  return (
    <section className="panel" aria-label="Install Zentauri">
      <div className="panel-head">
        <h2>
          <Smartphone /> Install Zentauri
        </h2>
        {status === 'ready' && (
          <button className="primary" onClick={install}>
            <Download /> Install app
          </button>
        )}
        {status === 'installed' && <span className="pill good">Installed</span>}
      </div>
      <div className="pad col">
        <p className="muted" role="status">
          {status === 'insecure'
            ? 'Open Zentauri over trusted HTTPS or on localhost to install it.'
            : status === 'installed'
              ? 'Zentauri opens in its own app window. Keep this controller reachable.'
              : status === 'ready'
                ? 'Open your Docker dashboard from the desktop or home screen.'
                : message ||
                  (status === 'failed'
                    ? 'The browser could not register the app. Check HTTPS and site permissions.'
                    : 'Use Install app in your browser menu, or choose Share → Add to Home Screen on iPhone or iPad.')}
        </p>
        <small>
          Requires a live connection to this controller. <a href="#/docs/pwa">Installation guide</a>
        </small>
      </div>
    </section>
  )
}
