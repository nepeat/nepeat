import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// A short-lived, single-use marker for a graceful restart. No dialogue or raw
// voice session ID is stored. A different caller, channel or call cannot use it.
export class LiveHandoff {
  private file: string;
  constructor(guild: string, channel: string, caller: string,
              private dir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'catbot-voice')) {
    this.file = join(dir, 'live-' + [guild, channel, caller].join('-') + '.json');
  }

  save(session: string, readouts: boolean) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = this.file + '.' + process.pid;
    const digest = createHash('sha256').update(session).digest('hex');
    writeFileSync(tmp, JSON.stringify({ digest, readouts, expires: Date.now() + 120000 }), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  take(session?: string | null) {
    try {
      const raw = readFileSync(this.file, 'utf8');
      unlinkSync(this.file);
      const marker = JSON.parse(raw);
      if (session && marker.expires >= Date.now() && typeof marker.readouts === 'boolean' &&
          marker.digest === createHash('sha256').update(session).digest('hex')) {
        return { mode: 'live' as const, readouts: marker.readouts as boolean };
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('live transcript handoff unavailable');
    }
  }
}
