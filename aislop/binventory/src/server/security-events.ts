import { codeOf } from '../shared/codes.js';

type Event =
  | { event: 'rename' | 'promote' | 'role' | 'handover' | 'leave'; household: number; target?: number }
  | { event: 'signed-in' | 'login-added' | 'login-removed' }
  | { event: 'assistant-created' | 'assistant-revoked'; assistant: number }
  | { event: 'invite-created' | 'invite-canceled' | 'invite-used'; invite: number }
  | { event: 'person-removed'; removed: number; invite: number }
  | { event: 'pause' | 'resume' | 'restore' | 'close' | 'premium-on' | 'premium-off'; household: number }
  | { event: 'joined' | 'let-in-again'; household: number }
  | { event: 'provider-ended-access' }
  | { event: `sign-in-${'allowed' | 'forbidden' | 'set' | 'tested' | 'on' | 'off' | 'removed'}`; household: number }
  | { event: 'factory-login-opened'; thingId: string }
  | { event: 'station-paired' | 'station-key-created' | 'station-key-replaced' | 'station-revoked'; station: number };

export function securityEvent(person: number, event: Event) {
  let line = `security event=${event.event} person=${person}`;
  if ('household' in event) line += ` household=${event.household}`;
  if ('target' in event) line += ` target=${event.target}`;
  if ('removed' in event) line += ` removed=${event.removed}`;
  if ('invite' in event) line += ` invite=${event.invite}`;
  if ('station' in event) line += ` station=${event.station}`;
  if ('assistant' in event) line += ` assistant=${event.assistant}`;
  if ('thingId' in event) line += ` thing=${codeOf({ id: event.thingId, type: 'asset' })}`;
  console.info(line);
}
