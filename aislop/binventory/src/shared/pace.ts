export interface Pace {
  things: number;
  seconds: number;
  perHour: number | null;
  medianSeconds: number | null;
  labelsPrinted: number | null;
}

export interface PaceSession extends Pace {
  start: string;
  end: string;
}

export interface PaceReport {
  timeZone: string;
  day: string;
  daily: Pace;
  all: Pace;
  active: boolean;
  latest: PaceSession | null;
  best: PaceSession | null;
  recent: PaceSession[];
}
