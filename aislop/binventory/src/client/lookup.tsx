import { isEnter } from '@aislop/frontend/events';
import { createPortal } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { asin, isGtin } from '../shared/amazon.js';
import type { LookupResult, LookupStatus } from '../shared/lookup.js';
import { describeProduct } from '../shared/products.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { usePortion } from './pages.js';
import { messageOf } from './hooks.js';
import { useOnce } from './server.js';
import { Icon } from './icons.js';
import { lookupValues, type LookupTarget } from './lookup-values.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera } from './scanning/camera.js';
import { listenForScans } from './scanning/keys.js';
import type { Report } from './scanning/types.js';
import { Problem, Questions, type Decision } from './ui.js';

const panel = 'scroll-pt-4 scroll-pb-[5rem] [&_.proposals]:mt-0 [&_.proposals_li]:py-2 [&_.proposals_li]:leading-[1.3] [&_.proposals_li:first-child]:border-t-0';
const statusText = { found: '', empty: 'no match', offline: 'unavailable', limit: 'limit reached' };

function asinList(text: string) {
  const ids = text.trim().split(/[\s,;]+/).map(asin);
  return ids.every((id) => id !== null) ? [...new Set(ids)] : [];
}

function Sources({ sources }: { sources: LookupStatus[] }) {
  if (!sources.length) return null;
  return (
    <ul class="flex flex-wrap gap-x-4 gap-y-0.5 border-t border-line pt-2" aria-label="Sources">
      {sources.map(({ name, credit, url, status }) => (
        <li key={name}>
          <small class={status === 'offline' || status === 'limit' ? 'font-semibold text-warn' : undefined}>
            {url?.startsWith('https://') ? <a href={url} target="_blank" rel="noreferrer">{name}</a> : name}
            {status !== 'found' && `: ${statusText[status]}`}
            {credit && ` · ${credit}`}
          </small>
        </li>
      ))}
    </ul>
  );
}

interface PanelProps {
  target: LookupTarget;
  close: () => void;
  finish: () => void;
}

function LookupPanel({ target, close, finish }: PanelProps) {
  const input = useRef<HTMLInputElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const [query, setQuery] = useState('');
  const ids = asinList(query);
  const [scanned, setScanned] = useState(false);
  const [camera, setCamera] = useCameraSwitch(false, false);
  const [result, setResult] = useState<LookupResult>();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { data: service } = useOnce(['photo service'], api.photoService);
  const review = result && lookupValues(target, result, decisions);
  const questions = usePortion(result, review?.questions ?? []);
  useContent({ isUnsaved: !!review?.count, isSending: false });

  const change = (text: string, scan: boolean) => {
    request.current?.abort();
    setBusy(false);
    setQuery(text);
    setScanned(scan);
    setDecisions({});
    setError(undefined);
    setResult(undefined);
  };
  const read: Report = ([code = '', ...rest], frame) => {
    setCamera(false);
    const digits = code.replace(/[- ]/g, '');
    const id = asin(code);
    if (id) {
      const others = [...rest, ...(frame ?? []).map((entry) => entry.code)].map(asin).filter((value) => value !== null);
      change([...new Set([id, ...others])].join(' '), true);
    } else if (isGtin(digits)) change(digits, true);
    else {
      change('', false);
      setError('That is not a product barcode. Try a UPC, EAN, ISBN or ASIN.');
    }
  };
  useLayoutEffect(() => {
    const stop = listenForScans(read, input.current?.closest('dialog'));
    return () => {
      stop();
      request.current?.abort();
    };
  }, []);

  const lookup = async () => {
    if (!query.trim() || busy || ids.length > 1) return;
    const text = ids[0] ?? asin(query.trim()) ?? query.trim();
    setQuery(text);
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setCamera(false);
    setError(undefined);
    setBusy(true);
    try {
      const first = await api.lookup(text, scanned, false, signal);
      if (signal.aborted) return;
      setResult(first);
      if (first.refine) {
        const full = await api.lookup(text, scanned, true, signal);
        if (!signal.aborted) {
          const offers = new Map([...first.offers, ...full.offers].map((offer) => [
            JSON.stringify([offer.field, offer.attribute?.name, offer.value]), offer,
          ]));
          setResult({ ...full, offers: [...offers.values()], products: full.products ?? first.products });
        }
      }
    } catch (failure) {
      if (!signal.aborted) setError(messageOf(failure));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const hasQuestions = !!review?.questions.length;
  return (
    <>
      <div class={`my-3 flex gap-2 ${hasQuestions ? '' : 'max-phone:flex-wrap'}`}>
        <input
          ref={input}
          type="text"
          class="min-w-0 flex-1 px-2"
          aria-label="Product, model or barcode"
          placeholder="Product, model or barcode"
          maxLength={4096}
          autocomplete="off"
          autocapitalize="off"
          spellcheck={false}
          value={query}
          onInput={(event) => change(event.currentTarget.value, false)}
          onPaste={(event) => {
            const pasted = asinList(event.clipboardData?.getData('text') ?? '');
            if (!pasted.length) return;
            event.preventDefault();
            change(pasted.join(' '), false);
          }}
          onKeyDown={(event) => {
            if (isEnter(event)) {
              event.preventDefault();
              submit.current?.focus();
            }
          }}
        />
        <button type="button" class="px-3" aria-label="Scan product barcode" aria-pressed={camera} onClick={() => setCamera(!camera)}>
          <Icon name="scan" />
        </button>
        <button ref={submit} type="button" class={`primary px-3 ${hasQuestions ? '' : 'max-phone:w-full'}`} disabled={busy || !query.trim() || ids.length > 1} onClick={lookup}>Look up</button>
      </div>
      {ids.length > 1 && (
        <div class="buttons" role="group" aria-label="Choose an ASIN">
          {ids.map((id) => <button key={id} type="button" onClick={() => change(id, scanned)}>{id}</button>)}
        </div>
      )}
      {camera && <Camera report={read} onClose={() => setCamera(false)} />}
      {!result && !busy && (
        <p><small>
          Only this search may go to outside sources{service?.host === null ? '' : ' and Claude'}. Leave out serial numbers and personal details.
        </small></p>
      )}
      <div role="status">
        {busy && <p>{result ? 'Claude is still checking. You can use these now.' : 'Looking up the product…'}</p>}
        {result?.note && <p>{result.note}</p>}
        {review && !busy && !review.questions.length && !review.shared && <p>No suggestions for this form.</p>}
      </div>
      <Problem text={error} />
      {review?.shared && (
        <p>
          <a href={`/types/${review.shared.id}/edit`} target="_blank" rel="noreferrer">Edit {describeProduct(review.shared)}</a>
          {' '}in a new tab to change shared details or add a barcode.
        </p>
      )}
      {hasQuestions && (
        <Questions
          questions={questions.rows}
          decisions={decisions}
          onDecide={({ key, slot }, decision) => {
            const next = { ...decisions };
            if (decision === 'yes') {
              for (const other of review.questions) {
                if (other.slot === slot && next[other.key] === 'yes') delete next[other.key];
              }
            }
            if (decision) next[key] = decision;
            else delete next[key];
            setDecisions(next);
          }}
        />
      )}
      {questions.more}
      {result && <Sources sources={result.sources} />}
      <div class="buttons sticky mt-1">
        <button type="button" onClick={close}>Cancel</button>
        {hasQuestions && (
          <button type="button" class="primary" disabled={!review.count} onClick={() => {
            finish();
            review.apply();
          }}>
            {review.action}
          </button>
        )}
      </div>
    </>
  );
}

export function Lookup(target: LookupTarget) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="lookup-button [.form>&]:mt-4 [.form>&]:w-full" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="find" /> Look up <span class="unseen">a product</span>
      </button>
      {open && createPortal(
        <Dialog title="Look up a product" class={panel} onClose={() => setOpen(false)}>
          {(close, finish) => <LookupPanel target={target} close={close} finish={finish} />}
        </Dialog>,
        document.body,
      )}
    </>
  );
}
