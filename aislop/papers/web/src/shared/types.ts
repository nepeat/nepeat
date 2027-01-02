export type Day = string;
export type Money = string;
export type Field = 'title' | 'sender' | 'number' | 'recipient' | 'tracking' | 'event' | 'message' | 'kind' | 'summary' | 'maker' | 'model' | 'date' | 'due' | 'ends' | 'amount' | 'gross';
export type Key = Field | `line:${string}`;
export interface Place {
  page: number;
  box: [number, number, number, number];
}
export interface Choice {
  value: string;
  place: Place | null;
}
export interface Value {
  state: 'found' | 'none' | 'missing';
  value: string | null;
  sure: number;
  unsure: boolean;
  corrected: boolean;
  place: Place | null;
  choices: Choice[];
}
export interface Link {
  name: string;
  tag: string;
  path: string[];
  model?: string;
}
export interface Card {
  id: string;
  title: string;
  kind: string;
  sender?: string;
  number?: string;
  recipient?: string;
  tracking?: string;
  event?: string;
  message?: string;
  maker?: string;
  model?: string;
  summary?: string;
  date: Day | null;
  /** The day it was uploaded, only without a `date`. */
  added?: Day;
  /** The day its email was sent, only without a `date`. It goes before `added`. */
  emailed?: Day;
  due?: Day;
  ends?: Day;
  amount?: Money;
  gross?: Money;
  estimate?: { usd: number; rate: number; day: Day };
  unsure: Key[];
  pages: number;
  ready: number;
  digital?: string;
  digitalPages?: number;
  plain: boolean;
  thing?: Link;
  original?: Link;
  editions?: { id: string; name: string; pages: number }[];
  short?: string;
}
export interface Catalog {
  admin?: boolean;
  /** Bills and receipts can be sent to inventory. */
  inventory?: boolean;
  purgeEnabled?: boolean;
  profile?: string;
  today: Day;
  papers: Card[];
  queue: { id: string; key: Key }[];
  unseen: boolean;
  through: string;
}
export interface Admin {
  profile?: string;
  services: Record<string, boolean>;
  queue: { waiting: number; running: number; givenUp: number; oldest: number | null };
  failed: { id: string; stage: string; retrying: boolean; photos?: number; age?: number; state?: 'waiting' | 'running' | 'retrying' | 'failed' }[];
  budget: {
    month: string;
    limit: number;
    used: number;
    held: number;
    refused: number;
    days: { date: Day; tag: number; search: number; sonnet: number; held: number; refused: number }[];
  };
  papers: {
    count: number;
    pages: number;
    bytes: number;
    unknownBytes: number;
    kind: Record<string, number>;
    year: Record<string, number>;
    source: Record<string, number>;
    questions: Record<string, number>;
    accuracy: { by: string; field: string; right: number; corrected: number }[];
  };
  people: {
    email: string;
    admin: boolean;
    sessions: { id: string; start: string; expires: string; current: boolean }[];
    connections: { id: string; name: string; used: string }[];
  }[];
  refused: number;
}
export type AdminJob = ({ action: 'retry' | 'retryPhotos'; id: string } | { action: 'read' | 'tag'; id?: string }) & { expected?: number };
export interface AdminEstimate { count: number; usd: number }
export interface AdminEnd { action: 'session' | 'connection'; id: string }
export interface Line {
  key: `line:${string}`;
  kind: 'item' | 'discount' | 'shipping' | 'tax' | 'fee' | 'subtotal' | 'payment';
  name: string;
  quantity?: string;
  amount: Value;
}
export interface PayRow {
  group: 'earnings' | 'statutory' | 'other' | 'benefits' | 'payments';
  name: string;
  hours?: string;
  rate?: string;
  current?: Money;
  ytd?: Money;
}
export interface Reread {
  state: 'running' | 'done' | 'failed';
  used: boolean;
  day: Day;
  error?: string;
  changes?: string[];
}
export interface Paper extends Card {
  revision: string;
  description?: string;
  fields: Partial<Record<Field, Value>>;
  reread?: Reread;
  photos?: number[];
  joined?: boolean;
  photoPages?: number[];
  lines?: Line[];
  paystub?: { start?: Day; end?: Day; rows: PayRow[]; failed: string[]; adp: boolean };
  chapters?: { name: string; page: number }[];
  sources?: { id: string; name: string }[];
  /** The connection that it came in through first. */
  through?: string;
}
export interface Revision { id: string; revision: string }
export type Version =
  | { action: 'compare'; digital: string; replace?: string }
  | { action: 'join'; digital: string; token: string; anyway: boolean; replace?: string }
  | { action: 'remove'; digital: string; revision: string };
export interface Comparison {
  paper: Paper;
  digital: Paper;
  differences: string[];
  token: string;
}
export interface SourcePage { id: string; page: number }
export type Arrange =
  | { action: 'split'; paper: Revision; starts: number[]; keep: number }
  | { action: 'join'; papers: [Revision, Revision]; order: SourcePage[] }
  | { action: 'delete' | 'restore'; paper: Revision };
export interface Arranged extends Changed { papers: Card[] }
export interface Deleted extends Revision {
  title: string;
  pages: number;
  deleted: Day;
  expires: Day;
}
export interface Removals {
  pending: number;
  failed: string[];
  files: number;
  fileError: boolean;
}
export interface Hit {
  id: string;
  inDescription?: boolean;
  off?: string;
  passages: { page: number; text: string; places: Place[] }[];
  lines: { name: string; amount: Money }[];
}
export interface Results {
  understood: string;
  words: string[];
  found: Hit[];
  /** The papers that match after those in `found`, best first, when there are more than 100. */
  rest?: string[];
  almost: Hit[];
}
export type Change = { revision: string } & (
  | { action: 'describe'; description: string }
  | { action: 'correct'; key: Key; value: string | null; place: Place | null }
  | { action: 'skip' }
);
export interface Changed { undo: string }
export interface Seen { through: string }
export interface Query { q: string }
export interface Upload {
  job: string;
  joined?: boolean;
  state: 'waiting' | 'reading' | 'done' | 'failed';
  papers: (Card & { matches?: string[]; alreadyHere?: boolean })[];
  error?: string;
}
/** From `/auth/connections`. The times are ISO 8601. */
export interface Connection { id: string; name: string; made: string; used: string }
/** What became of a paper in inventory. `url` opens it there: what waits, or the order it was paired with. */
export interface Inventory {
  state: 'none' | 'waiting' | 'paired' | 'dismissed';
  order?: number;
  url?: string;
}
/** `households` when the person has several and none was chosen. */
export interface Failure { error: string; households?: { id: number; name: string }[] }

/** For each page its width by its height and, if asked for, its text and what Sonnet read on it. Null for one that is not read yet. */
export type Pages = ({ ratio: number; lines?: string[]; sonnet?: string } | null)[];
