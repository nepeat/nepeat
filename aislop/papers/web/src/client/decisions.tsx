import { useRedaction } from './cover.js';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Change, Choice, Key, Paper, Value } from '../shared/types.js';
import { Icon } from './icons.js';
import { isAmount, isDate, label, lastDay, monthName, pageCount, shown, valueOf } from './rules.js';
import { Focus } from './pages.js';
import { DOUBLE_TAP, isEnter } from './ui.js';
import { Viewer } from './viewer.js';

export interface Decisions {
  save: (doc: Paper, change: Change, message: string) => void;
  busy: boolean;
  /** Changes when a decision was saved and is on the screen. An editor stays open until then, also after an error. */
  done: number;
}

export function editor(doc: Paper, field: Key, decisions: Decisions) {
  const choose = (choice: Choice | null) => decisions.save(doc, {
    action: 'correct', revision: doc.revision, key: field, value: choice?.value ?? null, place: choice?.place ?? null,
  }, field === 'message' ? 'Message updated' : shown(field, choice?.value ?? null));
  return { field, doc, choose, value: valueOf(doc, field), busy: decisions.busy };
}

type Edit = ReturnType<typeof editor>;

const unread: Value = { state: 'missing', value: null, sure: 0, unsure: true, corrected: false, place: null, choices: [] };

/** Whether this value has only just taken the place of another one, so that a tap was still meant for that. */
function useJustChanged(value: string | null | undefined) {
  const last = useRef({ value, at: -Infinity });
  useLayoutEffect(() => {
    if (last.current.value !== value) last.current = { value, at: performance.now() };
  }, [value]);
  return () => performance.now() - last.current.at <= DOUBLE_TAP;
}

function DateInput({ edit, draft, change }: { edit: Edit; draft: boolean; change: () => void }) {
  const [y, m, d] = edit.value?.value?.split('-') ?? [];
  const [year, setYear] = useState(y ?? '');
  const [month, setMonth] = useState(m ?? '');
  const [day, setDay] = useState(d ?? '');
  const days = month && year.length === 4 ? Number(lastDay(`${year}-${month}`).slice(8)) : 31;
  const numbers = (count: number) => Array.from({ length: count }, (_, i) => String(i + 1).padStart(2, '0'));
  return <div class="date-editor"><form class="answers writing date-input" data-draft={draft || undefined} onInput={change} onSubmit={e => {
    e.preventDefault();
    if (!edit.busy) edit.choose({ value: [year, month, day].filter(Boolean).join('-'), place: null });
  }}>
    <input aria-label="Year" placeholder="Year" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} value={year}
      onFocus={e => e.currentTarget.select()} onInput={e => setYear(e.currentTarget.value.replace(/\D/g, ''))} />
    <select aria-label="Month" value={month} onChange={e => {
      setMonth(e.currentTarget.value);
      if (!e.currentTarget.value) setDay('');
    }}>
      <option value="">Month</option>
      {numbers(12).map(n => <option key={n} value={n}>{monthName(`2000-${n}`)}</option>)}
    </select>
    <select aria-label="Day" disabled={!month} value={day} onChange={e => setDay(e.currentTarget.value)}>
      <option value="">Day</option>
      {numbers(Math.max(days, Number(day))).map(n => <option key={n} value={n} disabled={Number(n) > days}>{Number(n)}</option>)}
    </select>
    <button class="primary" disabled={edit.busy || Number(day) > days}>Save</button>
  </form></div>;
}

export function Answers({ edit, confirm = true, write = false }: { edit: Edit; confirm?: boolean; write?: boolean }) {
  const { hide, match } = useRedaction();
  const { field, doc, choose, value, busy } = edit;
  const justChanged = useJustChanged(value?.value);
  const pick = (choice: Choice | null) => { if (!justChanged()) choose(choice); };
  const [writing, setWriting] = useState(write);
  const [draft, setDraft] = useState(false);
  const missing = !confirm && (!value || value.state === 'missing');
  const editing = writing || missing || draft;
  const [revealed, reveal] = useState(false);
  const protectedValue = !!(value?.value && match && (match(value.value).length || match(shown(field, value.value)).length));
  const covered = protectedValue && !revealed;
  const input = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const currency = isAmount(field) ? (value?.value || doc.amount || doc.gross || value?.choices[0]?.value || 'USD').slice(0, 3) : '';
  const [code, setCode] = useState(currency);
  useEffect(() => {
    if (!editing || covered || isDate(field)) return;
    const node = message.current ?? input.current!;
    if (writing) node.focus();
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
    setDraft(true);
    node.focus();
    node.setSelectionRange(Math.max(0, selectionStart! + shift), Math.max(0, selectionEnd! + shift), selectionDirection!);
  }
  const save = () => {
    const node = message.current ?? input.current!;
    const wrong = [...node.parentElement!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')].find(field => !field.checkValidity());
    if (wrong) return void wrong.reportValidity();
    const raw = currency ? node.value.trim().replaceAll(',', '') : node.value.trim();
    if (!raw) return;
    if (!code) return choose({ value: raw, place: null });
    const digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2;
    const [units, fraction = ''] = raw.split('.');
    if (fraction.length > digits) {
      node.setCustomValidity(`Use at most ${digits} decimal places for ${code}.`);
      node.reportValidity();
      return;
    }
    choose({ value: `${code}${units}${digits ? '.' + fraction.padEnd(digits, '0') : ''}`, place: null });
  };
  if (editing && covered) return <div class="answers writing" data-draft={writing || draft || undefined}>
    <button class="outlined" onClick={() => reveal(true)}>Show original to edit</button>
  </div>;
  const choices = value?.choices.filter((c, i, all) => c.value !== value.value && all.findIndex(one => one.value === c.value) === i);
  if (isDate(field) && value?.unsure && value.value?.length === 10) {
    const month = value.value.slice(0, 7);
    if (!choices?.some(c => c.value === month)) choices?.unshift({ value: month, place: value.place });
  }
  const nullable = isDate(field) || ['message', 'tracking', 'event', 'recipient'].includes(field) || doc.kind === 'Postcard' && field === 'sender';
  return <>
    {(!editing || missing && (!!choices?.length || nullable)) && <div class="answers" role="group" aria-label={label(field, doc.kind)}>
      {!editing && confirm && value?.value && <button class="main" disabled={busy} onClick={() => pick({ value: value.value!, place: value.place })}><Icon name="check" />Yes</button>}
      {choices?.map(choice =>
        <button disabled={busy} key={choice.value} class={confirm ? '' : 'on-surface'} onClick={() => pick(choice)}>{hide(shown(field, choice.value))}</button>)}
      {nullable && <button disabled={busy} class={confirm ? '' : 'on-surface'} onClick={() => pick(null)}>{shown(field, null)}</button>}
      {!editing && <button class="outlined" disabled={busy} onClick={() => setWriting(true)}><Icon name="edit" />Other</button>}
    </div>}
    {editing && isDate(field) && <DateInput edit={edit} draft={writing || draft} change={() => setDraft(true)} />}
    {editing && !isDate(field) && <div class="answers writing" data-draft={writing || draft || undefined} onInput={() => setDraft(true)}>
      {currency && <input class="currency" aria-label="Currency" required pattern="[A-Z]{3}" maxLength={3} value={code} disabled={field.startsWith('line:')}
        onInput={e => { input.current?.setCustomValidity(''); setCode(e.currentTarget.value.toUpperCase()); }} />}
      {field === 'message' ? <textarea ref={message} rows={5} required aria-label="Message" defaultValue={value?.value ?? ''} /> :
      <input ref={input} required type="text" inputMode={currency ? 'decimal' : undefined}
        pattern={currency ? '-?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)([.][0-9]{1,3})?' : undefined} aria-label={label(field, doc.kind)}
        defaultValue={value?.value?.slice(currency.length) ?? ''}
        onInput={e => e.currentTarget.setCustomValidity('')}
        onKeyDown={e => { if (isEnter(e)) { e.stopPropagation(); save(); } }} />}
      {currency && <button class="sign" aria-label="Change sign" onPointerDown={e => e.preventDefault()} onClick={changeSign}>±</button>}
      <button class="primary" onClick={save} disabled={busy}>Save</button>
    </div>}
  </>;
}

export function Correction({ edit }: { edit: Edit }) {
  return <>
    {edit.value && <Focus doc={edit.doc} value={edit.value} choose={edit.choose} />}
    <Answers edit={edit} />
  </>;
}

function accept(value: Value, choose: Edit['choose']) {
  if (value.value) choose({ value: value.value, place: value.place });
  else if (value.state === 'none') choose(null);
}

export function Unsure({ doc, field, more, wide, decisions, undo, reread, notice, menu, next }: {
  doc: Paper; field: Key; more: boolean; wide: boolean; decisions: Decisions; undo?: () => void;
  reread: ComponentChildren; notice: ComponentChildren; menu: ComponentChildren; next?: () => void;
}) {
  const { hide } = useRedaction();
  const [viewing, setViewing] = useState(false);
  const shownAt = useRef(performance.now());
  const justChanged = useJustChanged(valueOf(doc, field)?.value);
  const save: Decisions['save'] = (...decision) => {
    if (performance.now() - shownAt.current > DOUBLE_TAP) decisions.save(...decision);
  };
  const edit = editor(doc, field, { ...decisions, save });
  const { value = unread, choose, busy } = edit;
  const line = doc.lines?.find(l => l.key === field);
  useEffect(() => {
    function press(e: KeyboardEvent) {
      if (e.key !== 'Enter' || e.repeat || busy || viewing || e.target !== document.body) return;
      if (!justChanged()) accept(value, choose);
    }
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, [value, busy, viewing, choose, justChanged]);
  const canAccept = value.state !== 'missing';
  return <main class="check">
    <div class={`check-page${more ? ' more' : ''}`}><div class="card">
      <Focus doc={doc} value={value} all={wide} choose={choose} />
      <button class="pages" onClick={() => setViewing(true)}>{pageCount(doc.pages)}</button>
    </div></div>
    <div class="check-side">
      <div class="check-head">
        {menu}
        <h1>Unsure</h1>{undo && <button onClick={undo} disabled={busy}>Undo</button>}
        {reread}
        {notice}
      </div>
      <div class="asking">
        <h2>{hide(doc.title)}{field !== 'date' && doc.date && <small>{hide(shown('date', doc.date))}</small>}</h2>
        <div class="value-asked"><span>{hide(line?.name ?? label(field))}</span><b>{canAccept ? hide(shown(field, value.value)) :
          doc.reread?.state === 'done' ? 'Still unknown' : 'Unknown'}<i>?</i></b></div>
        <Answers edit={edit} confirm={false} />
      </div>
      <div class="decide">
        <button class={canAccept ? '' : 'main'} disabled={busy}
          onClick={next ?? (() => save(doc, { action: 'skip', revision: doc.revision }, 'Skipped'))}>{next ? 'Next' : 'Skip'}</button>
        {canAccept && <button class="main" disabled={busy} onClick={() => { if (!justChanged()) accept(value, choose); }}><Icon name="check" />Yes{wide && <kbd>Enter</kbd>}</button>}
      </div>
    </div>
    {viewing && <Viewer doc={doc} start={value.place?.page ?? 1} close={() => setViewing(false)} />}
  </main>;
}
