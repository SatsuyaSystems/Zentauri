import { useState, type ChangeEvent } from 'react'
import { ChevronDown, Eye, EyeOff, Globe2, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { CopyText, IconButton } from './ui'
import { newGamePassword, summary, type Draft } from './gameServers'
import {
  games,
  javaServers,
  runtimes,
  modes,
  difficulties,
  valheimPresets,
  terrariaModes,
  worldSizes,
  languages,
  rates,
  rateKeys,
  multipliers,
  deathPenalties,
} from './gamePresets'
import './game-fields.css'

type Props = { draft: Draft; change: (patch: Partial<Draft>) => void }
type Option = { [K in keyof Draft]: Draft[K] extends boolean ? K : never }[keyof Draft]
type Field = Exclude<keyof Draft, Option>

function GamePassword({ draft, change, admin = false }: Props & { admin?: boolean }) {
  const [visible, show] = useState(false)
  const field = admin ? 'adminPassword' : 'password'
  const required = admin || draft.game === 'valheim'
  return (
    <div className="game-secret">
      <div>
        <label>
          {admin ? 'Admin password' : 'Join password'}
          {!required && ' (optional)'}
          <input
            type={visible ? 'text' : 'password'}
            autoComplete="new-password"
            maxLength={32}
            spellCheck={false}
            value={draft[field]}
            placeholder={required ? 'Required' : 'No password'}
            onChange={(event) => change({ [field]: event.target.value })}
          />
        </label>
        <IconButton label={visible ? 'Hide password' : 'Show password'} onClick={() => show(!visible)}>
          {visible ? <EyeOff /> : <Eye />}
        </IconButton>
        <IconButton
          label="Generate password"
          onClick={() => {
            change({ [field]: newGamePassword() })
            show(false)
          }}
        >
          <RefreshCw />
        </IconButton>
        {draft[field] && <CopyText text={draft[field]} />}
      </div>
      <small>
        {admin
          ? 'Palworld uses this password to save before shutdown. The admin port stays private.'
          : (required ? 'Copy the password before joining. ' : '') +
            'Use a unique password. Anyone with access to the Compose file or container environment can read it.'}
      </small>
    </div>
  )
}

export function GameFields({ draft: d, change }: Props) {
  const { game } = d
  const g = games[game]
  const java = game === 'java',
    bedrock = game === 'bedrock'
  const valheim = game === 'valheim',
    satisfactory = game === 'satisfactory'
  const { udp } = summary(d)
  const fields = (key: Field) => ({
    value: String(d[key]),
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      change({ [key]: event.target.value }),
  })
  const number = (key: Field, label: string, min: number, max: number) => (
    <label>
      {label}
      <input type="number" min={min} max={max} {...fields(key)} />
    </label>
  )
  const choice = (key: Field, label: string, values: string[]) => (
    <label>
      {label}
      <select {...fields(key)}>
        {values.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  )
  const toggle = (key: Option, label: string) => (
    <label className="check">
      <input type="checkbox" checked={d[key]} onChange={(event) => change({ [key]: event.target.checked })} />
      {label}
    </label>
  )
  const world = (
    <label>
      {java || bedrock ? 'World folder' : 'World name'}
      <input {...fields('world')} maxLength={48} />
    </label>
  )
  const seed = (
    <label>
      Seed
      <input {...fields('seed')} placeholder="Random" maxLength={64} />
    </label>
  )
  const message = (title: string, placeholder: string) => (
    <label>
      {title}
      <input {...fields('message')} placeholder={placeholder} maxLength={100} />
    </label>
  )
  return (
    <>
      <div className="game-fields">
        {number(
          'port',
          'Host port (' + (satisfactory ? 'TCP + UDP' : g.protocol.toUpperCase()) + ')',
          valheim || satisfactory || game === 'palworld' ? 1024 : 1,
          valheim ? 65534 : 65535,
        )}
        {valheim ? world : number('players', 'Max players', 1, g.maxPlayers)}
        {java && (
          <>
            {choice('server', 'Server type', javaServers)}
            <label>
              Minecraft version
              <input {...fields('version')} placeholder="Latest release" maxLength={15} />
            </label>
          </>
        )}
        {bedrock && (
          <>
            {number('udp', 'First gameplay port (UDP)', 1, 65520)}
            {d.external && (
              <label>
                IPv4 address for players
                <input placeholder="192.168.1.10" {...fields('ip')} />
              </label>
            )}
          </>
        )}
        {game === 'palworld' && (
          <>
            {number('auxiliary', 'Steam query port (UDP)', 1024, 65535)}
            {message('Server description', 'Optional')}
          </>
        )}
        {satisfactory && (
          <>
            {number('auxiliary', 'Messaging port (TCP)', 1024, 65535)}
            <label>
              Game branch
              <select
                value={d.experimental ? 'beta' : 'stable'}
                onChange={(event) => change({ experimental: event.target.value === 'beta' })}
              >
                <option value="stable">Stable</option>
                <option value="beta">Experimental</option>
              </select>
            </label>
          </>
        )}
      </div>
      {java && (
        <small>
          Leave the version blank for the latest release or enter a version such as 1.21.4. Match the Java
          runtime to your release.
        </small>
      )}
      {bedrock && (
        <small>
          Latest Bedrock release with NetherNet. Gameplay uses UDP ports {udp} for up to 16 players.
        </small>
      )}
      {valheim && (
        <small>
          Up to 10 Steam players. The server stays unlisted and uses UDP ports {d.port} and{' '}
          {Number(d.port) + 1}.
        </small>
      )}
      {satisfactory && (
        <small className={d.external ? 'notice' : undefined}>
          Claim a new server locally in the in-game Server Manager before opening network access. Set the
          admin and player passwords there.
        </small>
      )}
      {(game === 'palworld' || satisfactory) && (
        <small>
          Allow time for a large download on first start. The game files are stored alongside your saves.
          Start with {g.memory} GiB of RAM if available.
        </small>
      )}
      {(valheim || game === 'palworld' || game === 'terraria' || game === 'factorio') && (
        <GamePassword draft={d} change={change} />
      )}
      {(java || bedrock) && (
        <>
          <h3 className="game-section">
            <Globe2 />
            World settings
          </h3>
          <div className="game-fields">
            {world}
            {seed}
            {choice('mode', 'Game mode', modes)}
            {choice('difficulty', 'Difficulty', difficulties)}
            {message(java ? 'Message of the day' : 'Display name', d.name)}
            <label>
              {java ? 'Whitelist' : 'Allowlist'}
              <input
                {...fields('whitelist')}
                placeholder={java ? 'Alex, Steve' : 'Alex:1234567890'}
                maxLength={2048}
              />
            </label>
          </div>
          <small>
            {java
              ? 'Separate usernames with commas.'
              : 'Enter each player as Gamertag:XUID, separated by commas.'}{' '}
            Leave the list empty to allow all signed-in players. Seeds apply to new worlds only.
          </small>
          <div className="game-fields">
            {toggle('forceMode', 'Force game mode on join')}
            {java ? toggle('pvp', 'Allow PvP') : toggle('allowCheats', 'Allow cheats')}
          </div>
          <details>
            <summary>
              <SlidersHorizontal />
              Advanced settings
              <ChevronDown />
            </summary>
            <div className="game-fields">
              {number('viewDistance', 'View distance (chunks)', bedrock ? 5 : 3, 32)}
              {number(
                'simulationDistance',
                bedrock ? 'Tick distance (chunks)' : 'Simulation distance (chunks)',
                bedrock ? 4 : 3,
                bedrock ? 12 : 32,
              )}
              {number('idleTimeout', 'Idle timeout (minutes)', 0, 1440)}
              {java && (
                <>
                  {number('spawnProtection', 'Spawn protection (blocks)', 0, 1024)}
                  <label>
                    Java runtime
                    <select {...fields('runtime')}>
                      <option value="stable">Image default</option>
                      {runtimes.slice(1).map((rt) => (
                        <option key={rt} value={rt}>
                          Java {rt.slice(4)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {toggle('allowFlight', 'Allow flight')}
                </>
              )}
              <small className="game-wide">
                Set the idle timeout to 0 to keep inactive players connected.
              </small>
            </div>
          </details>
        </>
      )}
      {game === 'terraria' && (
        <>
          <h3 className="game-section">
            <Globe2 />
            World settings
          </h3>
          <div className="game-fields">
            {world}
            {seed}
            {choice('worldSize', 'World size', worldSizes)}
            {choice('difficulty', 'Difficulty', terrariaModes)}
            {choice('language', 'Server language', languages)}
            {message('Message of the day', 'Optional')}
          </div>
          <small>
            Seed, difficulty and size apply to new worlds. Keep the original size when loading an existing
            world to avoid rendering errors.
          </small>
        </>
      )}
      {game === 'factorio' && (
        <>
          <h3 className="game-section">
            <SlidersHorizontal />
            Simulation &amp; saves
          </h3>
          <div className="game-fields">
            {number('autosaveInterval', 'Autosave interval (minutes)', 1, 120)}
            {number('autosaveSlots', 'Autosaves to keep', 1, 100)}
            {toggle('autoPause', 'Pause when empty')}
            {toggle('pauseOnJoin', 'Pause while players connect')}
          </div>
          {toggle('spaceAge', 'Enable the Space Age expansion')}
          <small>
            Players connect directly. These settings are applied at startup and the newest save loads
            automatically.
          </small>
        </>
      )}
      {valheim && (
        <>
          <h3 className="game-section">
            <SlidersHorizontal />
            World settings &amp; maintenance
          </h3>
          <div className="game-fields">
            {choice('difficulty', 'World preset', valheimPresets)}
            {number('autosaveInterval', 'Autosave interval (minutes)', 1, 120)}
          </div>
          {d.difficulty !== 'Keep current' && (
            <small>The preset replaces existing world modifiers each time the server starts.</small>
          )}
          <div className="game-fields">
            {toggle('backups', 'Hourly world backups')}
            {d.backups && number('backupDays', 'Days to keep', 1, 30)}
          </div>
          {toggle('autoUpdate', 'Check for updates every 15 minutes while empty')}
          <small>
            Valheim keeps its own copies in the game data folder. Manage separate archives in the Backups tab.
          </small>
        </>
      )}
      {satisfactory && (
        <>
          <h3 className="game-section">
            <SlidersHorizontal />
            Simulation &amp; saves
          </h3>
          <div className="game-fields">
            {number('tickRate', 'Max ticks per second', 10, 120)}
            {number('autosaveSlots', 'Autosaves to keep', 1, 100)}
          </div>
          {toggle('seasonalEvents', 'Enable seasonal events')}
        </>
      )}
      {game === 'palworld' && (
        <>
          <h3 className="game-section">
            <Globe2 />
            World settings
          </h3>
          <div className="game-fields">
            <label>
              On death
              <select {...fields('deathPenalty')}>
                {Object.entries(deathPenalties).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {toggle('pvp', 'Allow PvP')}
            {rateKeys.map((k) => (
              <label key={k}>
                {rates[k].label}
                <select {...fields(k)}>
                  {multipliers.map((v) => (
                    <option key={v} value={v}>
                      {v}×
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <small>
            1× uses standard progression. Higher day and night speeds shorten those parts of the cycle.
          </small>
          <details>
            <summary>
              <SlidersHorizontal />
              Server administration
              <ChevronDown />
            </summary>
            <GamePassword draft={d} change={change} admin />
          </details>
        </>
      )}
    </>
  )
}
