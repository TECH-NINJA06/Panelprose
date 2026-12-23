import { hashString } from "../lib/theme";

interface Props {
  initials: string;
  color: string | null;
  seed: string;
  size?: number;
  title?: string;
}

// Shield, hexagon, diamond, circle, octagon: picked per character so crests differ by
// shape as well as colour (meaning never depends on colour alone).
const SHAPES = [
  "M20 2.5 35 8v11c0 9.5-6.4 15.7-15 18.5C11.4 34.7 5 28.5 5 19V8Z",
  "M20 2.5 35.2 11.25v17.5L20 37.5 4.8 28.75v-17.5Z",
  "M20 2 38 20 20 38 2 20Z",
  "M20 2.5a17.5 17.5 0 1 1 0 35 17.5 17.5 0 0 1 0-35Z",
  "M13 3h14l10 10v14L27 37H13L3 27V13Z",
];

export function Crest({ initials, color, seed, size = 28, title }: Props) {
  const h = hashString(seed);
  const shape = SHAPES[h % SHAPES.length];
  const stroke = color ?? "var(--pp-border-strong)";
  const rot = (h >> 3) % 2 === 0;
  return (
    <svg
      className="pp-crest"
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      <path d={shape} fill={`color-mix(in srgb, ${stroke} 16%, var(--pp-surface))`} stroke={stroke} strokeWidth={2} />
      {rot ? (
        <path d={shape} fill="none" stroke={stroke} strokeOpacity={0.35} strokeWidth={1} transform="translate(20 20) scale(0.78) translate(-20 -20)" />
      ) : null}
      <text
        x="20"
        y="21"
        textAnchor="middle"
        dominantBaseline="middle"
        fontFamily="var(--font-sans)"
        fontWeight={800}
        fontSize={initials.length > 1 ? 13 : 15}
        letterSpacing="0.02em"
        fill={color ?? "var(--pp-fg)"}
      >
        {initials}
      </text>
    </svg>
  );
}
