import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { customCode } from '../../shared/picture.js';
import { sizeName, SMALL_LENGTH, type PrinterTarget } from '../../shared/printers.js';
import { customBatch, type PrintBatch, type PrintedLabel, type PrintOverview } from '../../shared/printing.js';
import { api } from '../api.js';
import { ago, countLabels } from '../format.js';
import { messageOf, type useAction, useDraft, useRepeatedSave } from '../hooks.js';
import { sending } from '../reload.js';
import { queries, useOwn } from '../server.js';
import { Field, Problem, Section, Stepper } from '../ui.js';
import { canPrintNow } from './jobs.js';
import { readSent, saveSent, SizeChoice, useLabelLength } from './label.js';
import { mayWrite } from '../rights.js';

interface Props {
  mode: 'reprint' | 'custom';
  action: ReturnType<typeof useAction>;
  printer: PrinterTarget;
  overview: PrintOverview;
  children: ComponentChildren;
}

export const sendBar = 'send-bar mt-4 border-t border-line shadow-[0_0.5rem_var(--ground)]';

type Send = (input: PrintBatch) => void;

export function MoreLabels({ mode, action, printer, overview, children }: Props) {
  const save = useRepeatedSave('batch request');
  const [notice, setNotice] = useState('');
  const send: Send = (input) => void action.run(async () => {
    setNotice('');
    const done = sending('your labels');
    try {
      const jobs = await save((key) => api.printBatch(input, key));
      saveSent([...readSent(), ...jobs]);
      setNotice(`Sent ${countLabels(jobs.length)} to ${printer.name}.`);
    } finally {
      done();
    }
  });
  const status = <><Problem text={action.error} /><div role="status">{action.busy ? 'Sending…' : notice}</div></>;
  const printed = overview.jobs.filter((job) => job.state === 'printed').map(({ id }) => id).join();
  const task = { printer, busy: action.busy, send, status };
  if (mode === 'custom') return <Custom {...task}>{children}</Custom>;
  return (
    <>
      <Recent {...task} printed={printed} />
      <div class="labels-out max-[56rem]:contents">{children}</div>
    </>
  );
}

interface Task {
  printer: PrinterTarget;
  busy: boolean;
  send: Send;
  status: ComponentChildren;
}

function Custom({ printer, busy, send, children, status }: Task & { children: ComponentChildren }) {
  const [length, setLength] = useLabelLength();
  const [fields, edit] = useDraft('custom label', { heading: '', text: '', qr: '', copies: 1 });
  const { heading, text, qr, copies } = fields;
  const tape = printer.media === 'tape';
  const input = { printerId: printer.id, custom: { heading, text, qr: qr.trim() || undefined }, length: tape ? length : SMALL_LENGTH, copies };
  const key = JSON.stringify([input, printer.dpi]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [preview, setPreview] = useState<{ key: string; digest?: string; error?: string }>();
  const current = preview?.key === key ? preview : undefined;
  useEffect(() => {
    if (!heading.trim() || !text.trim()) return;
    let active = true;
    const draw = async () => {
      const parsed = customBatch.safeParse(input);
      if (!parsed.success) throw new Error(parsed.error.issues[0]!.message);
      const { png, digest } = await api.customPreview(parsed.data);
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      if (!active) return;
      const sheet = canvas.current!;
      sheet.width = image.width;
      sheet.height = image.height;
      sheet.getContext('2d')!.drawImage(image, 0, 0);
      setPreview({ key, digest });
    };
    const timer = setTimeout(() => void draw().catch((failure) => {
      if (active) setPreview({ key, error: messageOf(failure) });
    }), 160);
    return () => { active = false; clearTimeout(timer); };
  }, [key]);
  const digest = current?.digest;
  const pending = !current && !!preview?.digest && !!heading.trim() && !!text.trim();
  const encoded = qr && customCode(qr.trim(), location.host);
  return (
    <>
      <div class="labels-choice [&>.field]:scroll-mt-[9rem] [&>.field]:wrap-anywhere" inert={busy}>
        {tape && <SizeChoice length={length} onLength={setLength} />}
        <Field label="Heading"><input value={heading} onInput={(e) => edit({ ...fields, heading: e.currentTarget.value })} /></Field>
        <Field label="Text"><textarea rows={2} value={text} onInput={(e) => edit({ ...fields, text: e.currentTarget.value })} /></Field>
        <Field label="QR code (optional)">
          <input placeholder="Link or text" autoCapitalize="off" spellcheck={false} value={qr}
            onInput={(e) => edit({ ...fields, qr: e.currentTarget.value })} />
          {encoded && encoded !== qr.trim() && <small>QR code: {encoded}</small>}
        </Field>
        <div class="field">
          <span>Copies</span>
          <Stepper label="Copies" value={copies} most={20} onChange={(copies) => edit({ ...fields, copies })} />
        </div>
      </div>
      <div class="labels-out max-[56rem]:contents">
        <div class="max-[56rem]:sticky max-[56rem]:bg-ground max-[56rem]:top-[var(--inset-top)] max-[56rem]:z-1 max-[56rem]:-order-1">
          <canvas ref={canvas} class={`label-preview mx-auto max-h-[15rem] max-[56rem]:max-h-[min(8rem,22dvh)] ${digest ? '' : pending ? 'invisible' : 'hidden'}`} hidden={!digest} role="img" aria-label="Custom label preview" />
          <Problem text={current?.error} />
        </div>
        <div class={sendBar}>
          {status}
          <div class="buttons mt-0 items-center">
            <button type="button" class="primary flex-[3_1_auto] px-2" disabled={busy || !digest} onClick={() => digest && send({ ...input, digest })}>
              Send {countLabels(copies)}{canPrintNow(printer) ? ' to the printer' : ', to print later'}
            </button>
          </div>
        </div>
        {children}
      </div>
    </>
  );
}

function printName({ custom, thing, consumable, stickerName, pole }: PrintedLabel) {
  if (custom) return `${custom.heading} · ${custom.text}`;
  if (!thing) return `Printer sticker · ${stickerName}`;
  return [thing, consumable].map((ref) => ref && `${ref.name} · ${ref.code}`).filter(Boolean).join(' + ') + (pole ? ' · Pole' : '');
}

function Recent({ printer, busy, send, printed, status }: Task & { printed: string }) {
  const { data: all, error, loadAnew } = useOwn(queries.recentLabels(printed), undefined, `printed:${printed}`);
  const data = all?.filter((row) => mayWrite() || (!row.custom && !row.stickerId));
  const [chosen, choose] = useState<number[]>([]);
  const compatible = (row: PrintedLabel) => (row.length === 25) === (printer.media === '2x1');
  const selected = data?.filter((row) => !row.removed && compatible(row) && chosen.includes(row.id)).map(({ id }) => id) ?? [];
  const reprint = (ids: number[]) => send({ reprint: ids, printerId: printer.id });
  return (
    <div class="labels-choice">
      <Section title="Recently printed" action={<button type="button" class="link" onClick={loadAnew}>Refresh</button>}>
        <Problem text={error} />
        {data?.length === 0 && <p class="empty">No labels printed in the last 7 days.</p>}
        <ul class="ticks">
          {data?.map((row) => {
            const { id, length, printedAt, removed } = row;
            const checked = selected.includes(id);
            const blocked = removed ? 'Removed' : !compatible(row) ? length === 25 ? 'Needs Zebra' : 'Needs tape' : null;
            return (
              <li key={id} class="reprint-row flex items-center gap-3 p-3">
                <label class="min-h-touch flex-1 items-center max-desk:p-0! wrap-anywhere">
                  {!blocked && <input type="checkbox" checked={checked} disabled={busy || (!checked && selected.length === 20)}
                    onChange={() => choose(checked ? selected.filter((n) => n !== id) : [...selected, id])} />}
                  <span>{printName(row)}
                    <small class="block">{row.custom && 'Custom · '}{length === 25 ? '2 × 1 in' : sizeName(length)} · {ago(printedAt)}</small>
                    {row.custom?.qr && <small class="block">{row.custom.qr}</small>}
                  </span>
                </label>
                {blocked ? <small>{blocked}</small> : <button type="button" disabled={busy} onClick={() => reprint([id])}>Reprint</button>}
              </li>
            );
          })}
        </ul>
      </Section>
      <div class={`${sendBar} sticky`}>
        {status}
        {selected.length > 0 && <div class="buttons mt-0 items-center">
          <button type="button" class="primary flex-[3_1_auto] px-2" disabled={busy} onClick={() => reprint(selected)}>Reprint {countLabels(selected.length)}</button>
        </div>}
      </div>
    </div>
  );
}
