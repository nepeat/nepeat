import type { ComponentProps } from 'preact';
import { Notice } from '@aislop/frontend/parts';

/** Something went wrong, with what can be done about it at the right. */
export function Fault({ class: more = '', ...rest }: Omit<ComponentProps<typeof Notice>, 'tone'>) {
  return <Notice tone="bad" class={`fault flex items-center justify-between gap-4 print:hidden ${more}`} {...rest} />;
}

/** As many columns as have room. */
export const columns = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] items-start gap-4';

/** A search field and what narrows it down. */
export const filters = 'flex flex-wrap items-center gap-2 [&>input]:flex-[1_1_14rem] [&>select]:flex-[1_1_9rem]';
