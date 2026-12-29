export const seats = { bin: 1, carton: 3, melon: 7, moon: 12, crown: 18 };
export type Seat = keyof typeof seats;
export type Mood = 'full' | 'content' | 'peckish' | 'hungry' | 'asleep';
export const looks = [
  [5, 'Paws'], [10, 'Stardust'], [15, 'Twinkle'], [20, 'Fog'], [25, 'Glitter'],
] as const;

/** From how many hours of food are left, and the hour of the day. */
export function moodAt(hours: number, hour: number): Mood {
  if (hours <= 8) return 'hungry';
  if (hours <= 18) return 'peckish';
  if (hour < 6 || hour >= 23) return 'asleep';
  return hours >= 36 ? 'full' : 'content';
}

export const levelAt = (points: number) => 1 + Math.floor(Math.sqrt(points / 15));
export const pointsAt = (level: number) => 15 * (level - 1) ** 2;

export interface Cat {
  name: string;
  seat: Seat;
  mood: Mood;
  points: number;
  level: number;
  day: string;
  task: string;
  done: number;
  goal: number;
  papers?: string;
}

export type CatChange = { name: string } | { seat: Seat } | { gamification: boolean };
