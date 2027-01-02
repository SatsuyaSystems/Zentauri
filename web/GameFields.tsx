import { useState, type ChangeEvent } from 'react'
import { ChevronDown, Eye, EyeOff, Globe2, RefreshCw, SlidersHorizontal } from 'lucide-react'
import { CopyText, IconButton } from './ui'
import { newGamePassword, summary, type Draft } from './gameServers.ts'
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

const motdColors = [
  '#000000',
  '#0000aa',
  '#00aa00',
  '#00aaaa',
  '#aa0000',
  '#aa00aa',
  '#ffaa00',
  '#aaaaaa',
  '#555555',
  '#5555ff',
  '#55ff55',
  '#55ffff',
  '#ff5555',
  '#ff55ff',
  '#ffff55',
  '#ffffff',
]
function MessagePreview({ value }: { value: string }) {
  let color = '#aaaaaa'
  return (
    <span
      aria-label="Message preview"
      style={{
        padding: 12,
        borderRadius: 8,
        background: '#19191d',
        fontFamily: 'monospace',
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
      }}
    >
      {value.split(/(§[a-f0-9r])/i).map((part, i) => {
        if (i % 2 === 1) {
          color = part.toLowerCase() === '§r' ? '#aaaaaa' : motdColors[Number.parseInt(part[1], 16)]
          return null
        }
        return (
          <span key={i} style={{ color }}>
            {part}
          </span>
        )
      })}
    </span>
  )
}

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
          ? 'Use a separate password for game administration. The admin port stays private.'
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
        {game === 'dst' || game === 'sevendays' ? (
          <label>
            Fixed game ports
            <input
              readOnly
              value={game === 'dst' ? '10999–11000, 12346–12347 UDP' : '26900 TCP · 26900–26902 UDP'}
            />
          </label>
        ) : (
          number(
            'port',
            'Host port (' + (satisfactory ? 'TCP + UDP' : g.protocol.toUpperCase()) + ')',
            [
              'valheim',
              'satisfactory',
              'palworld',
              'ark',
              'enshrouded',
              'rust',
              'zomboid',
              'vrising',
              'cs2',
            ].includes(game)
              ? 1024
              : 1,
            ['valheim', 'ark', 'rust', 'zomboid', 'vrising'].includes(game) ? 65534 : 65535,
          )
        )}
        {game === 'dst' ? (
          <label>
            Klei cluster token
            <input type="password" autoComplete="off" {...fields('adminPassword')} maxLength={258} />
          </label>
        ) : valheim ? (
          world
        ) : (
          number('players', 'Max players', 1, g.maxPlayers)
        )}
        {game === 'dst' && (
          <small className="game-wide">
            Create a token in your Klei account. It is stored in the Compose file. Edit Cluster_1/cluster.ini
            in Files for the server name, player cap and password. Steam services can advertise a cluster even
            with local host ports.
          </small>
        )}
        {game === 'rust' && (
          <>
            {number('seed', 'Map seed', 1, 2147483647)}
            {number('worldSize', 'Map size', 1000, 6000)}
            {number('autosaveInterval', 'Save every (minutes)', 1, 120)}
          </>
        )}
        {(game === 'vrising' || game === 'zomboid') && (
          <>
            {world}
            {toggle('autoUpdate', 'Update on startup')}
          </>
        )}
        {game === 'cs2' && (
          <>
            <label>
              Starting map
              <input {...fields('world')} maxLength={40} />
            </label>
            {choice('mode', 'Match mode', ['competitive', 'casual', 'deathmatch'])}
            <small className="game-wide">
              LAN mode only. Allow at least 60 GB for the installation. RCON and spectator ports stay
              unpublished.
            </small>
          </>
        )}
        {['rust', 'zomboid', 'vrising'].includes(game) && (
          <small className="game-wide">
            The adjacent UDP port {Number(d.port) + 1} is also required. Configure public visibility and
            player access in Files before opening host ports.
          </small>
        )}
        {game === 'zomboid' && (
          <small className="game-wide">
            Saved games and settings persist. Steam binaries are downloaded again when the container is
            replaced.
          </small>
        )}
        {['cs2', 'vrising', 'sevendays'].includes(game) && (
          <small className="game-wide">
            For a custom path, prepare a writable directory for UID and GID 1000 on the host. Existing files
            are not reassigned by the installer.
          </small>
        )}
        {['dst', 'sevendays'].includes(game) && (
          <small className="game-wide">
            Older community image. Verify game version support before reusing a save.
          </small>
        )}
        {game === 'sevendays' && (
          <small className="game-wide">
            Navezgane · Unlisted server. The game save directory persists. Keep a separate copy of any
            configuration changes outside that directory.
          </small>
        )}
        {game === 'ark' && (
          <>
            {number('auxiliary', 'Steam query port (UDP)', 1024, 65535)}
            {choice('world', 'Map', [
              'TheIsland',
              'TheCenter',
              'ScorchedEarth_P',
              'Ragnarok',
              'Aberration_P',
              'Extinction',
              'Valguero_P',
              'CrystalIsles',
              'LostIsland',
              'Fjordur',
            ])}
            <label className="game-wide">
              Workshop mod IDs
              <input {...fields('pack')} placeholder="Comma-separated numeric IDs" />
            </label>
            {toggle('autoUpdate', 'Update server and mods at startup')}
            {toggle('backups', 'Back up on stop and before updates')}
            <small className="game-wide">
              ARK also reserves UDP port {Number(d.port) + 1}. Server files and Steam downloads use the game
              storage. Allow room for these files and backups.
            </small>
          </>
        )}
        {game === 'enshrouded' && (
          <small className="game-wide">
            The dedicated server uses the UDP query port. Set a join password for the default player group and
            edit additional groups in Files.
          </small>
        )}
        {java && (
          <>
            <label>
              Server type
              <select
                value={d.server}
                onChange={(e) => change({ server: e.target.value, pack: '', packVersion: '' })}
              >
                {javaServers.map((server) => (
                  <option key={server}>{server}</option>
                ))}
              </select>
            </label>
            <label>
              Minecraft version
              <input {...fields('version')} placeholder="Latest release" maxLength={15} />
            </label>
            {(d.server === 'Modrinth' || d.server === 'CurseForge') && (
              <>
                <label>
                  {d.server} modpack slug
                  <input
                    {...fields('pack')}
                    placeholder={d.server === 'Modrinth' ? 'cobblemon-fabric' : 'all-the-mods-8'}
                    maxLength={96}
                    spellCheck={false}
                  />
                </label>
                <label>
                  {d.server === 'Modrinth' ? 'Modpack version or ID' : 'Modpack file ID'}
                  <input
                    {...fields('packVersion')}
                    placeholder="Latest compatible release"
                    maxLength={96}
                    spellCheck={false}
                  />
                </label>
                <small className="game-wide">
                  <a
                    target="_blank"
                    rel="noreferrer"
                    href={
                      d.server === 'Modrinth'
                        ? 'https://modrinth.com/modpacks'
                        : 'https://www.curseforge.com/minecraft/search?class=modpacks'
                    }
                  >
                    Browse {d.server}
                  </a>{' '}
                  and copy the slug from the project URL. The image installs the pack and its loader on
                  startup. Pin a version to prevent automatic pack changes. Only install trusted packs and
                  back up existing worlds first.
                </small>
              </>
            )}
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
      {(valheim ||
        game === 'cs2' ||
        game === 'sevendays' ||
        game === 'palworld' ||
        game === 'terraria' ||
        game === 'factorio' ||
        game === 'ark' ||
        game === 'enshrouded') && <GamePassword draft={d} change={change} />}
      {['ark', 'rust', 'zomboid', 'cs2', 'vrising'].includes(game) && (
        <GamePassword draft={d} change={change} admin />
      )}
      {game === 'satisfactory' && number('startupBackups', 'Startup backups to retain (optional)', 0, 100)}
      {game === 'terraria' && number('npcStream', 'NPC stream rate (optional)', 0, 60)}
      {game === 'palworld' && toggle('playerLogging', 'Log player activity in server logs')}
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
            {java && (
              <div className="col">
                <small>Server list preview</small>
                <MessagePreview value={d.message || d.name} />
                <div className="v5-row">
                  {['6', 'a', 'b', 'c', 'd', 'e', 'f', 'r'].map((code) => (
                    <button
                      type="button"
                      key={code}
                      disabled={d.message.length > 98}
                      title={'Append §' + code}
                      style={{
                        color: code === 'r' ? undefined : motdColors[Number.parseInt(code, 16)],
                        padding: '4px 8px',
                      }}
                      onClick={() => change({ message: d.message + '§' + code })}
                    >
                      {code === 'r' ? 'Reset' : '§' + code}
                    </button>
                  ))}
                </div>
              </div>
            )}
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
                  {number('sleep', 'Sleep when empty (minutes)', 0, 1440)}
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
                {java &&
                  ' Sleep pauses the Java process when nobody is online. Connecting wakes it. Use 0 to disable sleep.'}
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
