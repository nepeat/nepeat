import { createStore, useStore } from '@aislop/frontend/store';
import { useLayoutEffect, useState } from 'preact/hooks';
import { MAX_ANSWER_JOBS, type ItemLabel, type PrintOverview } from '../../shared/printing.js';
import { forAccount } from '../account-storage.js';
import { api, NoConnection, RetiredLabel } from '../api.js';
import { ask } from '../dialog.js';
import { countLabels } from '../format.js';
import { messageOf, useDraft } from '../hooks.js';
import { reloadChanged, sending } from '../reload.js';
import { restoreRequests, type Batch, type Requests } from './batch.js';
import { pictureKey, previewOf, sendLabel } from './label.js';

interface Progress {
  step: 'choosing' | 'confirming' | 'sending' | 'stopping' | 'failed' | 'sent' | 'stopped';
  sent: number;
  jobs: number[];
  override?: ItemLabel;
  printerId?: number;
  problem?: string | undefined;
}

const start: Progress = { step: 'choosing', sent: 0, jobs: [] };
const deliveries = createStore<Map<symbol, Progress>>()(() => new Map());
const current = (id: symbol) => deliveries.getState().get(id) ?? start;
const change = (id: symbol, next: Partial<Progress>) =>
  deliveries.setState((all) => new Map(all).set(id, { ...current(id), ...next }), true);
function forget(id: symbol) {
  const next = new Map(deliveries.getState());
  next.delete(id);
  deliveries.setState(next, true);
}

const REPEAT_WITHIN = 8000;
const STORAGE = forAccount('unfinished labels');
interface Journal {
  requests: Requests;
  stop?: boolean;
  savedAt?: number;
}

function readJournal(batch: Batch, pending: Requests): Journal {
  const raw = localStorage.getItem(`${STORAGE}:${batch.key}`);
  const journal: Journal = raw ? JSON.parse(raw) as Journal : { requests: {} };
  for (const key of batch.keys) {
    const prior = pending[key];
    if (prior) journal.requests[key] ??= prior;
  }
  return journal;
}

function keep(batch: Batch, journal: Journal) {
  try {
    journal.savedAt = Date.now();
    localStorage.setItem(`${STORAGE}:${batch.key}`, JSON.stringify(journal));
  } catch {
    throw new Error('Cannot save the label request on this device. Free some space and try again.');
  }
}

async function exclusive(work: () => Promise<void>) {
  if (!navigator.locks) return work();
  await navigator.locks.request(STORAGE, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('Another tab is sending labels. Check Sent labels before trying again.');
    await work();
  });
}

export function* batches<T>(items: T[]) {
  for (let start = 0; start < items.length; start += MAX_ANSWER_JOBS) yield items.slice(start, start + MAX_ANSWER_JOBS);
}

async function deliver(id: symbol, batch: Batch, publicUrl: string, checkpoint: () => void, signal?: AbortSignal) {
  const { labels, printer, length, itemLabel, keys, requests } = batch;
  for (const [index, { thing, design, request }] of labels.entries()) {
    signal?.throwIfAborted();
    change(id, { sent: index + 1 });
    const key = keys[index]!;
    const label = requests[key] ??= { request: request ?? crypto.randomUUID() };
    if (label.job === undefined) {
      checkpoint();
      try {
        label.job = await sendLabel(thing, { printer, publicUrl, length, request: label.request, design, itemLabel, ...(signal && { signal }) });
      } catch (error) {
        if (error instanceof RetiredLabel) {
          requests[key] = { request: crypto.randomUUID() };
          checkpoint();
        }
        throw error;
      }
      checkpoint();
    }
    const { jobs } = current(id);
    if (!jobs.includes(label.job)) change(id, { jobs: [...jobs, label.job] });
  }
}

async function repeatKey({ labels, printer, length, itemLabel, key }: Batch, publicUrl: string) {
  if (!crypto.subtle) return key;
  const pictures = labels.map(({ thing, design }) =>
    pictureKey({ printer, publicUrl, length, ...previewOf(thing, design, itemLabel) }));
  const bytes = new TextEncoder().encode(JSON.stringify([key, pictures.sort()]));
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join('.');
}

async function confirmRepeat(batch: Batch, journal: Journal, key: string) {
  if (journal.savedAt && Date.now() - journal.savedAt > 60_000) {
    return ask({
      question: 'Finish the earlier batch?',
      note: 'Labels already sent will not be printed again.',
      yes: 'Finish sending', isHarmless: true,
    });
  }
  if (Object.keys(journal.requests).length) return true;
  const raw = localStorage.getItem(STORAGE);
  if (!raw) return true;
  const last = JSON.parse(raw) as { key: string; at: number };
  if (last.key !== key || Date.now() - last.at >= REPEAT_WITHIN) return true;
  return ask({
    question: 'Send another copy?',
    note: `Just sent ${countLabels(batch.things.length)} to ${batch.printer.name}.`,
    yes: 'Send again', isHarmless: true,
  });
}

function sender(legacy: Requests) {
  const id = Symbol();
  const pending = { ...legacy };
  const unfinished = new Set<string>();
  let active: AbortController | undefined;
  let left = false;
  let stop = () => {};

  function status(batch: Batch) {
    try {
      const { requests, stop, savedAt } = readJournal(batch, pending);
      if (savedAt) unfinished.add(batch.key);
      return { unsent: batch.keys.filter((key) => requests[key]?.job === undefined).length, retryStop: !!stop };
    } catch {
      return { unsent: batch.keys.length, retryStop: false };
    }
  }

  async function run(batch: Batch, retryStop: boolean, signal: AbortSignal, publicUrl: string, load: () => Promise<void>, update: (data: PrintOverview) => void) {
    const journal = readJournal(batch, pending);
    const checkpoint = () => {
      keep(batch, journal);
      unfinished.add(batch.key);
      Object.assign(pending, journal.requests);
    };
    const clear = () => {
      localStorage.removeItem(`${STORAGE}:${batch.key}`);
      unfinished.delete(batch.key);
      for (const key of batch.keys) delete pending[key];
    };
    if (!journal.savedAt && unfinished.has(batch.key)) {
      clear();
      throw new Error('Another tab finished or stopped this batch. Check Sent labels.');
    }
    if (retryStop !== !!journal.stop) throw new Error('Another tab changed this batch. Check Sent labels.');
    const key = await repeatKey(batch, publicUrl);
    if (!journal.stop) {
      if (!await confirmRepeat(batch, journal, key) || left) return change(id, { step: 'choosing' });
      change(id, { step: 'sending', sent: 0, problem: undefined });
      stop = () => {
        if (current(id).step !== 'sending') return;
        active?.abort();
        journal.stop = true;
        change(id, { step: 'stopping' });
        try {
          checkpoint();
        } catch (failure) {
          change(id, { problem: messageOf(failure) });
        }
      };
      checkpoint();
      for (const key of batch.keys) delete legacy[key];
      try {
        await deliver(id, { ...batch, requests: journal.requests }, publicUrl, checkpoint, signal);
      } catch (failure) {
        if (!journal.stop) throw failure;
      }
    }
    if (journal.stop) {
      change(id, { step: 'stopping', problem: undefined });
      const attempted = Object.values(journal.requests).map(({ request }) => request);
      for (const requests of batches(attempted)) {
        const overview = await api.answerJobs({ answer: 'stop', requests });
        if (!left) update(overview);
      }
      clear();
      change(id, { step: 'stopped' });
    } else {
      clear();
      change(id, { step: 'sent' });
      if (!left) void load();
      try {
        localStorage.setItem(STORAGE, JSON.stringify({ key, at: Date.now() }));
      } catch {
        return;
      }
    }
  }

  async function send(batch: Batch, retryStop: boolean, publicUrl: string, load: () => Promise<void>, update: (data: PrintOverview) => void) {
    if (left || active) return;
    active = new AbortController();
    change(id, { step: 'confirming', sent: 0 });
    const { signal } = active;
    const done = sending('your labels');
    try {
      await exclusive(async () => {
        if (!left) await run(batch, retryStop, signal, publicUrl, load, update);
      });
    } catch (failure) {
      change(id, { step: 'failed', problem: messageOf(failure) });
    } finally {
      done();
      active = undefined;
      stop = () => {};
      if (left) forget(id);
    }
  }

  return {
    id, send, status, stop: () => stop(),
    choose: (override: ItemLabel) => change(id, { override }),
    choosePrinter: (printerId: number) => change(id, { printerId }),
    leave() {
      left = true;
      if (!active) forget(id);
    },
  };
}

export function useDelivery() {
  const [legacy] = useDraft<Requests>('print requests', {}, restoreRequests);
  const [owner] = useState(() => sender(legacy));
  useLayoutEffect(() => owner.leave, [owner]);
  const { step, sent, jobs, problem, override, printerId } = useStore(deliveries).get(owner.id) ?? start;
  return {
    ...owner, sent, jobs, error: problem, override, printerId,
    busy: step === 'confirming' || step === 'sending' || step === 'stopping',
    canStop: step === 'sending',
  };
}

const additions = new Map<symbol, Batch>();
export type NewLabel = Batch & Progress & { isSending: boolean };

export async function sendNewLabel(batch: Batch) {
  const { id } = batch;
  const { step } = current(id);
  if (step === 'sending' || step === 'sent') return;
  additions.set(id, batch);
  change(id, { step: 'sending' });
  reloadChanged();
  try {
    const { publicUrl } = await api.session();
    await deliver(id, batch, publicUrl, () => {});
    change(id, { step: 'sent', problem: undefined });
  } catch (failure) {
    change(id, { step: 'failed', problem: failure instanceof NoConnection ? 'There is no connection.' : messageOf(failure) });
  }
  reloadChanged();
}

export function forgetNewLabel({ id }: Batch) {
  additions.delete(id);
  forget(id);
  reloadChanged();
}

export function unsentLabels() {
  const steps = [...additions.keys()].map((id) => current(id).step);
  return { sending: steps.includes('sending'), failed: steps.includes('failed') };
}

export function useNewLabels(): NewLabel[] {
  const all = useStore(deliveries);
  return [...additions.values()].map((batch) => {
    const progress = all.get(batch.id) ?? current(batch.id);
    return { ...batch, ...progress, isSending: progress.step === 'sending' };
  });
}
