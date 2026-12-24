import type { ReactNode } from "react";

/** Four places to run Hirz, drawn as small models. They move when the pointer is over their card. */
type Point = [x: number, y: number, z: number];
const flat = ([x, y, z]: Point) => [(x - y) * 0.866, (x + y) * 0.5 - z] as const;
const side = (...points: Point[]) =>
  points
    .map(flat)
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");

const tones = {
  white: ["#ffffff", "#dce1e4", "#c3cacf"],
  grey: ["#c9cfd4", "#a4acb3", "#8b949c"],
  night: ["#45464a", "#2a2a2b", "#171715"],
  red: ["#f0743f", "#cf4711", "#9d330a"],
} as const;

/** A box that stands with one corner to the front. The light comes from above, so its three sides differ. */
function Box({ at: [x, y, z], size: [w, d, h], tone }: { at: Point; size: Point; tone: keyof typeof tones }) {
  const [top, left, right] = tones[tone];
  return (
    <>
      <polygon points={side([x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h])} fill={left} />
      <polygon points={side([x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h])} fill={right} />
      <polygon points={side([x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h])} fill={top} />
    </>
  );
}

/** What lies on the top of a box, and what is on its left side. */
const OnTop = ({ at, children }: { at: Point; children: ReactNode }) => (
  <g transform={`matrix(.866 .5 -.866 .5 ${flat(at).join(" ")})`}>{children}</g>
);
const OnFront = ({ at, children }: { at: Point; children: ReactNode }) => (
  <g transform={`matrix(.866 .5 0 1 ${flat(at).join(" ")})`}>{children}</g>
);
const Star = ({ size, fill }: { size: number; fill: string }) => (
  <g className="star" fill={fill}>
    <rect x={-size} y={-size} width={size * 2} height={size * 2} rx="1.5" />
    <rect x={-size} y={-size} width={size * 2} height={size * 2} rx="1.5" transform="rotate(45)" />
  </g>
);
const Shade = ({ rx, y }: { rx: number; y: number }) => <ellipse cy={y} rx={rx} ry={rx * 0.42} className="shade" />;

const Laptop = () => (
  <g transform="translate(-22 4)">
    <Shade rx={100} y={58} />
    <Box at={[0, 0, 0]} size={[124, 84, 7]} tone="white" />
    <OnTop at={[0, 0, 7]}>
      {[30, 41, 52].map((y) => (
        <rect key={y} x="14" y={y - 14} width="96" height="8" rx="2" fill="#b6bec4" />
      ))}
      <rect x="42" y="54" width="40" height="22" rx="3" fill="#d9dee1" />
    </OnTop>
    <Box at={[0, -6, 7]} size={[124, 6, 86]} tone="night" />
    <OnFront at={[0, 0, 93]}>
      <rect x="5" y="5" width="114" height="74" rx="3" fill="#0e0e0d" />
      {[
        ["#ff8a4c", 40],
        ["#8b949c", 58],
        ["#8b949c", 34],
        ["#5fd08f", 50],
      ].map(([fill, width], line) => (
        <rect
          key={width}
          x="14"
          y={17 + line * 14}
          width={width}
          height="5"
          rx="2.5"
          fill={String(fill)}
          className={`line l${line + 1}`}
        />
      ))}
      <g transform="translate(95 42)">
        <Star size={11} fill="#ff8a4c" />
      </g>
    </OnFront>
  </g>
);

const Server = () => (
  <g transform="translate(0 6) scale(.88)">
    <Shade rx={98} y={66} />
    {([0, 1, 2, 3] as const).map((floor) => (
      <g key={floor} className={`floor f${floor}`}>
        <Box at={[-55, -45, floor * 24 - 26]} size={[110, 90, 19]} tone={floor === 2 ? "red" : "white"} />
        <OnFront at={[-55, 45, floor * 24 - 7]}>
          <rect x="34" y="7" width="62" height="5" rx="2.5" fill={floor === 2 ? "#7d2807" : "#a4acb3"} />
          <circle cx="12" cy="9.5" r="3.4" className="light" />
          <circle cx="23" cy="9.5" r="3.4" className="light late" />
        </OnFront>
      </g>
    ))}
    <g className="floor f3">
      <OnTop at={[0, 0, 65]}>
        <Star size={15} fill="#cf4711" />
      </OnTop>
    </g>
  </g>
);

const cloud = "M-44 18a17 17 0 0 1 5-33 27 27 0 0 1 49-9 21 21 0 0 1 33 16 13.5 13.5 0 0 1 1 26Z";
const Clouds = () => (
  <>
    {[
      [-78, 38],
      [0, 14],
      [78, -10],
    ].map(([x, y], index) => (
      <g key={x} transform={`translate(${x} ${y})`}>
        <g className={`cloud c${index}`}>
          <path d={cloud} fill="#b3bbc1" transform="translate(3 9)" />
          <path d={cloud} fill="#fff" />
        </g>
      </g>
    ))}
    <g transform="translate(-78 14)">
      <g className="traveller">
        <Box at={[-15, -15, 0]} size={[30, 30, 28]} tone="red" />
        <OnTop at={[0, 0, 28]}>
          <Star size={7} fill="#fff" />
        </OnTop>
      </g>
    </g>
  </>
);

const pods: [number, number][] = [
  [-52, -52],
  [4, -52],
  [-52, 4],
  [4, 4],
];
const Cluster = () => (
  <g transform="translate(0 14)">
    <Shade rx={108} y={16} />
    <Box at={[-68, -68, -10]} size={[136, 136, 10]} tone="grey" />
    <OnTop at={[0, 0, 0]}>
      <path d="M-28 -28H28V28H-28Z" className="wire" />
    </OnTop>
    {pods.map(([x, y], index) => (
      <g key={`${x} ${y}`} className={`pod p${index}`}>
        <Box at={[x, y, 0]} size={[46, 46, 40]} tone="white" />
        <OnTop at={[x + 23, y + 23, 40]}>
          <Star size={10} fill="#8b949c" />
        </OnTop>
        <g className="leader">
          <Box at={[x, y, 0]} size={[46, 46, 40]} tone="red" />
          <OnTop at={[x + 23, y + 23, 40]}>
            <Star size={10} fill="#fff" />
          </OnTop>
        </g>
      </g>
    ))}
  </g>
);

const places = { laptop: Laptop, server: Server, clouds: Clouds, kubernetes: Cluster };

export function Place({ kind }: { kind: string }) {
  const Model = places[kind as keyof typeof places];
  return (
    <svg viewBox="-150 -122 300 232" className={`place ${kind}`} aria-hidden="true">
      <Model />
    </svg>
  );
}
