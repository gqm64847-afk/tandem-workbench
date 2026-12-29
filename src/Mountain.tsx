import { useId } from 'react'

// Keep the skyline and stars identical when the preview opens at a larger size.
function randomSequence(seed: number) {
  return () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
}

function ridge(points: number[][], seed: number, trees = 0, shore = 'V480') {
  const rand = randomSequence(seed)
  let path = 'M0 480'
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]
    const [x1, y1] = points[i]
    const steps = Math.ceil((x1 - x0) / (trees ? 3 : 4))
    for (let n = 0; n < steps; n++) {
      const x = Math.round(x0 + ((x1 - x0) * n) / steps)
      const y = Math.round(y0 + ((y1 - y0) * n) / steps + (rand() - 0.5) * 3)
      path += `L${x} ${y}`
      if (trees) {
        const h = Math.round((0.2 + rand() ** 2) * trees)
        path += `l2 -${h} 2 ${h}`
      }
    }
  }
  const [x, y] = points.at(-1)!
  return path + `L${x} ${y}${shore}Z`
}

// Each fir is a single silhouette. Offset the boughs on either side of the trunk.
function fir(seed: number) {
  const rand = randomSequence(seed)
  let path = 'M0 0L2 100H-2Z'
  for (const side of [-1, 1]) {
    for (let y = 4; y < 91; y += 3 + rand() * 3) {
      const x = side * (1 + y * 0.18) * (0.62 + rand() * 0.52)
      const branch = (a: number, b: number) => `L${Math.round(x * a)} ${Math.round(y + b * Math.abs(x))}`
      path +=
        `M0 ${Math.round(y - 4)}` +
        branch(0.35, 0) +
        branch(0.6, 0.29) +
        branch(0.6, 0.18) +
        branch(1, 0.6) +
        branch(0.68, 0.51) +
        branch(0.8, 0.72) +
        branch(0.36, 0.46) +
        branch(0.48, 0.64) +
        branch(0, 0.45) +
        'Z'
    }
  }
  return path
}

const stars = Array.from({ length: 78 }, randomSequence(221)).map((f, i) => {
  const x = Math.round(f * 500)
  const y = Math.round(((f * 139) % 1) * 145)
  if (x < 170 && y < 82) return null
  return <circle key={i} cx={x} cy={y} r={i % 6 ? 0.8 : 1.4} opacity={0.35 + (i % 5) * 0.15} />
})

const distant = ridge(
  [
    [0, 189],
    [95, 224],
    [171, 202],
    [207, 227],
    [231, 218],
    [270, 242],
    [312, 225],
    [330, 236],
    [395, 203],
    [500, 182],
  ],
  91,
)
const peaks = ridge(
  [
    [0, 205],
    [28, 210],
    [71, 191],
    [81, 197],
    [95, 190],
    [127, 167],
    [142, 182],
    [149, 181],
    [172, 209],
    [185, 213],
    [226, 247],
    [259, 259],
    [292, 249],
    [315, 260],
    [399, 233],
    [500, 256],
  ],
  17,
)
const east = ridge(
  [
    [0, 348],
    [129, 302],
    [189, 287],
    [226, 290],
    [284, 264],
    [338, 251],
    [385, 223],
    [402, 226],
    [458, 194],
    [500, 209],
  ],
  120,
)
const west = ridge(
  [
    [0, 216],
    [24, 219],
    [66, 242],
    [102, 245],
    [141, 263],
    [195, 274],
    [240, 296],
    [309, 305],
    [400, 341],
    [500, 346],
  ],
  54,
  5,
)
const foothills = ridge(
  [
    [0, 375],
    [171, 334],
    [225, 318],
    [288, 306],
    [318, 289],
    [346, 288],
    [397, 273],
    [447, 244],
    [500, 233],
  ],
  986,
  9,
)
const left = ridge(
  [
    [0, 259],
    [34, 278],
    [90, 299],
    [124, 300],
    [160, 317],
    [184, 319],
    [219, 336],
    [245, 340],
  ],
  124,
  14,
  'l-80 3 28 4 -55 6 34 3 -12 2 28 2 26 12 33 3 -28 4 42 2 61 39 -32 60',
)
const right = ridge(
  [
    [201, 394],
    [283, 366],
    [330, 341],
    [375, 329],
    [412, 323],
    [447, 303],
    [500, 277],
  ],
  82,
  19,
)
const front = ridge(
  [
    [0, 330],
    [38, 344],
    [65, 366],
    [126, 374],
    [189, 396],
    [213, 414],
    [275, 430],
    [341, 419],
    [393, 404],
    [450, 371],
    [500, 356],
  ],
  18,
  19,
)
const firs = [fir(42), fir(109), fir(23)]
const forest = [
  [7, 212, 150],
  [33, 263, 98],
  [65, 288, 93],
  [90, 325, 56],
  [124, 327, 63],
  [139, 355, 43],
  [158, 362, 42],
  [356, 368, 62],
  [371, 348, 79],
  [401, 318, 107],
  [434, 322, 80],
  [472, 226, 154],
  [490, 271, 116],
  [18, 271, 183],
  [73, 327, 141],
  [107, 359, 94],
  [194, 374, 68],
  [232, 403, 49],
  [304, 392, 62],
  [327, 383, 85],
  [383, 379, 81],
  [459, 269, 182],
  [502, 295, 161],
]

export function Mountain() {
  const id = useId()
  const paint = (name: string) => `url(#${id}-${name})`
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 500 480"
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      style={{ display: 'block' }}
    >
      <defs>
        <linearGradient id={id + '-sky'} x2="0" y2="1">
          <stop stopColor="#1d1a56" />
          <stop offset=".16" stopColor="#503bac" />
          <stop offset=".275" stopColor="#8d56dc" />
          <stop offset=".395" stopColor="#f582b4" />
          <stop offset=".51" stopColor="#ffd19e" />
        </linearGradient>
        <radialGradient id={id + '-halo'}>
          <stop stopColor="#fff2ac" />
          <stop offset=".34" stopColor="#ffbf8f" stopOpacity=".73" />
          <stop offset="1" stopColor="#ff8592" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + '-cliff'} x2=".16" y2=".62">
          <stop stopColor="#6942bd" />
          <stop offset="1" stopColor="#e085c7" />
        </linearGradient>
        <linearGradient id={id + '-lake'} x2=".2" y2=".9">
          <stop stopColor="#ffaeaf" />
          <stop offset=".38" stopColor="#c685e7" />
          <stop offset="1" stopColor="#6248b6" />
        </linearGradient>
        {firs.map((d, i) => (
          <path key={i} id={id + '-fir' + i} d={d} />
        ))}
      </defs>
      <rect width="500" height="480" fill={paint('sky')} />
      <circle cx="305" cy="186" r="146" fill={paint('halo')} />
      <g fill="#fff4fa">
        {stars}
        <path d="M192 59l1.2 5 4.8 1-4.8 1-1.2 5-1-5-5-1 5-1zM440 86l1 4 4 1-4 1-1 4-1-4-4-1 4-1zM77 111l1 4 4 1-4 1-1 4-1-4-4-1 4-1z" />
        <path opacity=".8" d="M394 31l-65 47-2-1z" />
      </g>
      <g fill="#ffb0cf" opacity=".54">
        <path d="M0 138q33-9 53-6 24-2 37 6l64 5-80 1-34-3-40 4zM77 151l113-3 37 2-56 2z" />
        <path d="M500 119l-30 3q-17-7-45 5l-57 7 82-1 50-7zM500 146l-69-2-66 4 84 1z" />
      </g>
      <path
        fill="#ffddbf"
        opacity=".63"
        d="M206 195l72-2-17 3zM337 177l72-3 27 2-69 2zM260 210l117-4-38 4z"
      />
      <circle cx="305" cy="179" r="37" fill="#fff9df" />
      <path fill="#dc82bd" d={distant} />
      <path fill={paint('cliff')} d={peaks} />
      <path
        fill="#ffb1c5"
        opacity=".44"
        d="M127 168l15 14 7-1 22 28 14 4 26 24-43-20-10-12-6 5-10-15 2 12-7-11zM71 192l-12 17 13-9 19 12z"
      />
      <path fill="#935acb" d={east} />
      <path fill="#7548be" d={west} />
      <path fill="#5136a6" d={foothills} />
      <path fill={paint('lake')} d="M112 320h213l-41 5 41 3 76 12-34 38-105 63-166-73z" />
      <path
        fill="#ffcebd"
        opacity=".75"
        d="M207 326h67l-9 2h-37zM254 332h77l-38 2zM228 341h51l-18 2zM281 344h36l-20 1zM232 351h26l-16 2z"
      />
      <path fill="#39277d" d={left} />
      <path fill="#2a2069" d={right} />
      <path fill="#191743" d={front} />
      {forest.map(([x, y, h], i) => (
        <use
          key={i}
          href={`#${id}-fir${i % 3}`}
          transform={`translate(${x} ${y}) scale(${h / 100})`}
          fill={i < 13 ? '#191743' : '#0d102c'}
        />
      ))}
      <path fill="#0d102c" d="M0 385l72 25 53 6 65 12 55 14 72-5 30 3 42-15 46-11 65-29v95H0z" />
    </svg>
  )
}
