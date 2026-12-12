import { randomUUID } from 'node:crypto';
import type { SpokenRoute } from './watches.js';
import { once } from 'node:events';
import type { llm } from '@livekit/agents';
import { realtime } from '@livekit/agents-plugin-openai';

export interface StillGrant { request: string; signal: AbortSignal }

const prefix = /^cat\s?bot[,\s]+share one image with open\s?ai\b[\s,.:;!?–—-]+(\S[\s\S]*)$/i;
const itemPrefix = 'cbimg_';

export class StillRealtimeSession extends realtime.RealtimeSession {
  captureRoute?: () => SpokenRoute;
  private routes = new Map<string, SpokenRoute>();

  routeFor(callId: string) {
    const items = this.chatCtx.items;
    const call = items.findIndex(item => item.type === 'function_call' && item.callId === callId);
    if (call < 0) return;
    const caller = items.slice(0, call).reverse().find(item => item.type === 'message' && item.role === 'user');
    return caller && this.routes.get(caller.id);
  }

  private caller?: { id: string; controller: AbortController; request?: string; claimed?: boolean };

  constructor(model: realtime.RealtimeModel, options?: llm.RealtimeSessionOptions) {
    super(model, options);
    // 1.11.0 emits this before caching the server item or logging a provider
    // error. Keep an ID/label in the SDK's reconnect context, never replay pixels.
    this.on('openai_server_event_received', (event: realtime.ServerEvent) => {
      if ((event.type === 'conversation.item.added' || event.type === 'conversation.item.created') &&
          event.item.id?.startsWith(itemPrefix) && event.item.type === 'message' && event.item.role === 'user') {
        event.item.content = [{ type: 'input_text', text: 'Caller-authorized helper still.' }];
      }
      if (event.type === 'error' && event.error.event_id?.startsWith(itemPrefix)) {
        event.error.message = 'Helper image operation failed.';
      }
    });
  }

  protected override resetInputTurnState() {
    this.caller?.controller.abort();
    this.caller = undefined;
    super.resetInputTurnState();
  }

  protected override handleInputAudioBufferSpeechStarted(event: realtime.InputAudioBufferSpeechStartedEvent) {
    this.caller?.controller.abort();
    if (this.captureRoute) {
      if (this.routes.size >= 32) this.routes.delete(this.routes.keys().next().value!);
      this.routes.set(event.item_id, this.captureRoute());
    }
    this.caller = { id: event.item_id, controller: new AbortController() };
    super.handleInputAudioBufferSpeechStarted(event);
  }

  protected override handleConversationItemInputAudioTranscriptionCompleted(event: realtime.ConversationItemInputAudioTranscriptionCompletedEvent) {
    if (this.caller?.id === event.item_id && (!event.status || event.status === 'completed')) {
      this.caller.request = event.transcript.trim().match(prefix)?.[1] ?? '';
      this.emit('catbot_final_transcript');
    }
    super.handleConversationItemInputAudioTranscriptionCompleted(event);
  }

  async claimStill(callId: string, signal: AbortSignal): Promise<StillGrant | undefined> {
    const caller = this.caller;
    if (!caller || caller.claimed || signal.aborted) return;
    const items = this.chatCtx.items;
    const call = items.findIndex(item => item.type === 'function_call' && item.callId === callId && item.name === 'ask_sol');
    if (call < 0) return;
    const user = items.slice(0, call).reverse().find(item => item.type === 'message' && item.role === 'user');
    if (user?.id !== caller.id) return;
    caller.claimed = true;
    const lifetime = AbortSignal.any([caller.controller.signal, signal, AbortSignal.timeout(120_000)]);
    if (caller.request === undefined) {
      // Transcription and tool generation race on the same socket.
      await once(this, 'catbot_final_transcript', { signal: AbortSignal.any([lifetime, AbortSignal.timeout(1500)]) })
        .catch(() => {});
    }
    if (caller.request && !lifetime.aborted) return { request: caller.request, signal: lifetime };
  }

  async deliverStill(image: Buffer, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const suffix = randomUUID().replaceAll('-', '').slice(0, 24);
    const id = itemPrefix + suffix;
    const createId = itemPrefix + 'c' + suffix;
    const item: realtime.UserItemCreate = {
      id, type: 'message', role: 'user',
      content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,' + image.toString('base64') }],
    };
    const remove = () => {
      // 1.11.0 retains unsent event objects across socket replacement. Revoke
      // their payload synchronously, even if create is still waiting to go out.
      item.content = [{ type: 'input_text', text: 'Expired helper still.' }];
      this.sendEvent({ type: 'conversation.item.delete', item_id: id, event_id: itemPrefix + 'd' + suffix });
    };
    signal.addEventListener('abort', remove, { once: true });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
    type Outcome = 'accepted' | 'rejected' | 'unknown';
    const outcome = await new Promise<Outcome>(resolve => {
      const finish = (result: Outcome) => {
        this.off('openai_server_event_received', ack);
        deadline.removeEventListener('abort', expired);
        resolve(result);
      };
      const expired = () => finish('unknown');
      const ack = (event: realtime.ServerEvent) => {
        if ((event.type === 'conversation.item.added' || event.type === 'conversation.item.created') &&
            event.item.id === id && event.item.type === 'message' && event.item.role === 'user') finish('accepted');
        if (event.type === 'error' && event.error.event_id === createId) finish('rejected');
      };
      this.on('openai_server_event_received', ack);
      deadline.addEventListener('abort', expired, { once: true });
      this.sendEvent({ type: 'conversation.item.create', event_id: createId, item });
    });
    if (outcome !== 'unknown') item.content = [];
    if (outcome !== 'accepted' && !signal.aborted) {
      signal.removeEventListener('abort', remove);
      if (outcome === 'unknown') remove();
    }
    return outcome === 'accepted' && !signal.aborted;
  }
}
