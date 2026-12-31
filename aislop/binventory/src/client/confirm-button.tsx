import { ConfirmButton as SharedConfirmButton } from '@aislop/frontend/confirm-button';
import type { ComponentProps } from 'preact';
import { LEAVING } from './router.js';

export function ConfirmButton(props: ComponentProps<typeof SharedConfirmButton>) {
  return <SharedConfirmButton {...props} leavingEvent={LEAVING} />;
}
