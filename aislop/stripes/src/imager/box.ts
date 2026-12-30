/** A CapCode signature box. All numbers are modules, the width of the narrowest bar. */
export const PATTERNS = {
  2: [1, 1, 2, 2, 1, 1, 1],
  5: [1, 2, 2, 1, 1, 1, 1],
  7: [2, 1, 1, 2, 1, 1, 1],
  8: [2, 2, 1, 1, 1, 1, 1],
  9: [3, 1, 1, 1, 1, 1, 1],
} as const;

export type PatternType = keyof typeof PATTERNS;
export const TYPES = Object.keys(PATTERNS).map(Number) as PatternType[];

/** The box in modules and the picture asked of the scanner in pixels, always of the same proportion. */
export const SHAPES = {
  '4:1': { width: 132, height: 33, pixels: [640, 160] },
  '2:1': { width: 96, height: 48, pixels: [640, 320] },
  '4:3': { width: 96, height: 72, pixels: [640, 480] },
  '1:1': { width: 72, height: 72, pixels: [480, 480] },
} as const;

export type Shape = keyof typeof SHAPES;

export const QUIET = 7;
const PATTERN = 9;
const SEPARATOR = 1;
export const BORDER = 1;
export const MARGIN = 4;

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Box {
  /** With the quiet zones. */
  width: number;
  height: number;
  /** Everything black: the bars of both patterns and the frame. */
  black: Area[];
  /** What the frame encloses. */
  inner: Area;
}

export function captureBox(type: PatternType, shape: Shape): Box {
  const { width, height } = SHAPES[shape];
  const left = QUIET + PATTERN + SEPARATOR;
  const black: Area[] = [];
  const pattern = (from: number) => {
    let x = from;
    PATTERNS[type].forEach((wide, index) => {
      if (index % 2 === 0) black.push({ x, y: MARGIN, width: wide, height });
      x += wide;
    });
  };
  pattern(QUIET);
  pattern(left + width + SEPARATOR);
  black.push(
    { x: left, y: MARGIN, width, height: BORDER },
    { x: left, y: MARGIN + height - BORDER, width, height: BORDER },
    { x: left, y: MARGIN, width: BORDER, height },
    { x: left + width - BORDER, y: MARGIN, width: BORDER, height },
  );
  return {
    width: left * 2 + width,
    height: height + 2 * MARGIN,
    black,
    inner: { x: left + BORDER, y: MARGIN + BORDER, width: width - 2 * BORDER, height: height - 2 * BORDER },
  };
}

export const path = (areas: Area[]) => areas.map(({ x, y, width, height }) => `M${x} ${y}h${width}v${height}h-${width}z`).join('');

/** Module widths for paper in millimetres, whole printer dots at 600 dpi. */
export const PRINT_MODULES = [0.254, 0.381, 0.508, 0.762, 1.016];
