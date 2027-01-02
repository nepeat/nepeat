import { createStore, useStore } from '@aislop/frontend/store';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { containsPieceLabel, isFnsku, pieceLabel, retailKey } from '../shared/amazon.js';
import { readAddressed } from '../shared/codes.js';
import type { FlowInput, FlowResult } from '../shared/flow.js';
import { builtInRules, guessCode, isNvidiaPart, isProductCode } from '../shared/label-rules.js';
import type { Lot } from '../shared/lots.js';
import { nameWithShelf, tagged } from '../shared/names.js';
import { retailNumbers, type Order, type OrderLine } from '../shared/orders.js';
import { savedLabelLength, type LabelLength } from '../shared/printing.js';
import type { BinColor, Reference, Thing } from '../shared/types.js';
import { plainNumber, unitKey } from '../shared/units.js';
import { api, NoConnection, Refused } from './api.js';
import { forAccount } from './account-storage.js';
import { labelledPiece, productCode, readFlowPhoto, type FlowUnit } from './flow-photos.js';
import { messageOf } from './hooks.js';
import { linesOf } from './lines.js';
import { batchOf } from './printing/batch.js';
import { sendQueuedLabel } from './printing/new-label.js';
import { RETURNED } from './returns.js';

interface Target {
  into: Reference;
  version: string;
  print: LabelLength | null;
  printerId?: number;
}

export interface Draft extends Target {
  key: string;
  line: number | null;
  serial: string;
  extra: string;
  productCode?: string;
  quantity: number | null;
  foodLot?: Omit<Lot, 'quantity'>;
  problem?: string;
  existing?: FlowResult;
}

export interface Receipt extends FlowResult {
  key: string;
  line: number;
  piece?: string;
}

type Selection = number | string | null;

type Job = { key: string } & (
  | ({ kind: 'photo'; file: Blob; next?: Selection } & Target)
  | { kind: 'checkPiece'; identifier: string }
  | { kind: 'identify'; draft: Draft }
  | { kind: 'save'; draft: Draft; input: FlowInput }
  | { kind: 'undo'; receipt: string }
  | { kind: 'bin'; name: string; parent: string | null; binColor: BinColor | null }
  | { kind: 'print'; thing: Reference; length: LabelLength; printerId?: number }
);

export interface Flow {
  bin: Reference | null;
  print: LabelLength | null;
  printerId?: number;
  next: Selection;
  /** A product that was scanned while several pieces waited for theirs. */
  loose?: string | undefined;
  jobs: Job[];
  checks: Draft[];
  done: Receipt[];
  note: string;
}

export const startFlow = (): Flow => ({ bin: null, next: null, print: null, jobs: [], checks: [], done: [], note: '' });
export type Edit = (flow: Flow) => void;
export type Update = (edit: Edit, committed?: () => void) => Promise<void>;
export const reference = (thing: Thing): Reference => ({ id: thing.id, name: nameWithShelf(thing), code: thing.code });
export const key = () => crypto.randomUUID();

export function chooseBin(flow: Flow, bin: Thing) {
  flow.bin = reference(bin);
  flow.next = null;
  delete flow.loose;
  flow.note = '';
}

export const target = (flow: Flow, order: Order): Target => ({
  into: flow.bin!, version: order.version!, print: flow.print, printerId: flow.printerId,
});

export function productLines(lines: OrderLine[], code: string) {
  const key = retailKey(code);
  return lines.filter((line) => retailNumbers(line).some((number) => retailKey(number) === key));
}

function matching(lines: OrderLine[], parts: string[]) {
  const numbers = parts.map(plainNumber).filter(Boolean);
  return lines.filter(({ product, description }) => {
    const known = product ? [...product.partNumbers, product.model, product.name] : [];
    return [...known, ...description.split(/\s+/)].some((value) => numbers.includes(plainNumber(value)));
  });
}

/** Makers whose part numbers have a form of their own, so that two of them can be compared. */
const makerOf = (part: string) => isNvidiaPart(part.toUpperCase()) ? 'NVIDIA' : /^0[A-Z0-9]{5}$/i.test(part) ? 'Dell' : null;

/** What to ask when a part number on the label says that this is something else than what the line has. */
function contradiction({ product }: OrderLine, parts: string[]) {
  for (const part of parts) {
    const maker = makerOf(part);
    const known = maker ? product?.partNumbers.filter((number) => makerOf(number) === maker) : [];
    if (known?.length) return `The label says ${part}, but this line is for ${known.join(' or ')}. Check the line.`;
  }
  return null;
}

/** A part number that was scanned chooses the line of the next unit only. */
export function takeNext(flow: Flow, shown: Flow) {
  const { next } = flow;
  const visible = next === shown.next && flow.bin?.id === shown.bin?.id;
  flow.next = null;
  if (next || flow.loose) flow.note = '';
  delete flow.loose;
  return visible ? next : null;
}

export function submit(flow: Flow, draft: Draft, link?: string, received?: number) {
  const { line, into, version, quantity, serial, extra } = draft;
  if (!line) return;
  const common = { line, parent: into.id, version };
  const input: FlowInput = quantity === null
    ? { ...common, as: 'asset', serialNumber: serial.trim(), identifiers: linesOf(extra), ...(link && { link }) }
    : { ...common, as: 'consumable', quantity, received, ...(draft.foodLot && { foodLot: draft.foodLot }) };
  flow.jobs.push({ kind: 'save', key: quantity === null ? key() : draft.key, draft, input });
}

const repeated = 'Same piece. Nothing added.';

const isWaiting = (draft: Draft, into: Reference) =>
  draft.into.id === into.id && !draft.productCode && !draft.serial && pieceLabel(draft.extra) !== null;

export function selectProduct(flow: Flow, order: Order, product: string, into: Reference, piece?: Draft) {
  delete flow.loose;
  const lines = productLines(order.lines, product);
  if (!lines.length) {
    flow.note = `No order line matches ${product}.`;
    return;
  }
  const pieces = flow.checks.filter((draft) => isWaiting(draft, into));
  if (!piece && pieces.length > 1 && order.lines.length > 1) {
    flow.next = null;
    flow.loose = product;
    flow.note = `${pieces.length} pieces wait for their product. Which one is ${product}?`;
    return;
  }
  const waiting = piece ?? pieces[0];
  const only = lines.length === 1 ? lines[0] : null;
  if (waiting) {
    waiting.productCode = product;
    waiting.line = only?.id ?? null;
    delete waiting.problem;
    flow.note = '';
  } else {
    flow.next = product;
    flow.note = `${only ? `${only.description} · ` : ''}${product}. Scan the piece label or serial number.`;
  }
}

export function found(flow: Flow, order: Order, units: FlowUnit[], to: Target, suggested: Selection = null) {
  const first = units[0];
  if (first && !first.serialNumber && !first.identifiers.length && first.partNumbers[0]) {
    return selectProduct(flow, order, first.partNumbers[0], to.into);
  }
  const drafts = units.map(({ serialNumber, identifiers, partNumbers, review, question }) => {
    const piece = !serialNumber && identifiers.length === 1 && pieceLabel(identifiers[0]!);
    const product = partNumbers.find(isProductCode) ?? (units.length === 1 && typeof suggested === 'string' ? suggested : null);
    const matches = product ? productLines(order.lines, product) : matching(order.lines, partNumbers);
    const only = order.lines.length === 1 ? order.lines[0]!.id : null;
    const fallback = typeof suggested === 'number' ? suggested : only;
    const line = matches.length === 1 ? matches[0]!.id : matches.length || piece || product ? null : fallback;
    const supposed = matches.length ? undefined : order.lines.find(({ id }) => id === line);
    const doubt = supposed && contradiction(supposed, partNumbers);
    const draft: Draft = {
      ...to, key: key(), serial: serialNumber, extra: identifiers.join('\n'), quantity: null, line,
      ...(product && { productCode: product }),
    };
    if (to.version !== order.version) draft.problem = 'The order changed. Check the line.';
    else if (product && !matches.length) {
      draft.problem = `No order line matches ${product}.`;
      if (piece && !piece.gtin) delete draft.productCode;
    }
    else if (doubt) draft.problem = doubt;
    else if (question || (review && !piece)) draft.problem = question ?? 'Check which numbers belong together.';
    else if (!line && !piece) draft.problem = 'Which line does this belong to?';
    return draft;
  });
  const over = new Map<number, number>();
  if (drafts.length > 1) {
    for (const line of order.lines) {
      const distinct = new Set(drafts.filter((other) => other.line === line.id).map((other) => unitKey(other.serial || other.extra)));
      for (const arrival of line.arrivals) distinct.delete(unitKey(arrival.serialNumber));
      const left = line.quantity - line.received;
      if (distinct.size > left) over.set(line.id, left);
    }
  }
  for (const draft of drafts) {
    if (draft.line && over.has(draft.line)) draft.problem = `Only ${over.get(draft.line)} left on this line. Choose what to receive.`;
    if (!draft.serial && pieceLabel(draft.extra)) {
      const identifier = draft.extra;
      const pending = flow.checks.find((entry) => entry.extra === identifier);
      if (pending || flow.done.some((entry) => entry.piece === identifier) ||
          flow.jobs.some((job) => job.kind === 'save' && job.draft.extra === identifier)) {
        if (pending && !pending.productCode && draft.productCode && pending.into.id === to.into.id) {
          selectProduct(flow, order, draft.productCode, to.into, pending);
        }
        flow.note = repeated;
        continue;
      }
      flow.note = '';
      flow.checks.push(draft);
      if (order.lines.some((line) => line.received)) flow.jobs.push({ kind: 'checkPiece', key: draft.key, identifier });
    } else if (draft.productCode) flow.checks.push(draft);
    else if (draft.problem || !draft.line || !draft.serial) flow.jobs.push({ kind: 'identify', key: key(), draft });
    else submit(flow, draft);
  }
}

export async function scan(order: Order, code: string, shown: Flow): Promise<Edit> {
  const piece = pieceLabel(code);
  const product = productCode(code);
  if (piece || product || isFnsku(code) || containsPieceLabel(code)) return (flow) => {
    const next = takeNext(flow, shown);
    if (piece) found(flow, order, [labelledPiece(piece)], target(shown, order), next);
    else if (product) selectProduct(flow, order, product, shown.bin!);
    else if (isFnsku(code)) flow.note = 'That is an Amazon stock label. Scan the product barcode or ASIN.';
    else flow.note = 'Check the piece label and scan it again.';
  };
  const readings = await builtInRules.read([{ text: code, format: '', box: { x: 0, y: 0, width: 0, height: 0 } }]);
  const values = (field: string) => readings.flatMap((each) => each.field === field ? [each.value] : []);
  const serials = values('serialNumber');
  const parts = [...values('partNumber'), ...values('model')];
  const matches = matching(order.lines, [code, ...parts]);
  const extra = values('identifier');
  return (flow) => {
    if (!flow.bin) return;
    const next = takeNext(flow, shown);
    if (serials.length === 0 && (matches.length || parts.length)) {
      flow.next = matches.length === 1 ? matches[0]!.id : null;
      flow.note = `${matches.length === 1 ? matches[0]!.description : 'That identifies a type, not one unit'}. Scan the serial number.`;
      return;
    }
    if (!serials.length && !extra.length && !readAddressed(code) && !guessCode({ text: code }, location.host).some(({ field }) => field)) {
      flow.note = 'That does not look like a serial number. Scan the serial number on the label.';
      return;
    }
    const serialNumber = serials[0] ?? (extra.length ? '' : code);
    found(flow, order, [{
      serialNumber, identifiers: [...extra, ...serials.slice(1)], partNumbers: parts,
      review: serials.length > 1 || !serialNumber,
    }], target(shown, order), next);
  };
}

async function perform(job: Job, order: Order): Promise<Edit> {
  switch (job.kind) {
    case 'checkPiece': {
      const matches = await api.scan(job.identifier);
      const received = order.lines.some((line) => line.arrivals.some((arrival) => matches.some((match) => match.id === arrival.id)));
      return (flow) => {
        if (!received || !flow.checks.some((draft) => draft.key === job.key)) return;
        flow.checks = flow.checks.filter((draft) => draft.key !== job.key);
        flow.note = repeated;
      };
    }
    case 'identify': {
      const { draft } = job;
      const matches = await api.scan(draft.serial || draft.extra);
      const match = matches.length === 1 && matches[0]!.type === 'asset' ? matches[0] : null;
      const lines = match?.product && !draft.line ? order.lines.filter((line) => line.product?.id === match.product!.id) : [];
      const line = draft.line ?? (lines.length === 1 ? lines[0]!.id : null);
      return (flow) => {
        if (match && line && draft.version === order.version) {
          submit(flow, { ...draft, line, serial: match.code, extra: [draft.serial, draft.extra].filter(Boolean).join('\n') });
        } else {
          flow.checks.push(draft);
        }
      };
    }
    case 'photo': {
      const units = await readFlowPhoto(job.file);
      return (flow) => {
        if (!units.length) {
          flow.note = 'No labels found. Try a closer photo or type a number.';
          return;
        }
        const later = flow.jobs;
        flow.jobs = [];
        const next = job.next ?? (flow.bin?.id === job.into.id ? takeNext(flow, flow) : null);
        found(flow, order, units, { into: job.into, version: job.version, print: job.print, printerId: job.printerId }, next);
        flow.jobs.push(...later);
      };
    }
    case 'bin': {
      const bin = await api.create({ type: 'bin', portable: true, name: job.name, parent: job.parent, binColor: job.binColor }, job.key);
      return (flow) => chooseBin(flow, bin);
    }
    case 'undo':
      await api.undoReceipt(order.id, job.receipt, job.key);
      return (flow) => {
        const receipt = flow.done.find(({ key }) => key === job.receipt);
        flow.done = flow.done.filter(({ key }) => key !== job.receipt);
        flow.jobs = flow.jobs.filter((each) => each.kind !== 'print' || each.thing.id !== receipt?.thing.id);
        flow.note = 'Receipt undone.';
      };
    case 'print': {
      const [{ thing }, { publicUrl }, { printers, defaultItemLabel }] = await Promise.all([api.detail(job.thing.id), api.session(), api.printing()]);
      const printer = printers.find(({ id }) => id === job.printerId);
      if (!printer) throw new Error('Printer not found. Choose another under Labels, then try again.');
      const batch = batchOf([{ thing, design: undefined, request: job.key }], printer, job.length, {}, defaultItemLabel);
      await sendQueuedLabel(batch, publicUrl);
      return (flow) => { flow.note = `Label sent for ${tagged(job.thing)} to ${printer.name}.`; };
    }
    case 'save': {
      const result = await api.receiveInFlow(order.id, job.input, job.key);
      return (flow) => {
        if (result.status === 'existing') {
          flow.checks.push({ ...job.draft, existing: result });
        } else if (result.status === 'duplicate') {
          flow.note = pieceLabel(job.draft.extra) ? repeated : `${result.serialNumber || tagged(result.thing)} is already on an order. Nothing added.`;
        } else {
          const piece = pieceLabel(job.draft.extra)?.identifier;
          flow.done.unshift({ ...result, key: job.key, line: job.input.line, ...(piece && { piece }) });
          flow.note = '';
          if (job.draft.print) {
            flow.jobs.push({ kind: 'print', thing: result.thing, length: job.draft.print, printerId: job.draft.printerId, key: key() });
          }
        }
      };
    }
  }
}

let opening: Promise<IDBDatabase> | undefined;
function openStore(): Promise<IDBDatabase> {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(forAccount('binventory-receiving'), 1);
    open.onupgradeneeded = () => open.result.createObjectStore('orders');
    open.onsuccess = () => {
      open.result.onclose = () => { opening = undefined; };
      resolve(open.result);
    };
    open.onerror = () => {
      opening = undefined;
      reject(open.error);
    };
  });
}

interface Pending {
  jobs: number;
  checks: number;
  failure?: string | undefined;
}

const pending = createStore<Map<number, Pending>>()(() => new Map());
export const useDeliveries = () => useStore(pending);
const running = new Set<number>();
const retries = new Map<number, ReturnType<typeof setTimeout>>();
const changes = new EventTarget();

function report(id: number, flow: Flow, failure?: string) {
  const next = new Map(pending.getState());
  const jobs = flow.jobs.length;
  const checks = flow.checks.length;
  if (jobs || checks) next.set(id, { jobs, checks, failure: jobs ? failure : undefined });
  else next.delete(id);
  pending.setState(next, true);
  changes.dispatchEvent(new CustomEvent(String(id), { detail: flow }));
}

function change(db: IDBDatabase, order: number, edit?: Edit): Promise<Flow> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('orders', 'readwrite');
    const store = transaction.objectStore('orders');
    const read = store.get(order);
    let flow: Flow;
    read.onsuccess = () => {
      flow = (read.result as Flow | undefined) ?? startFlow();
      if (flow.print) flow.print = savedLabelLength(flow.print);
      if (!edit) return;
      edit(flow);
      store.put(flow, order);
    };
    transaction.oncomplete = () => {
      report(order, flow, pending.getState().get(order)?.failure);
      resolve(flow);
    };
    transaction.onabort = () => reject(transaction.error);
  });
}

async function processJob(current: Job, order: Order): Promise<Edit> {
  try {
    return await perform(current, order);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return (flow) => {
      if (current.kind === 'save' || current.kind === 'identify') {
        const draft = { ...current.draft, problem: messageOf(error) };
        delete draft.existing;
        flow.checks.push(draft);
      } else flow.note = messageOf(error);
    };
  }
}

async function deliver(id: number, order?: Order) {
  if (running.has(id)) return;
  running.add(id);
  clearTimeout(retries.get(id));
  retries.delete(id);
  const state = pending.getState().get(id);
  if (state?.failure) pending.setState((all) => new Map(all).set(id, { ...state, failure: undefined }), true);
  const send = async () => {
    const db = await openStore();
    let flow = await change(db, id);
    while (flow.jobs.length) {
      const current = flow.jobs[0]!;
      if (!order || current.kind === 'photo' || current.kind === 'identify' || current.kind === 'checkPiece') {
        order = await api.order(id);
      }
      const edit = await processJob(current, order);
      flow = await change(db, id, (latest) => {
        if (latest.jobs[0]?.key !== current.key) return;
        latest.jobs.shift();
        edit(latest);
      });
    }
  };
  try {
    if (navigator.locks) await navigator.locks.request(forAccount(`delivery:${id}`), send);
    else await send();
  } catch (error) {
    const next = new Map(pending.getState());
    const state = next.get(id);
    if (state?.jobs) {
      next.set(id, { ...state, failure: messageOf(error) });
      pending.setState(next, true);
      if (error instanceof NoConnection) retries.set(id, setTimeout(() => {
        if (pending.getState().get(id)?.failure) void deliver(id);
      }, 5000));
    }
  } finally {
    running.delete(id);
    const state = pending.getState().get(id);
    if (state?.jobs && !state.failure) void deliver(id);
  }
}

export async function discardDelivery(id: number) {
  const db = await openStore();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction('orders', 'readwrite');
    transaction.objectStore('orders').delete(id);
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  report(id, startFlow());
}

export function resumeReceiving() {
  const retry = () => {
    for (const id of pending.getState().keys()) void deliver(id);
  };
  addEventListener('online', retry);
  addEventListener(RETURNED, retry);
  void openStore().then((db) => {
    const read = db.transaction('orders').objectStore('orders').openCursor();
    read.onsuccess = () => {
      const cursor = read.result;
      if (!cursor) return;
      const id = Number(cursor.key);
      const flow = cursor.value as Flow;
      if (flow.jobs.length || flow.checks.length) report(id, flow);
      if (flow.jobs.length) void deliver(id);
      cursor.continue();
    };
  }).catch(() => {});
}

export function useReceiving(order: Order) {
  const [flow, show] = useState<Flow>();
  const [storageError, setStorageError] = useState<string>();
  const failure = useDeliveries().get(order.id)?.failure;
  const update = useCallback(async (edit?: Edit, committed?: () => void) => {
    try {
      const next = await change(await openStore(), order.id, edit);
      setStorageError(undefined);
      committed?.();
      if (next.jobs.length && !pending.getState().get(order.id)?.failure) void deliver(order.id, order);
    } catch {
      setStorageError('Could not save on this device. Check free storage, then try again.');
    }
  }, [order]);
  useEffect(() => {
    const refresh = (event: Event) => show((event as CustomEvent<Flow>).detail);
    const resume = () => void update();
    changes.addEventListener(String(order.id), refresh);
    addEventListener(RETURNED, resume);
    resume();
    return () => {
      changes.removeEventListener(String(order.id), refresh);
      removeEventListener(RETURNED, resume);
    };
  }, [update]);
  return { flow, update, storageError, failure, retry: () => void deliver(order.id, order) };
}
