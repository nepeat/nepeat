import { useRef } from 'preact/hooks';

interface FilterProps {
  label: string;
  placeholder: string;
  value: string;
  onChange: (text: string) => void;
}

/** Leaves only what matches on the page while someone types. */
export function FilterField({ label, placeholder, value, onChange }: FilterProps) {
  const field = useRef<HTMLInputElement>(null);
  return (
    <div class="place-filter">
      <input
        ref={field}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        autocomplete="off"
        spellcheck={false}
        onInput={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            onChange('');
          }
        }}
      />
      {value && (
        <button type="button" onClick={() => {
          onChange('');
          field.current?.focus();
        }}>
          Clear
        </button>
      )}
    </div>
  );
}
