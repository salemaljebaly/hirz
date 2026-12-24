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
    <Star half={10} round={2} className="star" />
    <path d={keyhole} transform="scale(.2)" />
  </svg>
);

const around = (count: number, radius: number) =>
  Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return { x: +(Math.cos(angle) * radius).toFixed(1), y: +(Math.sin(angle) * radius).toFixed(1) };
  });

/** Three keys that close around a value, one after the other. The style sheet moves them. */
export const Seals = () => (
  <svg viewBox="-300 -300 600 600" className="seals" aria-hidden="true">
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
