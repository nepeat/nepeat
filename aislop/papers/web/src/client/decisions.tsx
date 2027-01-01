import { useRedaction } from './cover.js';
import type { ComponentChildren, RefObject } from 'preact';
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Change, Choice, Key, Paper, Value } from '../shared/types.js';
import { Icon } from './icons.js';
import { currencyDigits, isAmount, isDate, label, lastDay, monthName, pageCount, paperKinds, shown, valueOf } from './rules.js';
import { Focus } from './pages.js';
import { DOUBLE_TAP, Dialog, answers, fields, isEnter, outlined, scroll, still } from './ui.js';
import { Viewer } from './viewer.js';

export interface Decisions {
  save: (doc: Paper, change: Change, message: string) => void;
  busy: boolean;
  /** Changes when a decision was saved and is on the screen. An editor stays open until then, also after an error. */
  done?: { id: string; field: Key };
}

export function useEditing<T extends Key | 'off'>(doc: Pick<Paper, 'id'>, { done }: Decisions) {
  const [active, setActive] = useState<T>();
  useLayoutEffect(() => {
    if (done?.id === doc.id && done.field === (active === 'off' ? 'amount' : active)) setActive(undefined);
  }, [done]);
  return [active, setActive] as const;
}

export function useFieldEditor<T extends Key | 'off'>(doc: Paper, decisions: Decisions) {
  const [active, setActive] = useEditing<T>(doc, decisions);
  const restore = useRef<T | undefined>(undefined);
  function escape(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || e.target instanceof HTMLSelectElement) return;
    e.preventDefault();
    e.stopPropagation();
    if (decisions.busy) return;
    restore.current = active;
    setActive(undefined);
  }
  const toggle = (field: T) => ({
    'aria-expanded': active === field,
    ref: (button: HTMLButtonElement | null) => {
      if (button && restore.current === field) {
        restore.current = undefined;
        button.focus();
      }
    },
    onClick: () => setActive(active === field ? undefined : field),
    onKeyDown: active === field ? escape : undefined,
  });
  return { active, toggle, escape };
}

export function editor(doc: Paper, field: Key, decisions: Decisions) {
  const choose = (choice: Choice | null, revision = doc.revision) => decisions.save(doc, {
    action: 'correct', revision, key: field, value: choice?.value ?? null, place: choice?.place ?? null,
  }, field === 'message' ? 'Message updated' : shown(field, choice?.value ?? null));
  return { field, doc, choose, value: valueOf(doc, field), busy: decisions.busy };
}

type Edit = ReturnType<typeof editor>;

export function useDraftSave(doc: Paper, base: { revision: string; value: string } | undefined, field: Key | 'description', busy: boolean,
  send: (text: string, revision: string) => void) {
  const [attempt, setAttempt] = useState<{ text: string; sent?: string }>();
  const saved = field === 'description' ? doc.description ?? '' : valueOf(doc, field)?.value ?? '';
  const changed = base && base.revision !== doc.revision && base.value !== saved;
  function submit(text: string, revision: string) {
    setAttempt({ text, sent: revision });
    send(text, revision);
  }
  function save(text: string) {
    if (busy) return;
    if (changed && text !== saved) setAttempt({ text });
    else submit(text, doc.revision);
  }
  const cancel = () => setAttempt(undefined);
  const compare = changed && attempt && (!attempt.sent || !busy) && attempt.sent !== doc.revision && attempt.text !== saved &&
    <Conflict key={attempt.sent} field={field} saved={saved} draft={attempt.text} revision={doc.revision}
      busy={busy} close={cancel} replace={revision => submit(attempt.text, revision)} />;
  return { save, compare, cancel };
}

function Conflict({ field, saved, draft, revision, busy, close, replace }: {
  field: Key | 'description'; saved: string; draft: string; revision: string; busy: boolean;
  close: () => void; replace: (revision: string) => void;
}) {
  const { hide } = useRedaction();
  const [seen] = useState({ saved, revision });
  const name = field === 'description' ? 'Description' : label(field);
  const display = (text: string) => text ? hide(field === 'description' ? text : shown(field, text)) : <i>Empty</i>;
  return <Dialog title={`${name} changed`} look={`${still} w-[min(30rem,100%-2rem)]`} close={close}>
    <dl class={`${scroll} grid gap-2 [&>dt]:font-condensed [&>dt]:font-semibold [&>dd]:rounded-md [&>dd]:bg-fill [&>dd]:p-3 [&>dd]:whitespace-pre-wrap`}>
      <dt>Saved now</dt><dd>{display(seen.saved)}</dd>
      <dt>Your draft</dt><dd>{display(draft)}</dd>
    </dl>
    <div class={`${answers} justify-end`}>
      <button class={outlined} onClick={close}>Keep saved</button>
      <button class="primary" disabled={busy} onClick={() => replace(seen.revision)}>Use draft</button>
    </div>
  </Dialog>;
}

const unread: Value = { state: 'missing', value: null, sure: 0, unsure: true, corrected: false, place: null, choices: [] };

/** Whether this value has only just taken the place of another one, so that a tap was still meant for that. */
function useJustChanged(value: string | null | undefined) {
  const last = useRef({ value, at: -Infinity });
  useLayoutEffect(() => {
    if (last.current.value !== value) last.current = { value, at: performance.now() };
  }, [value]);
  return () => performance.now() - last.current.at <= DOUBLE_TAP;
}

const part = 'min-h-touch min-w-0 rounded-md border-[1.5px] border-line bg-surface py-2 pl-2 font-condensed text-lg leading-tight font-medium text-inherit';
const submit = 'primary flex-none whitespace-nowrap';

interface ReviewEdit {
  start: () => void;
  cancel: () => void;
  button: RefObject<HTMLButtonElement | null>;
}

function Save({ review, busy, invalid, save }: { review?: ReviewEdit; busy: boolean; invalid?: boolean; save?: () => void }) {
  if (!review) return <button class={`${submit} @max-[21rem]:col-span-full`} disabled={busy || invalid} onClick={save}>Save</button>;
  return <div class="decide col-span-full grid grid-cols-[auto_1fr] gap-2">
    <button type="button" disabled={busy} onClick={review.cancel}>Cancel</button>
    <button class={`primary ${yes}`} ref={review.button} disabled={busy || invalid} onClick={save}>Save</button>
  </div>;
}

function DateInput({ edit, draft, change, save, review }: { edit: Edit; draft?: Paper; change: () => void; save: (text: string) => void; review?: ReviewEdit }) {
  const [y, m, d] = valueOf(draft ?? edit.doc, edit.field)?.value?.split('-') ?? [];
  const [year, setYear] = useState(y ?? '');
  const [month, setMonth] = useState(m ?? '');
  const [day, setDay] = useState(d ?? '');
  const yearInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (draft && !y) yearInput.current?.focus(); }, []);
  const days = month && year.length === 4 ? Number(lastDay(`${year}-${month}`).slice(8)) : 31;
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0'));
  return <div class="@container"><form class={`${fields} writing date-input grid grid-cols-[4.6rem_minmax(6rem,1fr)_4rem_auto] @max-[21rem]:grid-cols-[4.6rem_minmax(0,1fr)_4rem]`} data-draft={!!draft || undefined} onInput={change} onSubmit={e => {
    e.preventDefault();
    if (!edit.busy && Number(day) <= days) save([year, month, day].filter(Boolean).join('-'));
  }}>
    <input class={part} ref={yearInput} aria-label="Year" placeholder="Year" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={year}
      onFocus={e => e.currentTarget.select()} onInput={e => setYear(e.currentTarget.value.replace(/\D/g, ''))} />
    <select class={`${part} pr-6`} aria-label="Month" value={month} onChange={e => {
      setMonth(e.currentTarget.value);
      if (!e.currentTarget.value) setDay('');
    }}>
      <option value="">Month</option>
      {numbers(12).map(n => <option key={n} value={n}>{monthName(`2000-${n}`)}</option>)}
    </select>
    <select class={`${part} pr-6`} aria-label="Day" disabled={!month} value={day} onChange={e => setDay(e.currentTarget.value)}>
      <option value="">Day</option>
      {numbers(Math.max(days, Number(day))).map(n => <option key={n} value={n} disabled={Number(n) > days}>{Number(n)}</option>)}
    </select>
    <Save review={review} busy={edit.busy} invalid={Number(day) > days} />
  </form></div>;
}

export function Answers({ edit, confirm = true, write = false, review }: { edit: Edit; confirm?: boolean; write?: boolean; review?: ReviewEdit }) {
  const { hide, match } = useRedaction();
  const { field, doc, choose, value, busy } = edit;
  const justChanged = useJustChanged(value?.value);
  const pick = (choice: Choice | null) => { if (!justChanged()) choose(choice); };
  const [writing, setWriting] = useState(write);
  const [draft, setDraft] = useState(write ? doc : undefined);
  const missing = !confirm && (!value || value.state === 'missing');
  const editing = writing || missing || !!draft;
  const before = valueOf(draft ?? doc, field);
  const original = before?.value;
  const suggestion = !confirm && before?.unsure && !before.corrected && value && !value.corrected &&
    draft?.reread?.state !== 'done' && doc.reread?.state === 'done';
  const base = draft && !suggestion ? { revision: draft.revision, value: original ?? '' } : undefined;
  const guard = useDraftSave(doc, base, field, busy, (value, revision) => choose({ value, place: null }, revision));
  const change = () => {
    if (!draft) setDraft(doc);
    review?.start();
    guard.cancel();
  };
  const [text, setText] = useState<string>();
  const controls = draft ? review : undefined;
  const [revealed, reveal] = useState(false);
  const protectedValue = !!(match && original && (match(original).length || match(shown(field, original)).length));
  const covered = protectedValue && !revealed;
  const kindsId = useId();
  const input = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const options = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const group = options.current;
    if (!editing && group?.closest('.paper')) group.scrollIntoView({ block: 'nearest' });
  }, [field, editing]);
  const currency = isAmount(field) ? (value?.value || doc.amount || doc.gross || value?.choices[0]?.value || 'USD').slice(0, 3) : '';
  const [code, setCode] = useState(currency);
  useLayoutEffect(() => {
    if (!editing || covered || isDate(field)) return;
    const node = message.current ?? input.current!;
    if (writing) {
      node.focus();
      node.select();
    }
    const keepVisible = () => {
      if (node !== document.activeElement || innerHeight >= 420) return;
      const panel = node.closest('.fix');
      const target = panel && panel.clientHeight + 80 < innerHeight ? panel : node;
      target.scrollIntoView({ block: 'center' });
    };
    keepVisible();
    window.addEventListener('resize', keepVisible);
    return () => window.removeEventListener('resize', keepVisible);
  }, [writing, editing, field, covered]);
  function changeSign() {
    const node = input.current!;
    const { value, selectionStart, selectionEnd, selectionDirection } = node;
    const shift = value.startsWith('-') ? -1 : 1;
    node.value = shift < 0 ? value.slice(1) : `-${value}`;
    setText(node.value);
    change();
    node.focus();
    node.setSelectionRange(Math.max(0, selectionStart! + shift), Math.max(0, selectionEnd! + shift), selectionDirection!);
  }
  const save = () => {
    if (busy) return;
    const node = message.current ?? input.current!;
    const wrong = [...node.parentElement!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')].find(field => !field.checkValidity());
    if (wrong) return void wrong.reportValidity();
    const raw = currency ? node.value.trim().replaceAll(',', '') : node.value.trim();
    if (!raw) return;
    if (!code) return guard.save(raw);
    const digits = currencyDigits(code);
    const [units, fraction = ''] = raw.split('.');
    if (fraction.length > digits) {
      node.setCustomValidity(`Use at most ${digits} decimal places for ${code}.`);
      node.reportValidity();
      return;
    }
    guard.save(`${code}${units}${digits ? '.' + fraction.padEnd(digits, '0') : ''}`);
  };
  if (editing && covered) return <div class={`${answers} writing`} data-draft={!!draft || undefined}>
    <button class={`${outlined} flex-none whitespace-nowrap`} onClick={() => reveal(true)}>Show original to edit</button>
    {controls && <button onClick={controls.cancel}>Cancel</button>}
  </div>;
  const choices = value?.choices.filter((c, i, all) => c.value !== value.value && all.findIndex(one => one.value === c.value) === i);
  if (isDate(field) && value?.unsure && value.value?.length === 10) {
    const month = value.value.slice(0, 7);
    if (!choices?.some(c => c.value === month)) choices?.unshift({ value: month, place: value.place });
  }
  const nullable = isDate(field) || ['number', 'message', 'tracking', 'event', 'recipient'].includes(field) || doc.kind === 'Postcard' && field === 'sender';
  return <>
    {(!editing || missing && (!!choices?.length || nullable)) && <div ref={options} class={`${answers} scroll-my-4`} role="group" aria-label={label(field, doc.kind)}>
      {!editing && confirm && value?.value && <button class="main" disabled={busy} onClick={() => pick({ value: value.value!, place: value.place })}><Icon name="check" />Yes</button>}
      {choices?.map(choice =>
        <button disabled={busy} key={choice.value} class={confirm ? '' : 'on-surface'} onClick={() => pick(choice)}>{hide(shown(field, choice.value))}</button>)}
      {nullable && <button disabled={busy} class={confirm ? '' : 'on-surface'} onClick={() => pick(null)}>{shown(field, null)}</button>}
      {!editing && <button class={outlined} disabled={busy} onClick={() => { setWriting(true); change(); }}><Icon name="edit" />Other</button>}
    </div>}
    {editing && isDate(field) && <DateInput edit={edit} save={guard.save} review={controls} draft={draft} change={change} />}
    {editing && !isDate(field) && <div class={`${fields} writing ${controls ? 'grid grid-cols-[1fr] has-[.currency]:grid-cols-[4.5rem_minmax(0,1fr)_2.75rem]' : 'flex flex-nowrap'} ${field === 'message' ? 'flex-col' : ''}`} data-draft={!!draft || undefined} onInput={change}>
      {currency && <input class="currency min-w-0 flex-[0_0_4.5rem]" aria-label="Currency" required pattern="[A-Z]{3}" maxLength={3} value={code} disabled={field.startsWith('line:')}
        onInput={e => { input.current?.setCustomValidity(''); setCode(e.currentTarget.value.toUpperCase()); }} />}
      {field === 'message' ? <textarea class="w-full resize-y rounded-md border-[1.5px] border-line bg-surface p-3 text-inherit [font:inherit]" ref={message} rows={5} required aria-label="Message" value={text ?? original ?? ''} onInput={e => setText(e.currentTarget.value)} /> :
      <input class="min-w-0" ref={input} required type="text" inputMode={currency ? 'decimal' : undefined} list={field === 'kind' ? kindsId : undefined}
        pattern={currency ? '-?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)([.][0-9]{1,3})?' : undefined} aria-label={label(field, doc.kind)}
        value={text ?? original?.slice(currency.length) ?? ''}
        onInput={e => { setText(e.currentTarget.value); e.currentTarget.setCustomValidity(''); }}
        onKeyDown={e => { if (isEnter(e)) { e.preventDefault(); e.stopPropagation(); save(); } }} />}
      {field === 'kind' && <datalist id={kindsId}>{paperKinds.map(kind => !match?.(kind).length && <option key={kind} value={kind} />)}</datalist>}
      {currency && <button class="w-touch flex-none p-0! text-[1.4rem] whitespace-nowrap" aria-label="Change sign" onPointerDown={e => e.preventDefault()} onClick={changeSign}>±</button>}
      <Save review={controls} save={save} busy={busy} />
    </div>}
    {guard.compare}
  </>;
}

export function Correction({ edit }: { edit: Edit }) {
  return <>
    {edit.value && <Focus doc={edit.doc} value={edit.value} choose={edit.choose} />}
    <Answers edit={edit} write={!edit.value?.value && !edit.value?.unsure} />
  </>;
}

function accept(value: Value, choose: Edit['choose']) {
  if (value.value) choose({ value: value.value, place: value.place });
  else if (value.state === 'none') choose(null);
}

const side = 'check-side contents min-w-0 *:shrink-0 rail:flex rail:flex-col rail:gap-3 rail:overflow-y-auto rail:short:has-[.currency]:gap-2 slim:gap-2 ' +
  'desk:flex desk:flex-col desk:gap-4 desk:overflow-y-auto desk:border-l desk:border-line desk:p-5';
const head = 'check-head -order-1 flex min-h-[2.2rem] flex-wrap items-center gap-2 desk:order-none desk:justify-between [&_button]:min-h-touch desk:[&_button]:min-h-8 [&_button]:text-base ' +
  '[&>.reread]:ml-auto [&>.reread-notice]:basis-full [&>.reread-notice_button]:p-2 slim:[&:has(.reread)>h1]:absolute slim:[&:has(.reread)>h1]:[clip-path:inset(50%)]';
/** Beside a page on its side there may be no room for a currency, an amount and Save in one line. */
const asking = 'asking grid min-w-0 gap-2 wrap-anywhere desk:gap-3 slim:gap-1 rail:short:has-[.currency]:gap-1 rail:short:@container rail:short:@max-[19rem]:[&_.writing:has(.currency)]:grid ' +
  'rail:short:@max-[19rem]:[&_.writing:has(.currency)]:grid-cols-[4.5rem_minmax(0,1fr)_2.75rem] rail:short:@max-[19rem]:[&_.writing:has(.currency)>.primary]:col-span-full';
const another = "before:absolute before:inset-x-1 before:top-4 before:bottom-0.5 before:rounded-sm before:bg-(--paper) before:shadow-[0_0_0_1px_rgb(20_24_26/0.16)] before:content-[''] desk:before:hidden";
const yes = 'main min-h-[3.4rem] text-[1.4rem] font-bold only:col-span-full [&>.icon]:[stroke-width:2.6]';

export function Unsure({ doc, field, more, wide, decisions, undo, reread, notice, corner, menu, next }: {
  doc: Paper; field: Key; more: boolean; wide: boolean; decisions: Decisions; undo?: () => void;
  reread: ComponentChildren; notice: ComponentChildren; corner: ComponentChildren; menu: ComponentChildren; next?: () => void;
}) {
  const { hide } = useRedaction();
  const [viewing, setViewing] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const shownAt = useRef(performance.now());
  const ready = () => performance.now() - shownAt.current > DOUBLE_TAP;
  const justChanged = useJustChanged(valueOf(doc, field)?.value);
  const save: Decisions['save'] = (...decision) => {
    if (ready()) decisions.save(...decision);
  };
  const edit = editor(doc, field, { ...decisions, save });
  const { value = unread, choose, busy } = edit;
  const line = doc.lines?.find(l => l.key === field);
  useLayoutEffect(() => {
    function press(e: KeyboardEvent) {
      if (!isEnter(e) || e.repeat || busy || viewing || e.target !== document.body) return;
      if (correcting) {
        e.preventDefault();
        return button.current?.click();
      }
      if (!justChanged()) accept(value, choose);
    }
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [value, busy, viewing, choose, justChanged, correcting]);
  const canAccept = value.state !== 'missing';
  function cancel() {
    shownAt.current = performance.now();
    setCorrecting(false);
    setAttempt(attempt + 1);
  }
  const source = !doc.pages && doc.digital && doc.digitalPages ? { id: doc.digital, pages: doc.digitalPages } : doc;
  return <main class="check">
    <div class={`check-page relative z-0 min-h-[6rem] min-w-0 pb-2 rail:h-full desk:p-5 ${more ? another : ''}`}><div class="relative h-full motion-safe:animate-[next_0.24s_ease-out] desk:[container-type:size] [&>.pageview]:h-full">
      <Focus doc={doc} value={value} all={wide} choose={choose} />
      <button class="absolute right-2 bottom-2 z-2 min-h-touch rounded-sm bg-on-label/78 px-2 py-0 text-base text-white desk:right-[max(0.5rem,50cqw-38.6cqh+0.6rem)] desk:min-h-8" onClick={() => setViewing(true)}>{pageCount(source.pages)}</button>
    </div>{corner}</div>
    <div class={side}>
      <div class={head}>
        {menu}
        <h1 class="text-[1.4rem]">Unsure</h1>{undo && <button class="px-3 py-0.5" onClick={undo} disabled={busy}>Undo</button>}
        {reread}
        {notice}
      </div>
      <div class={asking} onKeyDown={e => {
        if (correcting && !busy && e.key === 'Escape' && !e.isComposing && !(e.target instanceof HTMLSelectElement)) {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        }
      }}>
        <h2 class="truncate leading-tight desk:text-2xl desk:leading-[1.1] desk:whitespace-normal">{hide(doc.title)}{field !== 'date' && doc.date && <small class="ml-2 font-condensed text-base leading-none font-medium desk:mt-1 desk:ml-0 desk:block">{hide(shown('date', doc.date))}</small>}</h2>
        <div class="value-asked flex min-h-[3.25rem] min-w-0 items-center gap-3 rounded-md bg-surface px-3 py-2 fold:min-h-[3.75rem]"><span class="font-condensed text-base leading-tight font-medium text-quiet">{hide(line?.name ?? label(field))}</span><b class="flex min-w-0 flex-1 items-center justify-between font-condensed text-xl leading-tight font-bold whitespace-pre-wrap">{canAccept ? hide(shown(field, value.value)) :
          doc.reread?.state === 'done' ? 'Still unknown' : 'Unknown'}<i class="grid size-5 flex-none place-content-center rounded-full bg-warn text-sm leading-none text-ground not-italic">?</i></b></div>
        <Answers key={attempt} edit={edit} confirm={false} review={{ button, start: () => setCorrecting(true), cancel }} />
      </div>
      {!correcting && <div class="decide grid grid-cols-[auto_1fr] gap-2">
        <button class={canAccept ? '' : yes} disabled={busy}
          onClick={next ? () => { if (ready()) next(); } : () => save(doc, { action: 'skip', revision: doc.revision }, 'Skipped')}>{next ? 'Next' : 'Skip'}</button>
        {canAccept && <button class={yes} disabled={busy} onClick={() => { if (!justChanged()) accept(value, choose); }}><Icon name="check" />Yes{wide && <kbd class="border-on-label/40 text-inherit">Enter</kbd>}</button>}
      </div>}
    </div>
    {viewing && <Viewer doc={source} start={value.place?.page ?? 1} close={() => setViewing(false)} />}
  </main>;
}
