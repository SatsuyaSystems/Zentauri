// Each resource is drawn on the same isometric grid with shared lighting.
export function Art({ index }: { index: number }) {
  const id = 'art' + index
  const paint = (i: number) => 'url(#' + id + i + ')'
  const shades = [
    ['#e1cfff', '#c8a9ff', '#9563f6'],
    ['#985bf7', '#7334e8', '#401592'],
    ['#b28bff', '#9460f6', '#632cd3'],
    ['#7a3de5', '#5023a8', '#2b0f66'],
    ['#c4a4ff', '#8550ee', '#5221b7'],
    ['#d8bcff', '#b580ff', '#aa7aff'],
  ]
  const base = (y: number, i: number) => (
    <g transform={'translate(0 ' + y + ')'} key={y}>
      <path
        d="M12 41L50 22 88 41V49Q88 51 85 53L54 69Q50 71 46 69L15 53Q12 51 12 49Z"
        fill={paint(3)}
        stroke="#9e68ff"
        strokeWidth=".7"
      />
      <path d="M12 41 50 59V70L15 53Q12 51 12 49Z" fill={paint(2)} />
      <path
        d="M15 37 46 21Q50 19 54 21L85 37Q91 40 85 43L54 59Q50 61 46 59L15 43Q9 40 15 37Z"
        fill={i === 2 ? paint(0) : paint(4)}
        stroke="#dfcaff"
        strokeWidth="1.15"
      />
    </g>
  )
  return (
    <svg className={'art a' + index} viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        {shades.map(([a, b, c], i) => (
          <linearGradient
            key={i}
            id={id + i}
            x1={i === 1 ? '1' : '0'}
            x2={i === 1 ? '0' : '1'}
            y1="0"
            y2=".84"
          >
            <stop stopColor={a} />
            <stop offset=".48" stopColor={b} />
            <stop offset="1" stopColor={c} />
          </linearGradient>
        ))}
      </defs>
      {index === 0 && (
        <g>
          <path
            d="M9 29 59 6Q61 5 64 6L92 21 41 48Z"
            fill={paint(0)}
            stroke="#e4d7ff"
            strokeLinejoin="round"
          />
          <path d="M9 29 41 45V87L9 70Z" fill={paint(2)} stroke="#bd9aff" strokeLinejoin="round" />
          <path d="M41 45 92 21V62L41 87Z" fill={paint(1)} stroke="#be94ff" strokeLinejoin="round" />
          {Array.from({ length: 7 }, (_, i) => (
            <g key={i} transform={'translate(' + i * 6 + ' ' + -i * 2.9 + ')'}>
              <path d="M46 47V80L49 78.6V45.6Z" fill="#33156f" opacity=".8" />
              <path d="M49 45.6V78.6L46 80" fill="none" stroke="#cfacff" strokeWidth="1" opacity=".87" />
              <path d="M18 29 42 41" stroke="#9352ed" strokeWidth="2.8" opacity=".8" />
              <path d="M18 30 42 42" stroke="#e0cfff" strokeWidth=".9" />
            </g>
          ))}
          <path d="M12 35 37 47V80L12 67Z" fill={paint(3)} stroke="#ddc3ff" strokeWidth=".85" />
          <path d="M15 38 34 47.5V76L15 66Z" fill={paint(2)} />
          <path d="M24.5 41V74" stroke="#4c1c9d" strokeWidth="1.5" />
          {[0, 1].map((i) => (
            <path
              key={i}
              d="M20 43V68M17.5 50 22 52M17.5 61 22 63"
              transform={'translate(' + 9 * i + ' ' + 4.5 * i + ')'}
              stroke="#decbff"
              strokeWidth="1.5"
            />
          ))}
        </g>
      )}
      {index === 1 && (
        <>
          {base(20, 0)}
          {base(2, 1)}
          {base(-16, 2)}
        </>
      )}
      {index === 2 &&
        [0, 1, 2].map((i) => (
          <g key={i} transform={'translate(' + (i * 10 - 6) + ' ' + (i * 6 - 4) + ')'}>
            <path
              d="M18 37Q18 32 22 30L65 9Q67 8 70 10L74 12 72 62 25 86 20 83Q18 82 18 78Z"
              fill={paint(i === 2 ? 0 : 4)}
              stroke="#c6a9ff"
              strokeWidth=".8"
            />
            <path
              d="M23 39Q23 34 27 32L70 11Q75 9 75 15V57Q75 62 71 64L28 85Q23 87 23 82Z"
              fill={paint(i === 2 ? 2 : 3)}
              stroke="#ccaaff"
              strokeWidth="1"
            />
            {i === 2 && (
              <>
                <path d="M28 39 70 18V58L28 79Z" fill={paint(3)} stroke="#d7bdff" strokeWidth="1.3" />
                <ellipse cx="39" cy="46" rx="4.4" ry="5.6" transform="rotate(22 39 46)" fill="#dfceff" />
                <path d="M39 71 57 39Q58 37 60 39L70 48V58Z" fill={paint(0)} />
                <path d="M28 68 39 55Q40 54 42 55L53 66 28 79Z" fill={paint(5)} />
              </>
            )}
          </g>
        ))}
      {index === 3 &&
        [0, 1, 2].map((i) => (
          <g key={i} transform={'translate(0 ' + (i * -21 + 43) + ')'}>
            <path d="M18 21V38C18 55 82 55 82 38V21Z" fill={paint(4)} stroke="#ceadff" strokeWidth=".9" />
            <path d="M18 34C18 51 82 51 82 34V38C82 55 18 55 18 38Z" fill="#5020a4" opacity=".7" />
            <ellipse
              cx="50"
              cy="21"
              rx="32"
              ry="13.8"
              fill={i === 2 ? paint(0) : paint(3)}
              stroke="#e2cfff"
              strokeWidth={i === 2 ? '1.3' : '.7'}
            />
            <path d="M25 35 32 37.5" stroke="#f1e5ff" strokeWidth="2.5" strokeLinecap="round" />
          </g>
        ))}
    </svg>
  )
}
