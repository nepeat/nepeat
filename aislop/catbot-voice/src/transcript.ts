import { randomUUID } from 'node:crypto';
import { mkdir, open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';

export class Transcript {
  private pending = Promise.resolve();
  private closed = false;

  private constructor(private file: FileHandle) {}

  static async open(directory: string) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const name = new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.jsonl';
    return new Transcript(await open(join(directory, name), 'ax', 0o600));
  }

  record(source: 'caller' | 'voice' | 'sol_request' | 'sol_context' | 'sol_progress' | 'sol_reply' | 'sol_steer' | 'sol_error',
         text: string, id?: string | null, interrupted?: boolean) {
    if (this.closed || !text.trim()) return;
    const row = { time: new Date().toISOString(), source, text, id, interrupted };
    this.pending = this.pending.then(() => this.file.appendFile(JSON.stringify(row) + '\n'))
      .catch(() => { console.error('could not append to local voice transcript'); });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.pending;
    await this.file.close();
  }
}
