export type Kind = 'sprint' | 'pick' | 'endurance';

export const KINDS: Record<Kind, string> = { sprint: 'Sprint 10', pick: 'Pick one', endurance: 'Endurance' };
export const ROUNDS = 10;
export const LIMIT = 8000;
export const PENALTY = 2000;

const WORDS = 'otter maple comet pixel lemon tiger cobalt walnut rocket pebble meadow falcon ginger marble nickel orchid pepper quartz saddle tulip velvet willow yonder zephyr acorn biscuit cactus domino ember fennel gopher harbor igloo jigsaw kettle lantern magnet noodle oyster puffin'.split(' ');

/** Different words, none of them the one to avoid. */
export function words(count: number, avoid = '', random = Math.random): string[] {
  const pool = WORDS.filter(word => word !== avoid);
  return Array.from({ length: count }, () => pool.splice(Math.floor(random() * pool.length), 1)[0]!);
}

/** Pixels per module: the bars shrink with every hit of an endurance run. */
export const scaleOf = (kind: Kind, hits: number) => kind === 'endurance' ? Math.max(0.8, 2.6 * 0.92 ** hits) : 2.2;

export interface Result {
  at: number;
  player: number;
  /** Reaction time of each hit in milliseconds. */
  times: number[];
  misses: number;
}

/** Sprint and pick: time with penalties, lower is better. Endurance: hits, more is better. */
export const total = (result: Result) => result.times.reduce((sum, time) => sum + time, 0) + result.misses * PENALTY;

export function ranked(kind: Kind, results: Result[]): Result[] {
  return [...results].sort((a, b) => kind === 'endurance' ? b.times.length - a.times.length || total(a) - total(b) : total(a) - total(b));
}

export const addBest = (kind: Kind, list: Result[], result: Result) => ranked(kind, [...list, result]).slice(0, 5);

export const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
