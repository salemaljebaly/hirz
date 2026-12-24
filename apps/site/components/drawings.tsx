/** Everything here is drawn around one form: two squares that make the eight-pointed star of the logo. */
const Star = ({ half, round = 6, className }: { half: number; round?: number; className?: string }) => (
  <g className={className}>
    <rect x={-half} y={-half} width={half * 2} height={half * 2} rx={round} />
    <rect x={-half} y={-half} width={half * 2} height={half * 2} rx={round} transform="rotate(45)" />
  </g>
);

const keyhole = "M0 -27a17 17 0 0 1 8.5 31.7l4.5 22.3h-26l4.5-22.3A17 17 0 0 1 0 -27Z";

export const Mark = () => (
  <svg viewBox="-16 -16 32 32" className="mark" aria-hidden="true">
    <Star half={10} round={2} />
    <path d={keyhole} transform="scale(.2)" />
  </svg>
);

const around = (count: number, radius: number) =>
  Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return { x: +(Math.cos(angle) * radius).toFixed(1), y: +(Math.sin(angle) * radius).toFixed(1) };
  });

const Chain = ({ links, y }: { links: number; y: number }) => (
  <g className="chain">
    {Array.from({ length: links }, (_, index) => ({ top: y + index * 21, side: index % 2 === 1 })).map(
      ({ top, side }) => (
        <rect
          key={top}
          x={side ? -2.5 : -8}
          y={top}
          width={side ? 5 : 16}
          height="28"
          rx={side ? 2.5 : 8}
          className={side ? "side" : "face"}
        />
      ),
    )}
  </g>
);

const glyphs = {
  person: (
    <>
      <circle cy="-11" r="9" />
      <path d="M-17 17a17 17 0 0 1 34 0Z" />
    </>
  ),
  server: (
    <>
      <rect x="-17" y="-17" width="34" height="14" rx="3" />
      <rect x="-17" y="2" width="34" height="14" rx="3" />
    </>
  ),
  agent: (
    <>
      <path d="M-2 -23h4v8h-4Z" />
      <rect x="-18" y="-16" width="36" height="28" rx="8" />
      <path d="M-9 -6h5v8h-5ZM4 -6h5v8h-5Z" className="cut" />
    </>
  ),
};

/** The amulet of the first screen. It hangs, so it swings: a little by itself and more while the page scrolls. */
export const Amulet = ({ label }: { label: string }) => (
  <svg viewBox="-330 -440 660 980" className="amulet" role="img" aria-label={label}>
    <defs>
      <linearGradient id="silver" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#ffffff" />
        <stop offset=".55" stopColor="#d5d9dd" />
        <stop offset="1" stopColor="#979ea6" />
      </linearGradient>
      <linearGradient id="hollow" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#8b929a" />
        <stop offset="1" stopColor="#eceef0" />
      </linearGradient>
      <radialGradient id="stone" cx=".36" cy=".3" r=".8">
        <stop offset="0" stopColor="#ff8a4c" />
        <stop offset=".5" stopColor="#d2420c" />
        <stop offset="1" stopColor="#6d1c02" />
      </radialGradient>
    </defs>
    <g className="swing">
      <Chain links={8} y={-440} />
      <g className="cast" transform="translate(26 34)">
        <Star half={190} round={10} />
      </g>
      {[
        { x: -150, y: 150, kind: "person" as const },
        { x: 0, y: 232, kind: "server" as const },
        { x: 150, y: 150, kind: "agent" as const },
      ].map(({ x, y, kind }) => (
        <g key={kind} transform={`translate(${x} ${y})`}>
          <g className={`pendant ${kind}`}>
            <Chain links={5} y={0} />
            <g transform="translate(0 165)">
              <path d="M0 -62 46 -16V28L0 70-46 28V-16Z" className="cast" transform="translate(10 14)" />
              <path d="M0 -62 46 -16V28L0 70-46 28V-16Z" fill="url(#silver)" />
              <path d="M0 -50 37 -13V24L0 58-37 24V-13Z" className="engraved" />
              <g className="glyph" transform="translate(0 5)">
                {glyphs[kind]}
              </g>
            </g>
          </g>
        </g>
      ))}
      <circle cy="-440" r="11" className="nail" />
      <circle cy="-262" r="24" className="bail" />
      <g fill="url(#silver)">
        <Star half={190} round={10} />
      </g>
      <Star half={176} round={6} className="engraved" />
      <g fill="url(#silver)">
        {around(48, 164).map(({ x, y }) => (
          <circle key={`${x} ${y}`} cx={x} cy={y} r="6.5" className="bead" />
        ))}
      </g>
      <g fill="url(#hollow)">
        <Star half={104} round={5} />
      </g>
      <Star half={92} round={4} className="engraved" />
      {around(8, 112).map(({ x, y }, index) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r="8" className={index % 2 ? "gem" : "gem ink"} />
      ))}
      <circle r="76" className="bezel" />
      <circle r="67" fill="url(#stone)" />
      <path d="M-44 -22A50 50 0 0 1 -8 -51" className="shine" />
      <path d={keyhole} className="hole" />
    </g>
  </svg>
);

/** A value on paper folds up, then one star after the other closes around it. The style sheet moves it. */
export const Seals = ({ label }: { label: string }) => (
  <svg viewBox="-300 -300 600 600" className="seals" role="img" aria-label={label}>
    <g className="ring root">
      <Star half={190} round={10} />
      {around(8, 226).map(({ x, y }) => (
        <circle key={`${x} ${y}`} cx={x} cy={y} r="7" />
      ))}
    </g>
    <g className="ring organisation">
      <Star half={146} round={8} />
      <Star half={134} round={6} className="engraved" />
    </g>
    <g className="ring project">
      <Star half={104} round={7} />
      <Star half={93} round={5} className="engraved" />
    </g>
    <g className="paper">
      <rect x="-215" y="-46" width="430" height="92" rx="6" />
      <text textAnchor="middle" y="8" direction="ltr">
        postgres://shop:hunter2@db
      </text>
    </g>
    <g className="slip">
      <circle r="62" />
      <path d={keyhole} />
    </g>
  </svg>
);

export const Tick = () => (
  <svg viewBox="0 0 28 32" className="lock" aria-hidden="true">
    <path d="M8 15V10a6 6 0 0 1 12 0v5" className="shackle" />
    <rect x="3" y="14" width="22" height="16" rx="4" />
    <path d="m9 22 3.5 3.5L19 19" className="tick" />
  </svg>
);

const small = <Star half={15} round={2} className="star" />;
const places = {
  laptop: (
    <>
      <rect x="-78" y="-62" width="156" height="104" rx="9" className="dark" />
      <rect x="-68" y="-52" width="136" height="84" rx="3" className="screen" />
      <path d="M-104 42H104L92 60H-92Z" className="silver" />
      <g transform="translate(0 -10)">{small}</g>
    </>
  ),
  server: (
    <>
      {[-66, -20, 26].map((y) => (
        <g key={y}>
          <rect x="-84" y={y} width="168" height="38" rx="7" className={y === -20 ? "dark" : "silver"} />
          <path d={`M-66 ${y + 19}h52`} className="vent" />
          <circle cx="66" cy={y + 19} r="5" className="light" />
        </g>
      ))}
      <g transform="translate(22 -1) scale(.75)">{small}</g>
    </>
  ),
  clouds: (
    <>
      <path d="M-96 24a30 30 0 0 1 14-57 44 44 0 0 1 82-14 34 34 0 0 1 44 34 20 20 0 0 1 0 37Z" className="silver" />
      <path d="M-40 60a26 26 0 0 1 6-51 40 40 0 0 1 75-9 31 31 0 0 1 45 30 16 16 0 0 1-2 30Z" className="dark" />
      <g transform="translate(24 30)">{small}</g>
    </>
  ),
  kubernetes: (
    <>
      <path d="M0 -58 62 30H-62ZM0 -58V30" className="wire" />
      {[
        [0, -46],
        [-66, 32],
        [66, 32],
      ].map(([x, y], index) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <path d="M0 -36 31 -18V18L0 36-31 18V-18Z" className={index ? "silver" : "dark"} />
          <g transform="scale(.8)">{small}</g>
        </g>
      ))}
    </>
  ),
};

export const Place = ({ kind }: { kind: string }) => (
  <svg viewBox="-120 -90 240 170" className="place" aria-hidden="true">
    {places[kind as keyof typeof places]}
  </svg>
);
