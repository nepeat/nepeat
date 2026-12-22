import { createHash } from 'node:crypto';
import type { Snapshot, Watches } from './watches.js';
import type { CallTranscript } from './channel-transcript.js';
import type { voice } from '@livekit/agents';

// The child's hook selects a fixed public sentence. Prompts, commentary and
// tool results cannot become a milestone's text, even if a marker is quoted.
const milestones = new Map([
  ['plan-ready', 'I have a plan for the requested work.'],
  ['implementation-ready', 'I finished the implementation and am ready to verify it.'],
  ['checks-passed', 'The checks I ran passed.'],
  ['needs-input', 'I need caller input to continue.'],
  ['complete', 'I finished the requested work.'],
]);

export function milestoneInstructions(operation: string) {
  return ' To intentionally share a milestone in this call’s Discord transcript, send a standalone public assistant ' +
    'message consisting of <voice-milestone ' + operation + ' CODE>. Replace CODE with one of ' +
    [...milestones.keys()].join(', ') + ' only when it accurately describes your progress. Each code can be shared once.';
}

export interface Milestone { id: string; project: string; text: string; time: number }

export class CallProjects {
  private operations = new Set<string>();
  private observed = new Set<string>();
  private pending = new Map<string, Milestone>();
  private reading?: { event: Milestone; handle: voice.SpeechHandle };
  private closed = false;
  constructor(private store: Watches, private transcript: CallTranscript) {
    transcript.signal.addEventListener('abort', () => this.close(), { once: true });
  }

  requestReceipt(operation: string) {
    if (this.closed || this.transcript.signal.aborted || this.operations.size >= 128) return;
    try {
      this.store.requestLaunchReceipt(operation);
      this.operations.add(operation);
    } catch { console.warn('could not register a public project launch'); }
  }

  poll(live: Snapshot[]) {
    if (this.closed || this.transcript.signal.aborted) return;
    const bySession = new Map(live.map(row => [row.id, row.digest]));
    let index = 0;
    for (const operation of [...this.operations].flatMap(id => this.store.launches(id))) {
      index++;
      const receipt = this.store.launchReceipt(operation);
      if (!receipt?.session) continue;
      const digest = bySession.get(receipt.session);
      if (!digest) continue;
      for (const [code, text] of milestones) {
        const marker = '<voice-milestone ' + operation + ' ' + code + '>';
        if (createHash('sha256').update(marker).digest('hex') !== digest) continue;
        const id = receipt.session + '/' + operation + '/' + code;
        if (this.observed.has(id)) continue;
        this.observed.add(id);
        const event = { id, project: receipt.title || 'Project ' + index, text, time: Date.now() };
        this.transcript.milestone(event);
        if (this.transcript.readouts && !this.transcript.signal.aborted) this.pending.set(receipt.session, event);
      }
    }
  }

  speakIfIdle(idle: boolean, speak: (line: string) => voice.SpeechHandle) {
    if (!idle || this.reading || this.closed || this.transcript.signal.aborted) return;
    const first = this.pending.entries().next();
    if (first.done) return;
    const [session, event] = first.value;
    this.pending.delete(session);
    const handle = speak(event.project + '. ' + event.text);
    this.reading = { event, handle };
    handle.addDoneCallback(() => { if (this.reading?.event.id === event.id) this.reading = undefined; });
  }

  isReadout(itemId: string) {
    // LiveKit adds a committed message to its handle before emitting
    // ConversationItemAdded. An ordinary reply with identical words is distinct.
    return this.reading?.handle.chatItems.some(item => item.id === itemId) ?? false;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.reading?.handle.interrupt();
    try {
      for (const operation of this.operations) this.store.forgetLaunch(operation);
    } catch { console.warn('could not remove expired project receipts'); }
    this.operations.clear();
    this.pending.clear();
  }
}
