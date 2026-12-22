import type { SessionUpdate, ToolKind } from '@agentclientprotocol/sdk';

export interface Progress {
  note?: string;
  summary?: string;
  activity?: string;
}

const tools: Record<ToolKind, string> = {
  read: 'file lookup', edit: 'file edit', delete: 'file removal', move: 'file move',
  search: 'search', execute: 'command', think: 'planning step', fetch: 'fetch',
  switch_mode: 'mode change', other: 'tool call',
};

// If a helper accidentally pastes an encoded image into prose, discard that
// message at the text boundary, before truncation could chop off its signature.
export function helperText(text: string) {
  return /data:image\/|iVBORw0KGgo|\/9j\/[a-z\d+/]{8}/i.test(text) ? 'The helper omitted encoded image data.' : text;
}

// Keep each announcement short enough to interrupt comfortably.
export function shortPublicText(text?: string) {
  const prose = text?.replace(/```[\s\S]*?(?:```|$)/g, '').replace(/<\/?voice-progress>|<voice-milestone [^>]*>/g, '')
    .replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim();
  if (!prose) return;
  if (prose.length <= 220) return prose;
  return prose.match(/^.{1,219}[.!?](?=\s)/u)?.[0];
}

export function spokenProgress({ note, summary, activity }: Progress) {
  return shortPublicText(note) ?? shortPublicText(summary) ?? activity;
}

// One instance per ACP prompt. Only a subsequent tool or message establishes
// that an unlabelled public message was an interim note rather than the answer.
export class SolTurn {
  private message = '';
  // Explicitly marked public notes can be delivered even when a turn uses no tools.
  private static note = /^\s*<voice-progress>([\s\S]*?)<\/voice-progress>/;

  get text() {
    return helperText(this.message.replace(SolTurn.note, '').trimStart());
  }
  private messageId?: string | null;
  private published = false;
  private summaryPart = '';
  private summaryBuffer = '';
  private lastSummary = '';
  private oversizedSummary = false;

  private providerSummary(text: string) {
    const line = shortPublicText(helperText(text));
    if (line && line !== this.lastSummary && !/^\[?(?:redacted|encrypted|omitted)\]?[.!]?$/i.test(line)) {
      this.lastSummary = line;
      this.report?.({ summary: line });
    }
  }

  private tools = new Map<string, {name: string; status?: string}>();

  constructor(private report?: (progress: Progress) => void) {}

  private publishNote() {
    if (this.published || !this.text.trim() || this.message.trimStart().startsWith('<voice-progress>')) return;
    this.published = true;
    this.report?.({ note: this.text.trim().slice(0, 600) });
  }

  update(update: SessionUpdate) {
    if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
      if (update.messageId && this.messageId !== update.messageId) {
        this.publishNote();
        this.message = '';
        this.published = false;
      }
      this.messageId = update.messageId;
      this.message += update.content.text;
      if (!this.published && this.report && this.message.trimStart().startsWith('<voice-progress>')) {
        const note = this.message.match(SolTurn.note);
        if (note) {
          this.published = true;
          this.report({ note: helperText(note[1].trim()).slice(0, 600) });
        }
      }
      return;
    }
    if (!this.report) return;
    if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
      const index = update._meta?.['catbot/summaryIndex'];
      if (update._meta?.['catbot/summaryComplete'] === true) {
        this.providerSummary(update.content.text);
        this.summaryBuffer = '';
      } else if (typeof index === 'number' && update.messageId) {
        const part = update.messageId + ':' + index;
        if (part !== this.summaryPart) {
          this.summaryPart = part;
          this.summaryBuffer = '';
          this.oversizedSummary = false;
        }
        this.summaryBuffer += update.content.text;
        const sentences = this.summaryBuffer.split(/(?<=[.!?])\s+|\n\n/u);
        this.summaryBuffer = sentences.pop() ?? '';
        for (const sentence of sentences) {
          if (!this.oversizedSummary) this.providerSummary(sentence);
          this.oversizedSummary = false;
        }
        if (this.summaryBuffer.length > 8192) {
          this.oversizedSummary = true;
          this.summaryBuffer = this.summaryBuffer.slice(-1);
        }
      }
      return;
    }
    if (update.sessionUpdate === 'plan') {
      const step = update.entries.find(entry => entry.status === 'in_progress');
      if (step) this.report({ activity: 'Here’s my current plan step. ' + helperText(step.content).slice(0, 160) });
      return;
    }
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
    const previous = this.tools.get(update.toolCallId);
    const name = update.kind ? tools[update.kind] : previous?.name ?? 'tool call';
    const status = update.status ?? previous?.status;
    if (previous?.status === status && previous?.name === name) return;
    this.tools.set(update.toolCallId, {name, status});
    if (!status) return;
    this.publishNote();
    const activity = {
      pending: 'I’m waiting to start the ' + name + '.',
      in_progress: 'I’m working on the ' + name + '.',
      completed: 'I’ve finished the ' + name + '.',
      failed: 'I hit an error during the ' + name + '.',
    }[status];
    this.report({ activity });
  }
}
