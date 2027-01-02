import type { Game } from './gameServers'

// A little isometric landscape for each preset. Keep all artwork local.
export function GameArt({ game }: { game: Game }) {
  const colour = {
    soil: ['#a57657', '#83543e', '#56364c'],
    grass: ['#9ce573', '#65ab54', '#42834f'],
    leaves: ['#86e590', '#4db277', '#25716c'],
    pine: ['#36aca0', '#20877c', '#215169'],
    bark: ['#c68760', '#956546', '#6d463c'],
    water: ['#61d6f1', '#478de8', '#3455b5'],
    stone: ['#aea0c3', '#746f9c', '#4f4678'],
    snow: ['#f5faff', '#b8e3ff', '#81abe5'],
    copper: ['#ffd17f', '#e99a55', '#a95039'],
    steel: ['#b8c2dd', '#667097', '#41456a'],
    slate: ['#827291', '#544868', '#3b344d'],
    sand: ['#ffd680', '#d18c56', '#a45a4a'],
    lilac: ['#cd9af7', '#9864db', '#6545a7'],
    blossom: ['#ffabc9', '#ec658e', '#b13c70'],
    amber: ['#ffde72', '#ffad35', '#cd671a'],
    moss: ['#619569', '#406641', '#2b4644'],
  }
  function block(
    x: number,
    y: number,
    z: number,
    size: number,
    height: number,
    c: keyof typeof colour,
    key?: string,
  ) {
    const [a, b, d] = colour[c]
    const h = size / 2
    return (
      <g transform={'translate(' + x + ' ' + (y - z) + ')'} key={key}>
        <path
          d={`M${-size} 0l${size} ${-h} ${size} ${h}v${height}L0 ${height + h}l${-size} ${-h}z`}
          fill={b}
        />
        <path d={`M0 ${h}l${size} ${-h}v${height}l${-size} ${h}z`} fill={d} />
        <path d={`M${-size} 0l${size} ${-h} ${size} ${h} ${-size} ${h}z`} fill={a} />
      </g>
    )
  }
  const java = game === 'java',
    snow = game === 'bedrock'
  function mushroom(x: number, y: number, scale: number) {
    return (
      <g transform={`translate(${x} ${y}) scale(${scale})`}>
        {block(0, 0, 24, 6, 24, 'snow')}
        {block(0, 0, 23, 17, 3, 'lilac')}
        {block(0, 0, 29, 20, 6, 'blossom')}
        {block(0, 0, 35, 15, 7, 'blossom')}
        {block(0, 0, 39, 9, 5, 'lilac')}
        {block(1, 1, 40, 4, 1, 'snow')}
        {block(-7, 3, 36, 3, 1, 'snow')}
        {block(11, 2, 31, 2, 1, 'snow')}
      </g>
    )
  }
  function fir(x: number, y: number, scale: number) {
    return (
      <g transform={`translate(${x} ${y}) scale(${scale})`}>
        {block(0, 0, 12, 3, 12, 'bark')}
        {[0, 1, 2].map((n) => (
          <g key={n} transform={`translate(0 ${-9 - 11 * n}) scale(${1 - 0.15 * n})`}>
            <path d="M0 -25L-14 -1 0 6 14 -1Z" fill="#33ad91" />
            <path d="M0 -25V6L14 -1Z" fill="#1e6b6f" />
          </g>
        ))}
      </g>
    )
  }
  function terrain(x: number, y: number): keyof typeof colour {
    switch (game) {
      case 'java':
        return x === 3 || (x === 4 && y === 2) ? 'water' : 'grass'
      case 'bedrock':
        return x + y > 5 ? 'water' : 'snow'
      case 'dst':
        return x === 2 ? 'soil' : 'grass'
      case 'rust':
      case 'cs2':
        return y === 2 ? 'copper' : 'sand'
      case 'vrising':
        return y < 2 ? 'lilac' : 'slate'
      case 'zomboid':
      case 'sevendays':
        return y === 1 ? 'slate' : 'moss'
      case 'valheim':
        return x + y > 5 || x === 4 ? 'water' : 'moss'
      case 'terraria':
        return (x + 2 * y) % 4 ? 'lilac' : 'stone'
      case 'satisfactory':
        return x + y > 5 ? 'sand' : 'slate'
      case 'palworld':
        return y === 4 || x === 4 ? 'water' : 'grass'
      case 'factorio':
        return (x + y * 5) % 3 ? 'sand' : 'copper'
      case 'ark':
        return x + y > 5 ? 'water' : 'sand'
      case 'enshrouded':
        return y < 3 ? 'moss' : 'lilac'
    }
  }
  function tree(x: number, y: number, s: number) {
    return (
      <g transform={`translate(${x} ${y}) scale(${s})`}>
        {block(0, 0, 14, 4, 14, 'bark')}
        {block(0, 0, 24, 16, 12, snow ? 'pine' : 'leaves')}
        {snow && block(0, 0, 27, 16, 3, 'snow')}
        {block(0, 0, 36, 11, 11, snow ? 'pine' : 'leaves')}
        {block(0, 0, 42, 7, 7, snow ? 'snow' : 'grass')}
      </g>
    )
  }
  return (
    <svg viewBox="0 0 160 108" className="game-art" aria-hidden="true">
      <ellipse cx="80" cy="87" rx="46" ry="9" fill="#060610" opacity=".38" />
      <g transform="translate(80 64)">
        {block(0, 0, -1, 56, 11, snow ? 'stone' : java ? 'soil' : 'slate')}
        {Array.from({ length: 25 }, (_, i) => {
          const x = i % 5,
            y = Math.floor(i / 5)
          const ground = terrain(x, y)
          const height = ground === 'water' ? 2 : x + y < 3 ? 10 : 6
          return block((x - y) * 11, (x + y - 4) * 5.5, height, 11.3, height + 1, ground, String(i))
        })}
        {(java || snow) && (
          <>
            {tree(-11, -15, 1)}
            {tree(11, -9, 0.72)}
            {tree(-32, -1, 0.54)}
            {block(-8, 7, 10, 5, 5, 'stone')}
            {block(0, 10, 9, 3, 3, snow ? 'stone' : 'copper')}
          </>
        )}
        {game === 'dst' && (
          <>
            {fir(18, -7, 0.83)}
            {mushroom(-12, -7, 0.96)}
            {block(4, 4, 19, 10, 11, 'amber')}
          </>
        )}
        {game === 'vrising' && (
          <>
            {[-18, 9].map((x) => (
              <g key={x}>
                {block(x, -12, 42, 15, 37, 'slate')}
                {block(x, -12, 48, 18, 6, 'blossom')}
              </g>
            ))}
            {block(-4, 1, 25, 20, 19, 'stone')}
          </>
        )}
        {(game === 'cs2' || game === 'rust') && (
          <>
            {block(-9, -12, 32, 25, 27, game === 'rust' ? 'copper' : 'stone')}
            {block(16, 0, 22, 18, 17, 'bark')}
            {block(-5, 12, 14, 13, 9, game === 'rust' ? 'steel' : 'amber')}
          </>
        )}
        {(game === 'sevendays' || game === 'zomboid') && (
          <>
            {fir(-22, -7, 0.8)}
            {block(5, -9, 30, 26, 24, 'stone')}
            {block(5, -9, 34, 29, 5, 'slate')}
            {block(5, -9, 42, 7, 9, game === 'sevendays' ? 'amber' : 'blossom')}
            {block(-8, 10, 12, 12, 8, 'bark')}
          </>
        )}
        {game === 'ark' && (
          <>
            {tree(-23, -9, 0.85)}
            {tree(19, -4, 0.64)}
            {block(0, -4, 20, 16, 11, 'slate')}
            {block(0, -4, 24, 12, 4, 'water')}
            <path d="M0 -67 10 -44 0 -29 -10 -44Z" fill="#66dcdc" />
            <path d="M0 -67 10 -44 0 -29Z" fill="#2a979e" />
          </>
        )}
        {game === 'enshrouded' && (
          <>
            {fir(-29, -4, 0.8)}
            {fir(20, -9, 1)}
            {block(-1, -5, 37, 15, 28, 'stone')}
            {block(-1, -5, 42, 18, 6, 'slate')}
            <path d="M-19 -47 -1 -70 17 -47 -1 -38Z" fill="#7460b8" />
            <path d="M-1 -70 17 -47 -1 -38Z" fill="#a88eef" />
            <path d="M-5 -33 -5 -24 -10 -27 -10 -35Z" fill="#ffd46a" />
          </>
        )}
        {game === 'valheim' && (
          <>
            {fir(-16, -11, 0.96)}
            {fir(-32, -2, 0.7)}
            {block(6, -6, 25, 20, 17, 'bark')}
            <path d="M-17 -30L-6 -46 7 -18Z" fill="#c78959" />
            <path d="M-6 -46L15 -56 29 -29 7 -18Z" fill="#5b4149" />
            <path
              d="M-17 -30L-6 -46 7 -18M-6 -46L15 -56"
              stroke="#f9ba72"
              fill="none"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <path d="M-8 -15V-27L-1 -24V-12Z" fill="#392f40" />
            <path d="M12 -18L17 -20.5V-15.5L12 -13Z" fill="#ffda76" />
            {block(-17, 5, 8, 7, 3, 'stone')}
            <path d="M-21 -4L-19 -13L-16 -10L-15 -18L-12 -6L-16 -2Z" fill="#ff9940" />
            {block(-17, 5, 12, 3, 4, 'amber')}
          </>
        )}
        {game === 'terraria' && (
          <>
            {mushroom(-12, -12, 1)}
            {mushroom(15, -9, 0.72)}
            {mushroom(-29, 0, 0.43)}
            {[
              [-4, 4],
              [4, 9],
              [24, -1],
            ].map(([x, y]) => block(x, y, 12, 4, 6, 'water', String(x)))}
            <path
              d="M-36 -39h4m-2 -2v4M15 -52h5m-2.5 -2.5v5M33 -21h4m-2 -2v4"
              stroke="#fffacc"
              strokeWidth="1.5"
            />
          </>
        )}
        {game === 'satisfactory' && (
          <>
            {block(5, -9, 14, 17, 7, 'steel')}
            {block(5, -9, 35, 11, 21, 'amber')}
            {block(5, -9, 37, 11, 3, 'slate')}
            {block(5, -9, 44, 10, 7, 'amber')}
            <path d="M-29 -41L18 -61 24 -58 -24 -37Z" fill="#ffe397" />
            <path d="M-24 -37L24 -58 24 -52 -24 -31Z" fill="#ed962f" />
            <path d="M-29 -41L-24 -37V-31L-29 -35Z" fill="#c47528" />
            <path d="M-21 -34V-20" stroke="#8693ad" strokeWidth="2" />
            {block(-21, 0, 21, 8, 9, 'steel')}
            {block(-21, 0, 23, 8, 3, 'amber')}
            {[0, 1, 2, 3, 4].map((n) => block(-11 + n * 7, 4 + n * 2.7, 11, 7, 4, 'slate', String(n)))}
            {block(2, 10, 17, 5, 6, 'amber')}
            {block(14, 15, 17, 5, 6, 'amber')}
          </>
        )}
        {game === 'palworld' && (
          <>
            {tree(-18, -11, 0.76)}
            {block(8, -6, 38, 12, 31, 'snow')}
            {block(8, -6, 41, 14, 4, 'blossom')}
            {block(8, -6, 46, 9, 6, 'blossom')}
            {block(8, -6, 49, 5, 4, 'lilac')}
            <path d="M0 -2V-16L7 -13V-1" fill="#875480" transform="translate(0 -10)" />
            <g transform="translate(2 -33) rotate(30)">
              {[0, 90, 180, 270].map((angle) => (
                <path
                  key={angle}
                  transform={`rotate(${angle})`}
                  d="M0 -2V-22H6L4 -7Z"
                  fill="#ffe69d"
                  stroke="#d79254"
                />
              ))}
              <circle r="3" fill="#bb655a" />
            </g>
            {block(-16, 1, 10, 6, 5, 'leaves')}
            {block(-16, 1, 16, 5, 6, 'blossom')}
            {block(20, 1, 12, 5, 6, 'lilac')}
          </>
        )}
        {game === 'factorio' && (
          <>
            {block(-8, -9, 23, 23, 18, 'steel')}
            {block(-8, -9, 26, 23, 4, 'slate')}
            {[-17, -2].map((x, i) => (
              <g key={x}>
                {block(x, -10, 42 + i * 5, 7, 18 + i * 5, 'steel')}
                {block(x, -10, 46 + i * 5, 7, 4, 'copper')}
                {block(x, -10, 47 + i * 5, 4, 1, 'slate')}
              </g>
            ))}
            {block(13, 1, 18, 14, 13, 'copper')}
            {block(13, 1, 20, 10, 3, 'slate')}
            {block(-10, 6, 13, 9, 8, 'copper')}
            {block(1, 12, 10, 7, 5, 'steel')}
          </>
        )}
      </g>
    </svg>
  )
}
