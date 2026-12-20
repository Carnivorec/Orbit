// All layers share one horizon. Keep the house and sun anchored on narrow cards.
const trees = [
  [363, 160, 0.52],
  [392, 151, 0.42],
  [409, 148, 0.7],
  [425, 145, 0.94],
  [535, 141, 0.86],
  [554, 146, 1.16],
  [576, 151, 0.65],
  [607, 156, 1.12],
  [632, 154, 1.5],
  [348, 210, 0.8],
  [327, 214, 0.55],
  [295, 224, 1.05],
  [277, 228, 0.61],
  [523, 224, 1.05],
  [544, 217, 0.68],
  [592, 208, 1.52],
  [621, 205, 1.05],
]
export default function Valley() {
  return (
    <div className="landscape" aria-hidden="true">
      <svg className="valley" viewBox="0 0 640 252" preserveAspectRatio="xMaxYMid slice">
        <defs>
          <linearGradient id="sky" x2=".92" y2=".58">
            <stop stopColor="var(--paper)" />
            <stop offset=".6" stopColor="var(--sky)" />
            <stop offset="1" stopColor="var(--glow)" />
          </linearGradient>
          <linearGradient id="sun" x2="0" y2="1">
            <stop stopColor="#f48e47" />
            <stop offset="1" stopColor="#ffd684" />
          </linearGradient>
          <linearGradient id="hills">
            <stop stopColor="var(--hill)" />
            <stop offset="1" stopColor="var(--grass)" />
          </linearGradient>
          <filter id="paper">
            <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch" />
          </filter>
          <g id="fir">
            <path fill="var(--pine)" d="M0 0v-40l-8 15 4-1-9 12 6-1-10 11 16-2v6Z" />
            <path fill="var(--fir)" d="M0 0v-40l8 15-4-1 8 12-5-1 9 11-15-2v6Z" />
          </g>
          <g id="poplar">
            <path stroke="var(--pine)" strokeWidth="2" d="M0 0V-22" />
            <path fill="var(--fir)" d="M0-60C-8-58-17-8 0-8S8-58 0-60Z" />
            <path fill="var(--pine)" d="M0-8Q18-8 0-60Z" />
          </g>
        </defs>
        <rect width="640" height="252" fill="url(#sky)" />
        <g className="day">
          <circle cx="501" cy="81" r="72" fill="#ffeabb" opacity=".48" />
          <circle cx="501" cy="81" r="55" fill="#ffdf9e" opacity=".48" />
          <circle cx="501" cy="81" r="43" fill="url(#sun)" />
          <g stroke="#81593f" fill="none" strokeLinecap="round" strokeWidth="1.9">
            <path d="M386 43q6-2 10 3 4-7 10-7M408 52q5-1 7 2 4-5 8-5M365 35q4-1 7 3 3-5 6-5" />
          </g>
        </g>
        <g className="night" fill="#ffedbf">
          <circle cx="501" cy="73" r="64" opacity=".05" />
          <circle cx="501" cy="73" r="49" opacity=".1" />
          <path d="M515 37a37 37 0 1 0 21 51 36 36 0 0 1-21-51Z" />
          {Array.from({ length: 40 }, (_, i) => (
            <circle
              key={i}
              cx={300 + ((i * 79) % 340)}
              cy={10 + ((i * i * 17) % 95)}
              r={i % 4 === 0 ? 1.35 : 0.7}
            />
          ))}
        </g>
        <g fill="var(--cloud)">
          <path d="M288 80q18-5 37-6 12-21 33-10 22-4 32 11l62 5Z" />
          <path d="M530 51l33-4q6-11 22-9 19-24 35 2 15-3 23 11Z" />
          <path d="M413 92l95-4 40 4Z" />
        </g>
        <path fill="var(--ridge)" d="M0 235Q340 76 430 104T578 90Q610 74 640 71V252H0Z" />
        <path fill="var(--far)" d="M0 251Q316 158 385 124T515 121Q600 79 640 89V252H0Z" />
        <path fill="var(--mid)" d="M0 252Q399 106 493 123T640 102V252H0Z" />
        <path fill="var(--wood)" d="M277 205Q445 88 640 132V252H277Z" />
        <path fill="var(--meadow)" d="M70 252C207 221 345 130 473 138S590 151 640 142V252Z" />
        <g transform="translate(449 105)">
          <path fill="var(--wall)" d="M0 16 16 0l17 16v19H0Z" />
          <path fill="var(--shade)" d="M33 16h38v19H33Z" />
          <path fill="var(--roof)" d="M16 0h40l19 18H32Z" />
          <path stroke="var(--eave)" strokeWidth="3" fill="none" d="M-3 18 16 0l18 18" />
          <path fill="var(--eave)" d="M47-4h6v11h-6Z" />
          <path fill="var(--window)" d="M11 35V23a4 4 0 0 1 8 0v12ZM42 22h6v8h-6Zm14 0h6v8h-6Z" />
          <path
            stroke="var(--cloud)"
            strokeWidth="3"
            strokeLinecap="round"
            fill="none"
            d="M50-9c4-7-13-7-10-14"
          />
        </g>
        <path fill="url(#hills)" d="M123 252Q380 136 565 139L640 145V252Z" />
        <path
          fill="var(--path)"
          d="M464 140Q522 143 458 150C386 159 483 163 455 177Q442 185 391 198L366 196Q403 186 428 178C480 163 374 157 454 148Q513 143 464 140"
        />
        <path fill="var(--near)" d="M0 252Q124 244 230 211T418 184Q508 199 640 184V252Z" />
        <path fill="var(--wheat)" d="M315 252Q422 171 640 150V252Z" />
        <g fill="none" stroke="var(--furrow)" strokeWidth="2.3">
          {Array.from({ length: 12 }, (_, i) => (
            <path
              key={i}
              d={
                'M' +
                (390 + i * 14) +
                ' 251 Q' +
                (465 + i * 9) +
                ' ' +
                (176 + i * 3) +
                ' 662 ' +
                (157 + i * 6)
              }
            />
          ))}
        </g>
        <path fill="var(--fir)" d="M0 242Q118 251 203 224C322 189 382 189 501 252H0Z" />
        <path fill="var(--pine)" d="M390 252Q496 203 640 190V252Z" />
        {trees.map(([x, y, s], i) => (
          <use
            key={i}
            href={i % 3 === 1 ? '#poplar' : '#fir'}
            transform={'translate(' + x + ' ' + y + ') scale(' + s + ')'}
          />
        ))}
        <rect filter="url(#paper)" opacity=".12" width="640" height="252" />
      </svg>
    </div>
  )
}
