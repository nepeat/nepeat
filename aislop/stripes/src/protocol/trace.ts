/** Records what goes over the links, and hands it out without serial numbers. */
import { hex } from './bytes.js';
import { In } from './snapi.js';
import type { HidLink } from './types.js';

export interface Line {
  /** Milliseconds since the start. */
  t: number;
  way: 'out' | 'in' | 'note';
  id?: number;
  data?: Uint8Array;
  note?: string;
}

export class Trace {
  readonly lines: Line[] = [];
  private readonly start = performance.now();

  constructor(private readonly limit = 20000) {}

  add(line: Omit<Line, 't'>): void {
    this.lines.push({ t: Math.round(performance.now() - this.start), ...line });
    if (this.lines.length > this.limit) this.lines.shift();
  }

  note(note: string): void { this.add({ way: 'note', note }); }

  wrap(link: HidLink): HidLink {
    return {
      ...link,
      send: (id, data) => {
        this.add({ way: 'out', id, data: data.slice() });
        return link.send(id, data);
      },
      onReport: listener => link.onReport((id, data) => {
        this.add({ way: 'in', id, data: data.slice() });
        listener(id, data);
      }),
    };
  }

  /** The lines with every secret replaced by x, also where it is spread over several management reports, and without the content of scans. */
  export(secrets: string[]): { t: number; way: string; id?: string; data?: string; note?: string }[] {
    const masked = new Map(this.lines.map(line => [line, line.data?.slice()]));
    const stream: { data: Uint8Array; at: number }[] = [];
    for (const line of this.lines) {
      const data = masked.get(line);
      if (!data || line.way !== 'in') continue;
      if (line.id === In.manage) for (let at = 2; at < Math.min(data.length, 2 + data[1]!); at++) stream.push({ data, at });
      if (line.id === In.scan) data.fill(0x78, 5);
      if (line.id === In.longScan) data.fill(0x78, 7);
    }
    const bytes = stream.map(({ data, at }) => String.fromCharCode(data[at]!)).join('');
    const clean = secrets.map(secret => secret.trim()).filter(secret => secret.length > 3);
    for (const secret of clean) {
      for (let from = bytes.indexOf(secret); from >= 0; from = bytes.indexOf(secret, from + 1)) {
        for (const { data, at } of stream.slice(from, from + secret.length)) data[at] = 0x78;
      }
    }
    return this.lines.map(line => {
      const data = masked.get(line);
      return {
        t: line.t, way: line.way,
        ...(line.id !== undefined && { id: `0x${line.id.toString(16).padStart(2, '0')}` }),
        ...(data && { data: hex(data) }),
        ...(line.note && { note: clean.reduce((note, secret) => note.replaceAll(secret, 'x'.repeat(secret.length)), line.note) }),
      };
    });
  }
}
