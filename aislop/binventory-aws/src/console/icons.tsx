export const GLYPHS = {
  bin: "M5 8h14v3H5zM6.5 11l1 8h9l1-8M10 14h4",
  chip: "M8 8h8v8H8zM10 4v4M14 4v4M10 16v4M14 16v4M4 10h4M4 14h4M16 10h4M16 14h4",
  bucket: "M5 7h14l-2 12H7zM5 7c0-2 14-2 14 0",
  shelf: "M6 4v16M18 4v16M6 8h12M6 13h12M6 18h12",
  network: "M12 4v5M6 15v-3h12v3M12 9v3M4 15h4v4H4zM10 15h4v4h-4zM16 15h4v4h-4z",
  database: "M12 5c4 0 6 1 6 2.200S16 9.500 12 9.500 6 8.400 6 7.200 8 5 12 5zM6 7.200V17c0 1.200 2 2.200 6 2.200s6-1 6-2.200V7.200M6 12c0 1.200 2 2.200 6 2.200s6-1 6-2.200",
  search: "M10.500 5a5.500 5.500 0 1 1 0 11 5.500 5.500 0 0 1 0-11zM14.500 14.500 20 20",
  shield: "M12 4l7 2.500V11c0 4.500-3 7-7 9-4-2-7-4.500-7-9V6.500z",
  chart: "M5 19V5M5 19h14M8 16v-4M12 16V8M16 16v-6",
  check: "M9 7h10M9 12h10M9 17h10M4 7l1 1 2-2M4 12l1 1 2-2M4 17l1 1 2-2",
  pipeline: "M4 9h4v6H4zM10 9h4v6h-4zM16 9h4v6h-4zM8 12h2M14 12h2",
  truck: "M3 7h10v9H3zM13 10h4l3 3v3h-7M6 16a2 2 0 1 0 4 0 2 2 0 0 0-4 0M14.500 16a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
  printer: "M8 9V4h8v5M8 16H5V9h14v7h-3M8 13h8v7H8z",
  camera: "M4 8h3l2-2h6l2 2h3v10H4zM9 13a3 3 0 1 0 6 0 3 3 0 0 0-6 0",
  move: "M4 12h11M11 8l4 4-4 4M19 5v14",
  money: "M12 4v16M16 7.500C15 6 9 5.500 9 9s7 2.500 7 6-6 3-7.500 1",
  health: "M4 12h4l2-5 4 10 2-5h4",
  stack: "M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4",
  people: "M9 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3.500 19c0-4 11-4 11 0M16 6a2.500 2.500 0 0 1 0 5M17 14c2 .500 3.500 2 3.500 5",
  message: "M4 6h16v10h-9l-4 4v-4H4z",
  snow: "M12 4v16M5 8l14 8M19 8 5 16",
  spark: "M12 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2z",
  home: "M5 11l7-6 7 6M7 10v9h10v-9M10.500 19v-5h3v5",
} as const;

const COLORS = {
  orange: ["#c8511b", "#ff9900"],
  green: ["#1b660f", "#6cae3e"],
  purple: ["#4d27a8", "#a166ff"],
  blue: ["#2e27ad", "#527fff"],
  red: ["#bd0816", "#ff5252"],
  pink: ["#b0084d", "#ff4f8b"],
  teal: ["#055f4e", "#56c0a7"],
} as const;

export type Glyph = keyof typeof GLYPHS;
export type ServiceColor = keyof typeof COLORS;

const markup = (glyph: Glyph, color: ServiceColor, size: number) => {
  const [from, to] = COLORS[color];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="24" height="24" rx="2" fill="url(#g)"/><path d="${GLYPHS[glyph]}" fill="none" stroke="#fff" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
};

export const serviceIconUrl = (glyph: Glyph, color: ServiceColor, size = 24) =>
  `data:image/svg+xml,${encodeURIComponent(markup(glyph, color, size))}`;

/** The colored square of a service. */
export const ServiceIcon = ({ glyph, color, size = 24 }: { glyph: Glyph; color: ServiceColor; size?: number }) => (
  <img src={serviceIconUrl(glyph, color, size)} width={size} height={size} alt="" style={{ display: "block", flex: "none" }} />
);
