import type { ComponentChildren } from 'preact';

export function Gamification({ class: look, checked, disabled, onChange, children }: {
  class: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
  children?: ComponentChildren;
}) {
  return <label class={look}>
    <input type="checkbox" aria-label="Gamification" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    {children !== undefined ? <span>Gamification{children}</span> : 'Gamification'}
  </label>;
}
