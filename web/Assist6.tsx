import { useEffect, useState } from 'react'
import { Bot, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import type { Snapshot } from './model'
import type { Call } from './Resources'
import type { EditorDraft } from './quickInstall'
import type { Recipe } from './marketplace'
import { runImport } from './runImport'
import type { Plan } from './automationStudio'
import { kinds, recipeDraft, readCard, workflowDraft, type Card } from './assistCards'
import './workspace6.css'
type Props = { data: Snapshot; call: Call; editStack: (v: EditorDraft) => void }
type Setup = { configured: boolean; cards: Card[]; version: number }
type Answer = { reply: string; recipe?: Recipe; automation?: unknown; context?: unknown }
function Review({ draft, editStack }: { draft: EditorDraft; editStack: Props['editStack'] }) {
  return (
    <section className="panel pad six-page">
      <h2>Review draft</h2>
      <pre>{draft.yaml}</pre>
      <small>
        Verify the image publisher, ports, storage paths, permissions and required variables before deploying.
      </small>
      <button onClick={() => editStack(draft)}>Open stack editor</button>
    </section>
  )
}
const choices = [
  'Troubleshoot a container',
  'Explain a setting',
  'Suggest resource changes',
  'Draft a Compose service',
  'Plan an automation',
]
const starters = [
  'What could explain this exit status? Give me safe checks.',
  'What does the restart policy unless-stopped do?',
  'Explain how to choose appropriate CPU and memory limits.',
  'Suggest a recipe for a local static web server.',
  'Suggest a safe workflow for an unhealthy service.',
]
export function Assistant6({ call, data, editStack }: Props) {
  const [ready, set] = useState<boolean>(),
    [models, list] = useState<string[]>([]),
    [model, pick] = useState(''),
    [id, select] = useState(''),
    [question, ask] = useState(starters[0]),
    [mode, choose] = useState(0),
    [answer, show] = useState<Answer>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [draft, review] = useState<EditorDraft>(),
    [command, change] = useState(''),
    [notes, warn] = useState<string[]>([]),
    [plan, propose] = useState<Plan>()
  useEffect(() => {
    call<Setup>('assist6.status')
      .then((r) => set(r.configured))
      .catch((e) => fail(String(e)))
  }, [call])
  async function send() {
    wait(true)
    fail('')
    show(undefined)
    review(undefined)
    propose(undefined)
    warn([])
    try {
      if (!models.length) {
        const names = await call<string[]>('assist6.models')
        if (!names.length) throw Error('Install a local model in Ollama, then reload the list.')
        list(names)
        pick(names[0])
        return
      }
      const a = await call<Answer>('assist6.ask', {
        model,
        question: choices[mode] + '. ' + question,
        container: id,
        confirm: 'LOCAL',
      })
      show(a)
      if (a.recipe && mode === 3) review(recipeDraft(a.recipe))
      if (mode === 4 && a.automation) propose(workflowDraft(a.automation))
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="six-page">
      <section className="panel pad six-page">
        <h2>
          <Bot />
          Local assistant
        </h2>
        {ready === false && (
          <div className="notice">
            Ollama is off. To opt in, see <a href="#/docs/assistant">local model setup</a>. Command conversion
            below works offline.
          </div>
        )}
        {ready && (
          <>
            <div className="six-fields">
              <label>
                Task
                <select
                  value={mode}
                  onChange={(e) => {
                    const i = +e.target.value
                    choose(i)
                    ask(starters[i])
                    show(undefined)
                    review(undefined)
                    propose(undefined)
                  }}
                >
                  {choices.map((name, i) => (
                    <option value={i} key={i}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Optional container
                <select value={id} onChange={(e) => select(e.target.value)}>
                  <option value="">No context</option>
                  {data.containers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              {!!models.length && (
                <label>
                  Local model
                  <select value={model} onChange={(e) => pick(e.target.value)}>
                    {models.map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <label>
              Question
              <textarea value={question} rows={4} maxLength={3800} onChange={(e) => ask(e.target.value)} />
            </label>
            <small>
              Do not paste secrets. Only the task and question go to your configured Ollama server. Selecting
              a container adds its state, exit code, OOM flag, restart count, limits and matching error
              categories from the last 100 log lines. Raw logs and environment variables stay out of automatic
              context.
            </small>
            <div className="six-bar">
              <button className="primary" disabled={busy} onClick={send}>
                {busy ? 'Waiting for Ollama…' : models.length ? 'Ask local model' : 'Load local models'}
              </button>
              {!!models.length && (
                <button disabled={busy} onClick={() => list([])}>
                  Change model list
                </button>
              )}
            </div>
          </>
        )}
        {answer && (
          <>
            <h3>Suggestion · verify before acting</h3>
            <pre>{answer.reply}</pre>
            {!!answer.context && (
              <details>
                <summary>Context sent</summary>
                <pre>{JSON.stringify(answer.context, null, 2)}</pre>
              </details>
            )}
          </>
        )}
        {plan && (
          <div className="six-page">
            <b>Proposed automation</b>
            <small>
              Unapplied template. Review the steps, choose a target and test in Automation Studio.
            </small>
            <pre>{JSON.stringify(plan, null, 2)}</pre>
            <div className="six-bar">
              <button
                onClick={() => {
                  const a = document.createElement('a')
                  a.href = URL.createObjectURL(new Blob([JSON.stringify(plan)], { type: 'application/json' }))
                  a.download = 'automation.json'
                  a.click()
                  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
                }}
              >
                Download template
              </button>
              <a href="#/automation-studio">Automation Studio</a>
            </div>
          </div>
        )}
      </section>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      <section className="panel pad six-page">
        <h2>Docker run to Compose</h2>
        <small>Converted in this browser. The command is never executed or sent to a model.</small>
        <label>
          Docker command
          <textarea
            rows={3}
            spellCheck={false}
            value={command}
            placeholder="docker run --name web -p 127.0.0.1:8080:80 nginx:stable-alpine"
            onChange={(e) => change(e.target.value)}
          />
        </label>
        <div>
          <button
            disabled={busy || !command}
            onClick={() => {
              review(undefined)
              fail('')
              warn([])
              try {
                const { warnings, ...r } = runImport(command)
                warn(warnings)
                review({ ...r, env: '' })
              } catch (e) {
                fail(String(e))
              }
            }}
          >
            Convert command
          </button>
        </div>
        {notes.map((n) => (
          <small key={n}>{n}</small>
        ))}
      </section>
      {draft && <Review {...{ draft, editStack }} />}
    </div>
  )
}
const example = {
  title: 'Local web server',
  kind: 'template',
  recipe: {
    name: 'web',
    image: 'nginx:stable-alpine',
    port: 8080,
    target: 80,
    storage: '',
    description: 'Local Nginx starter',
  },
}
export function Extensions6({ call, data, editStack }: Props) {
  const [state, set] = useState<Setup>(),
    [cards, edit] = useState<Card[]>([]),
    [error, fail] = useState(''),
    [input, change] = useState(JSON.stringify(example, null, 2)),
    [note, say] = useState(''),
    [busy, wait] = useState(false),
    [draft, review] = useState<EditorDraft>()
  function reset(s: Setup) {
    set(s)
    edit(s.cards)
  }
  useEffect(() => {
    call<Setup>('assist6.status')
      .then(reset)
      .catch((e) => fail(String(e)))
  }, [call])
  function add(raw: string) {
    try {
      fail('')
      say('')
      if (cards.length >= 16) throw Error('Remove a card before adding more.')
      edit([...cards, readCard(raw)])
    } catch (e) {
      fail(String(e))
    }
  }
  async function save() {
    try {
      wait(true)
      fail('')
      reset(await call<Setup>('assist6.save', { version: state?.version, cards, confirm: 'SAVE' }))
      say('Saved local extensions.')
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  const running = data.containers.filter((c) => c.state === 'running').length
  return (
    <div className="six-page">
      <section className="panel pad six-page">
        <h2>
          <ShieldCheck />
          Local extensions
        </h2>
        <small>
          Cards are shared with administrators of this controller. Review permissions before enabling. Cards
          cannot run scripts, contact external servers or carry Docker credentials.
        </small>
        <div className="six-bar">
          {Object.entries(kinds)
            .filter(([k]) => k !== 'template')
            .map(([kind, [title]]) => (
              <button
                key={kind}
                disabled={!state || busy}
                onClick={() => add(JSON.stringify({ title, kind }))}
              >
                <Plus />
                {title}
              </button>
            ))}
        </div>
        <details>
          <summary>Import a JSON card</summary>
          <div className="six-page">
            <textarea
              rows={9}
              aria-label="Card JSON"
              value={input}
              onChange={(e) => change(e.target.value)}
            />
            <input
              aria-label="Card file"
              type="file"
              accept=".json"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (!f) return
                if (f.size > 16384) return fail('Choose a card under 16 KiB.')
                try {
                  change(await f.text())
                } catch (e) {
                  fail(String(e))
                }
              }}
            />
            <button disabled={!state || busy} onClick={() => add(input)}>
              Review card
            </button>
          </div>
        </details>
        {cards.map((c, i) => (
          <div className="six-bar" key={i}>
            <b>{c.title}</b>
            <small>
              {kinds[c.kind][1]} {c.recipe?.image}
            </small>
            <label className="check">
              <input
                type="checkbox"
                disabled={busy}
                checked={c.enabled}
                onChange={() => {
                  say('')
                  edit(cards.map((v) => (v === c ? { ...v, enabled: !v.enabled } : v)))
                }}
              />
              Enable
            </label>
            <button
              aria-label={'Remove ' + c.title}
              disabled={busy}
              onClick={() => {
                say('')
                edit(cards.filter((v) => v !== c))
              }}
            >
              <Trash2 />
            </button>
          </div>
        ))}
        <div className="six-bar">
          <button className="primary" disabled={!state || state.cards === cards || busy} onClick={save}>
            Save extensions
          </button>
          <small>{note}</small>
        </div>
        {error && (
          <div className="notice" role="alert">
            {error}
          </div>
        )}
      </section>
      <div className="six-fields">
        {state?.cards
          .filter((c) => c.enabled)
          .map((c, i) => (
            <section className="panel pad six-page" key={i}>
              <h2>{c.title}</h2>
              {c.kind === 'health' && (
                <b>
                  {running} / {data.containers.length} running
                </b>
              )}
              {c.kind === 'usage' && (
                <small>
                  {data.images.length} images · {data.volumes.length} volumes · {data.networks.length}{' '}
                  networks
                </small>
              )}
              {c.recipe ? (
                <>
                  <small>{c.recipe.description}</small>
                  <button
                    onClick={() => {
                      try {
                        review(recipeDraft(c.recipe!))
                      } catch (e) {
                        fail(String(e))
                      }
                    }}
                  >
                    Preview starter
                  </button>
                </>
              ) : (
                <a href={'#/' + kinds[c.kind][2]}>{kinds[c.kind][0]} →</a>
              )}
            </section>
          ))}
      </div>
      {draft && <Review {...{ draft, editStack }} />}
    </div>
  )
}
