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
    <g className="orbit">
      <circle r="285" />
      <circle cx="285" r="6" className="bead" />
      <circle cx="-285" r="4" className="bead" />
    </g>
    <circle r="150" className="wave first" />
    <circle r="206" className="wave second" />
    <circle r="269" className="wave third" />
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
  <svg viewBox="0 0 24 24" className="tick" aria-hidden="true">
    <circle cx="12" cy="12" r="11" />
    <path d="m7 12.5 3.5 3.5L17 9" pathLength="1" />
  </svg>
);
