import { isBin, type BinColor, type PathNode } from './types.js';

export type Point = readonly [number, number];
export type Quad = [Point, Point, Point, Point];
export interface Anchor {
  id: string;
  label: Quad;
}

export interface Placement {
  id: string;
  level: string;
  box: Quad;
  label?: Quad | undefined;
  left: number;
  width: number;
  stack?: number | undefined;
  code?: string | undefined;
}

export interface RackPhoto {
  photo: string;
  at: number;
  anchors: Anchor[];
  revision?: string;
}

export interface RackCorrection {
  photo: string;
  revision: string;
  boxes: Pick<Placement, 'id' | 'level' | 'box' | 'left' | 'width' | 'stack'>[];
}

export type Spot = Placement & Pick<RackPhoto, 'photo' | 'at'>;

export interface RackEvidence {
  color?: BinColor | undefined;
  labelIssue?: 'code' | 'design' | 'illegible' | undefined;
  later?: boolean | undefined;
}

export interface RackInput {
  base: string | null;
  anchors: Anchor[];
  bins: (Placement & RackEvidence & { from: string | null; lastSeenAt: number })[];
}

export const canPlace = (thing: PathNode) => isBin(thing) && !thing.drawer && !thing.compartment;
