export interface Picture {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

export type Point = readonly [x: number, y: number];

/** One code found in a picture. */
export interface Sighting {
  code: string;
  /** What the code contains, before it is cleaned. */
  raw: string;
  gs1?: boolean;
  format: string;
  outline: Point[];
}

/**
 * How a source hands over what it read. A camera or a trigger reports one code
 * at a time; a source that reads many tags at once reports them together.
 */
export type Report = (codes: string[], frame?: Sighting[]) => void;
