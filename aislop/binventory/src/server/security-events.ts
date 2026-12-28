import { codeOf } from '../shared/codes.js';

type Event =
  | { event: 'signed-in' | 'login-added' | 'login-removed' }
  | { event: 'assistant-created' | 'assistant-revoked'; assistant: number }
  | { event: 'invite-created' | 'invite-canceled' | 'invite-used'; invite: number }
  | { event: 'person-removed'; removed: number; invite: number }
  | { event: 'factory-login-opened'; thingId: string }
  | { event: 'station-paired' | 'station-key-created' | 'station-key-replaced' | 'station-revoked'; station: number };

export function securityEvent(person: number, event: Event) {
  let line = `security event=${event.event} person=${person}`;
  if ('removed' in event) line += ` removed=${event.removed}`;
  if ('invite' in event) line += ` invite=${event.invite}`;
  if ('station' in event) line += ` station=${event.station}`;
  if ('assistant' in event) line += ` assistant=${event.assistant}`;
  if ('thingId' in event) line += ` thing=${codeOf({ id: event.thingId, type: 'asset' })}`;
  console.info(line);
}
