import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Change, Choice, Key, Paper, Value } from '../shared/types.js';
import { Icon } from './icons.js';
import { isAmount, isDate, label, pageCount, shown, valueOf } from './rules.js';
import { Focus, Viewer } from './pages.js';
import { DOUBLE_TAP, isEnter } from './ui.js';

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

export function Answers({ edit, confirm = true, write = false }: { edit: Edit; confirm?: boolean; write?: boolean }) {
  const { field, doc, choose, value, busy } = edit;
  const justChanged = useJustChanged(value?.value);
  const pick = (choice: Choice | null) => { if (!justChanged()) choose(choice); };
  const [writing, setWriting] = useState(write);
  const [draft, setDraft] = useState(false);
  const missing = !confirm && (!value || value.state === 'missing');
  const editing = writing || missing || draft;
  const input = useRef<HTMLInputElement>(null);
  const message = useRef<HTMLTextAreaElement>(null);
  const currency = isAmount(field) ? (value?.value || doc.amount || value?.choices[0]?.value || 'USD').slice(0, 3) : '';
  const [code, setCode] = useState(currency);
  useEffect(() => {
    if (!editing) return;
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
  }, [writing, editing]);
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
  const choices = value?.choices.filter((c, i, all) => c.value !== value.value && all.findIndex(one => one.value === c.value) === i);
  const nullable = isDate(field) || ['message', 'tracking', 'event', 'recipient'].includes(field) || doc.kind === 'Postcard' && field === 'sender';
  return <>
    {(!editing || missing && (!!choices?.length || nullable)) && <div class="answers" role="group" aria-label={label(field)}>
      {!editing && confirm && value?.value && <button class="main" disabled={busy} onClick={() => pick({ value: value.value!, place: value.place })}><Icon name="check" />Yes</button>}
      {choices?.map(choice =>
        <button disabled={busy} key={choice.value} class={confirm ? '' : 'on-surface'} onClick={() => pick(choice)}>{shown(field, choice.value)}</button>)}
      {nullable && <button disabled={busy} class={confirm ? '' : 'on-surface'} onClick={() => pick(null)}>{shown(field, null)}</button>}
      {!editing && <button class="outlined" disabled={busy} onClick={() => setWriting(true)}><Icon name="edit" />Other</button>}
    </div>}
    {editing && <div class="answers writing" data-draft={writing || draft || undefined} onInput={() => setDraft(true)}>
      {currency && <input class="currency" aria-label="Currency" required pattern="[A-Z]{3}" maxLength={3} value={code} disabled={field !== 'amount'}
        onInput={e => { input.current?.setCustomValidity(''); setCode(e.currentTarget.value.toUpperCase()); }} />}
      {field === 'message' ? <textarea ref={message} rows={5} required aria-label="Message" defaultValue={value?.value ?? ''} /> :
      <input ref={input} required {...(isDate(field) ? { type: 'date' as const } : { type: 'text' as const })} inputMode={currency ? 'decimal' : undefined}
        pattern={currency ? '-?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)([.][0-9]{1,3})?' : undefined} aria-label={label(field)}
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
        <h2>{doc.title}{field !== 'date' && doc.date && <small>{shown('date', doc.date)}</small>}</h2>
        <div class="value-asked"><span>{line?.name ?? label(field)}</span><b>{canAccept ? shown(field, value.value) :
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
