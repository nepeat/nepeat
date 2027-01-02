import type { Activity } from '../shared/activity.js';
import type { PaceReport } from '../shared/pace.js';
import { privateSearch } from '../shared/pairing.js';
import type { AssistantInput, AssistantQuestion, AssistantToken } from '../shared/assistants.js';
import type {
  CountInput,
  Disposal,
  FactoryLogin,
  LiquidateInput,
  MoveInput,
  MoveItemsInput,
  NoteChange,
  NoteItemsInput,
  OrganizerInput,
  PickInput,
  ProductInput,
  RestockInput,
  StockCount,
  ShelvesInput,
  StockChanges,
  ThingInput,
  SplitInput,
  ThingPatch,
  UndoMoveInput,
  UndoNotes,
} from '../shared/inputs.js';
import { ATTRIBUTE_HISTORY_HEADER, DAY_HEADER, LOT_HISTORY_HEADER, PAGE_HEADER, SUBJECT_HISTORY_HEADER } from '../shared/changes.js';
import { today, type LotChange, type LotRestock } from '../shared/lots.js';
import type { AdminOverview, HouseholdAction, ManagedPerson, StartInvites } from '../shared/operator.js';
import type { HouseholdSignIn, HouseholdSignInInput, RemovedPerson } from '../shared/household-sign-in.js';
import type { GivenRole, HouseholdChange } from '../shared/households.js';
import { accountId, householdId } from './account-storage.js';
import type { ZebraFleet, ZebraRequest, ZebraStatus } from '../shared/zebra.js';
import type { Attribute, AttributeType } from '../shared/attributes.js';
import type { LookupResult } from '../shared/lookup.js';
import type { FlowInput, FlowResult } from '../shared/flow.js';
import type { HintInput, HintMatch } from '../shared/hints.js';
import type { RackCorrection, RackInput } from '../shared/rack-photo.js';
import type { Suggestion, SuggestionChoice } from '../shared/suggestions.js';
import type { GatherAction, GatherPreview } from '../shared/gather.js';
import type { PickAddition, PickChange, PickList, PickSummary } from '../shared/picks.js';
import type { Order, OrderDraft, OrderInput, OrderSummary, ReceiveInput } from '../shared/orders.js';
import type { Invoice, InvoiceSummary, PairInput } from '../shared/invoices.js';
import { PAGES_HEADER, type Page } from '../shared/pages.js';
import type { ReturnCheckInput, ReturnOrder } from '../shared/return-checks.js';
import type { LabelContent } from '../shared/picture.js';
import type { AnswerInput, CustomBatch, ItemLabel, LabelLength, LabelPair, PrintBatch, PrintedLabel, PrintOverview, SendLabelInput } from '../shared/printing.js';
import type { PrinterInput, PrinterTarget } from '../shared/printers.js';
import type { ConfirmedInput, Script, ScriptInput, ScriptProposal, Trial, TrialInput } from '../shared/scripts.js';
import { MAX_CODES, type ConfirmedLabel, type LabelMode, type LabelReading, type PhotoService } from '../shared/label-values.js';
import type { LabelCode } from '../shared/labels.js';
import type { LoanReturn, LoanTerms } from '../shared/loans.js';
import type {
  ActivityEvent,
  CountedProduct,
  CountResult,
  FileKind,
  HistoryEvent,
  SubjectEvent,
  Household,
  HouseholdInvite,
  HouseholdTag,
  InvalidCodes,
  NewInvite,
  List,
  Overview,
  RackView,
  OwnAccount,
  ProductDetail,
  Session,
  Thing,
  ThingDetail,
} from '../shared/types.js';
import type { Cat, CatChange } from '../shared/cat.js';
import { keepDrafts, sending } from './reload.js';
import { endDrafts } from './draft-storage.js';

export const SAVED = 'binventory:saved';
export const LABEL_SENT = 'binventory:label-sent';

/** The name of this page while it is open. */
export const PAGE = crypto.randomUUID();

let isLeaving = false;

/**
 * Does what ends this session, then opens /. A list that is refused in the meantime must not reload this page instead.
 * When the server asks for a fresh sign-in first, nothing has ended, and that is opened.
 */
export async function leaveAfter(work: () => Promise<{ location: string } | void>): Promise<void> {
  isLeaving = true;
  let first: { location: string } | void;
  try {
    first = await work();
  } catch (error) {
    isLeaving = false;
    throw error;
  }
  if (first) {
    isLeaving = false;
    return location.assign(first.location);
  }
  endDrafts();
  location.assign('/');
}

/** After the server has ended this session. In another window, the same person may have signed in again. */
export async function checkSession(): Promise<void> {
  await api.session().catch(() => undefined);
}

/** The request may still have arrived, if only its answer was lost. */
export class NoConnection extends Error {}
export class Refused extends Error {}
export class NotFound extends Refused {}
export class Conflict extends Refused {}
export class RetiredLabel extends Refused {}
export class PairingWarning extends Refused {}

interface RequestOptions {
  pages?: number;
  requestId?: string;
  keepalive?: boolean;
  signal?: AbortSignal;
}

function call<T>(method: string, path: string, body?: BodyInit, contentType?: string, options: RequestOptions = {}): Promise<T> {
  const result = request<T>(method, path, body, contentType, options);
  if (method === 'GET' || /^\/api\/(lookup|scripts\/(try|offer)|cat\/visit)\b/.test(path)) return result;
  const what = path.includes('/files?kind=photo') ? 'your photo'
    : path.includes('/files?') ? 'your file'
    : path === '/api/print/jobs' ? 'your labels'
    : /\/(pick|restock|stock)$/.test(path) ? 'your Take and Stow changes'
    : path === '/api/labels' || path === '/api/receipt-reading' ? 'your request'
    : 'your save';
  return result.finally(sending(what));
}

/** With `keepalive`, a small request still arrives when the page is closed right after it. */
async function request<T>(method: string, path: string, body?: BodyInit, contentType?: string, options: RequestOptions = {}): Promise<T> {
  const { requestId, keepalive = false, signal } = options;
  const lookup = path.startsWith('/api/lookup');
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      body: body ?? null,
      keepalive,
      signal,
      ...(lookup && { redirect: 'error', referrerPolicy: 'origin' }),
      headers: {
        'x-requested-with': 'XMLHttpRequest',
        ...(accountId && { 'x-binventory-user': accountId }),
        ...(householdId && { 'x-binventory-household': householdId }),
        [PAGE_HEADER]: PAGE,
        [ATTRIBUTE_HISTORY_HEADER]: '1',
        [LOT_HISTORY_HEADER]: '1',
        [SUBJECT_HISTORY_HEADER]: '1',
        [DAY_HEADER]: today(),
        ...(options.pages && { [PAGES_HEADER]: String(options.pages) }),
        ...(contentType && { 'content-type': contentType }),
        ...(requestId && { 'idempotency-key': requestId }),
      },
    });
  } catch {
    throw new NoConnection(requestId ? 'No connection. Try this save again to check whether it went through.' : 'No connection.');
  }
  const isEnded = response.headers.get('x-binventory-access') === 'ended';
  if ((isEnded || response.status === 401) && !isLeaving) keepDrafts();
  if (isEnded) {
    location.replace(isLeaving ? '/' : response.status === 403 ? `/?ended=1&household=${householdId}` : '/?ended=1');
    return new Promise<never>(() => undefined);
  }
  if (response.status === 401) {
    if (isLeaving) location.assign('/');
    else location.reload();
    return new Promise<never>(() => undefined);
  }
  if (!isLeaving && response.ok && method !== 'GET' && !path.startsWith('/api/print') && !lookup && path !== '/api/search' && path !== '/api/cat/visit') dispatchEvent(new Event(SAVED));
  if (response.ok && method === 'POST' && (path === '/api/print/jobs' || path === '/api/print/batch')) dispatchEvent(new Event(LABEL_SENT));
  if (response.status === 204) return undefined as T;
  const json = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (response.status === 404 && json?.error) throw new NotFound(json.error);
  if (response.status === 409 && json?.error) throw new Conflict(json.error);
  if (response.status === 410 && path === '/api/print/jobs' && json?.error) throw new RetiredLabel(json.error);
  if (response.status === 422 && json?.error) throw new PairingWarning(json.error);
  if (response.status >= 400 && response.status < 500 && json?.error) throw new Refused(json.error);
  if (!response.ok || !json) throw new Error(json?.error ?? 'The server did not answer as expected.');
  return json;
}

const get = <T>(path: string) => call<T>('GET', path);
const paged = <T>(path: string, pages: number) => call<T>('GET', path, undefined, undefined, { pages });
async function list<T>(path: string, pages: number): Promise<Page<T>> {
  const result = await paged<Page<T> | T[]>(path, pages);
  return Array.isArray(result) ? { rows: result, total: result.length } : result;
}
const matches = (query: string, pages: number, scanned = false, oneOffs = false, places = false, except?: string, tag?: string) =>
  privateSearch(query)
    ? call<Page<Thing>>('POST', '/api/search', JSON.stringify({ query, scanned, oneOffs, places, except, tag }), 'application/json', { pages })
    : list<Thing>(`/api/search?q=${encodeURIComponent(query)}${scanned ? '&scanned' : ''}${oneOffs ? '&oneOffs' : ''}${places ? '&places' : ''}${except ? `&except=${encodeURIComponent(except)}` : ''}${tag ? `&tag=${encodeURIComponent(tag)}` : ''}`, pages);
const remove = (path: string, version?: string, requestId?: string) =>
  call<void>('DELETE', version ? `${path}?version=${encodeURIComponent(version)}` : path, undefined, undefined, { requestId });
const send = <T>(method: string, path: string, body: unknown, requestId?: string, keepalive?: boolean) =>
  call<T>(method, path, JSON.stringify(body), 'application/json', { requestId, keepalive });
const upload = (path: string, file: Blob) =>
  call<{ id: string }>('POST', path, file, file.type || 'application/octet-stream');

const service = () => document.documentElement.dataset['service']!;

export const api = {
  cat: () => get<{ cat: Cat | null }>('/api/cat'),
  visitCat: () => request<{ cat: Cat | null; snack: boolean; up: boolean }>('PUT', '/api/cat/visit', '{}', 'application/json'),
  changeCat: (input: CatChange) => send<void>('PUT', '/api/cat', input, crypto.randomUUID()),
  service: () => get<AdminOverview>(service()),
  serviceBuild: () => get<string>(`${service()}/build`),
  servicePeople: () => get<ManagedPerson[]>(`${service()}/people`),
  startInvites: (limit: number) => get<StartInvites>(`${service()}/invites?limit=${limit}`),
  startInvite: () => call<NewInvite>('POST', `${service()}/invites`),
  cancelStart: (id: number) => remove(`${service()}/invites/${id}`),
  setPremium: (id: number, premium: boolean) => send<void>('PUT', `${service()}/homes/${id}/premium`, { premium }),
  allowOwnSignIn: (id: number, allowed: boolean) => send<void>('PUT', `${service()}/homes/${id}/sign-in`, { allowed }),
  manageHome: (id: number, action: HouseholdAction) => send<void>('PUT', `${service()}/homes/${id}`, { action }),
  zebras: () => get<ZebraFleet>('/api/print/zebra'),
  setupZebra: (daemonId: number, request: ZebraRequest, sealed: string | null = null) =>
    send<ZebraStatus>('POST', '/api/print/zebra', { daemonId, request, sealed }),
  session: () => get<Session>('/api/session'),
  switchHousehold: (id: number) => call<void>('PUT', `/api/session/household/${id}`),
  signOut: () => call<void>('POST', '/auth/sign-out'),
  account: () => get<OwnAccount>('/api/account'),
  assistants: () => get<AssistantToken[]>('/api/assistants'),
  assistantQuestion: (ticket: string) => send<AssistantQuestion>('POST', '/oauth/question', { ticket }),
  answerAssistant: (ticket: string, allow: AssistantInput | null, household: number) =>
    send<{ location: string }>('POST', '/oauth/answer', { ticket, allow, household }),
  revokeAssistant: (id: number) => remove(`/api/assistants/${id}`),
  household: () => get<Household>('/api/household/people'),
  invites: (limit: number, onlyOpen: boolean) => get<Page<HouseholdInvite>>(`/api/household/invites?limit=${limit}${onlyOpen ? '&open=1' : ''}`),
  changeHousehold: (input: HouseholdChange) => send<void>('POST', '/api/household', input, crypto.randomUUID()),
  invite: (role: GivenRole) => send<NewInvite>('POST', '/api/household/invites', { role }),
  cancelInvite: (id: number) => remove(`/api/household/invites/${id}`),
  removePerson: (id: number) => call<void>('DELETE', `/api/household/people/${id}`, undefined, undefined, { requestId: crypto.randomUUID() }),
  invalidCodes: (before: string) => get<InvalidCodes>(`${service()}/invalid-codes${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  addLogin: (provider: string) => send<{ location: string }>('POST', '/auth/add-login', { provider }),
  removedPeople: () => get<RemovedPerson[]>('/api/household/removed'),
  letInAgain: (person: RemovedPerson) => send<void>('POST', '/api/household/removed', person),
  ownSignIn: () => get<HouseholdSignIn | null>('/api/household/sign-in'),
  /** These answer with nothing, or with where to sign in again first. */
  setOwnSignIn: (input: HouseholdSignInInput) => send<{ location: string } | undefined>('PUT', '/api/household/sign-in', input),
  turnOwnSignIn: (to: 'on' | 'off') => call<{ location: string } | undefined>('POST', `/api/household/sign-in/${to}`),
  removeOwnSignIn: () => call<{ location: string } | undefined>('DELETE', '/api/household/sign-in'),
  testOwnSignIn: () => send<{ location: string }>('POST', '/auth/test-provider', { household: Number(householdId) }),
  /** Nothing, or where to sign in again first. */
  removeLogin: (id: number) => call<{ location: string } | undefined>('DELETE', `/api/logins/${id}`),
  overview: () => get<Overview>('/api/overview'),
  /** The same with only the next places to count, because all of them are a lot. */
  home: () => get<Overview>('/api/overview?home'),
  suggestions: () => get<Suggestion[]>('/api/suggestions'),
  chooseSuggestions: (choice: SuggestionChoice, key: string) => send<void>('POST', '/api/suggestions', choice, key),
  lookup: (query: string, scanned: boolean, refine: boolean, signal: AbortSignal) =>
    call<LookupResult>('POST', refine ? '/api/lookup/refine' : '/api/lookup', JSON.stringify({ query, scanned }), 'application/json', { signal }),
  pickLists: () => get<PickSummary[]>('/api/picks'),
  pickList: (id: number) => get<PickList>(`/api/picks/${id}`),
  addPicks: (target: PickAddition['target'], items: PickAddition['items'], requestId: string) =>
    send<{ id: number }>('POST', '/api/picks', { target, items }, requestId),
  changePick: (id: number, change: PickChange, requestId: string) =>
    send<void>('POST', `/api/picks/${id}`, change, requestId, true),
  previewPicks: (id: number, revision: number, action: GatherAction) =>
    get<GatherPreview>(`/api/picks/${id}/preview?${new URLSearchParams(Object.entries({ ...action, revision }).map(([name, value]) => [name, String(value)]))}`),
  matches,
  search: async (query: string, scanned = false) => (await matches(query, 1, scanned)).rows,
  scan: (code: string) => privateSearch(code)
    ? send<Thing[]>('POST', '/api/search', { query: code, exact: true })
    : get<Thing[]>(`/api/scan?code=${encodeURIComponent(code)}`),
  list: (name: List, pages = 1) => list<Thing>(`/api/things?list=${name}`, pages),
  pace: () => get<PaceReport>(`/api/pace?${new URLSearchParams({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })}`),
  history: (before?: number, activity: Activity = 'all') => {
    const params = new URLSearchParams();
    if (before) params.set('before', String(before));
    if (activity !== 'all') params.set('activity', activity);
    return get<ActivityEvent[]>(`/api/history${params.size ? `?${params}` : ''}`);
  },
  subjectHistory: (path: string, pages: number) => list<SubjectEvent>(`/api/${path}/history`, pages),
  loans: () => get<Thing[]>('/api/loans'),
  borrowers: () => get<string[]>('/api/loans/borrowers'),
  lend: (id: string, input: LoanTerms & { version: string }, key: string) =>
    send<{ id: number }>('POST', `/api/loans/${id}`, input, key),
  returnLoan: (id: string, input: LoanReturn, key: string) => send<void>('POST', `/api/loans/${id}/return`, input, key),
  undoLoan: (id: string, input: { loan: number }, key: string) => send<void>('POST', `/api/loans/${id}/undo`, input, key),
  disposals: (before?: number) => get<HistoryEvent[]>(`/api/history?disposals=1${before ? `&before=${before}` : ''}`),
  dates: () => get<{ things: Thing[]; racks: RackView[] }>('/api/dates'),
  discard: (input: Disposal, requestId: string) => send<number[]>('POST', '/api/disposals', input, requestId),
  restore: (events: number[], requestId: string) => send<void>('POST', '/api/disposals/undo', { events }, requestId),
  detail: (thing: string, pages?: number) => pages ? paged<ThingDetail>(`/api/things/${thing}`, pages) : get<ThingDetail>(`/api/things/${thing}`),
  hints: (query: string, pages: number) => list<HintMatch>(`/api/hints?q=${encodeURIComponent(query)}`, pages),
  saveRack: (rack: string, input: RackInput, photo: Blob, requestId: string) => {
    const form = new FormData();
    form.set('input', JSON.stringify(input));
    form.set('photo', photo, 'rack.jpg');
    return call<{ photo: string }>('POST', `/api/things/${rack}/rack-photo`, form, undefined, { requestId });
  },
  undoRack: (rack: string, photo: string, requestId: string) =>
    send<void>('POST', `/api/things/${rack}/rack-photo/undo`, { photo }, requestId),
  adjustRack: (rack: string, input: RackCorrection, requestId: string) =>
    send<void>('POST', `/api/things/${rack}/rack-photo/adjust`, input, requestId),
  saveHint: (thing: string, input: HintInput, photo: Blob | undefined, requestId: string) => {
    const form = new FormData();
    form.append('input', JSON.stringify(input));
    if (photo) form.append('photo', photo, 'photo.jpg');
    return call<void>('POST', `/api/things/${thing}/hint`, form, undefined, { requestId });
  },
  saveScan: (id: number, { scan, still, replaces }: { scan: Blob; still: Blob; replaces?: string | undefined }, requestId: string) => {
    const form = new FormData();
    form.append('scan', scan, 'scan.glb');
    form.append('still', still, 'scan.webp');
    form.append('replaces', replaces ?? '');
    return call<void>('PUT', `/api/products/${id}/scan`, form, undefined, { requestId });
  },
  removeScan: (id: number, scan: string) => remove(`/api/products/${id}/scan/${scan}`),
  productManuals: (id: number) => get<Thing[]>(`/api/products/${id}/manuals`),
  setManual: (manual: string, target: { thing: string } | { product: number }, add: boolean, requestId: string) =>
    send<void>(add ? 'PUT' : 'DELETE', '/api/manuals', { manual, ...target }, requestId),
  attributes: () => get<Attribute[]>('/api/attributes'),
  addAttribute: (name: string, type: AttributeType, requestId: string) => send<Attribute>('POST', '/api/attributes', { name, type }, requestId),
  renameAttribute: (id: number, name: string, requestId: string) => send<Attribute>('PATCH', `/api/attributes/${id}`, { name }, requestId),
  removeAttribute: (id: number, things: number) => send<void>('DELETE', `/api/attributes/${id}`, { things }),
  factoryLogin: (thing: string) => get<FactoryLogin>(`/api/things/${thing}/factory-login`),
  create: (input: ThingInput, requestId: string) => send<Thing>('POST', '/api/things', input, requestId),
  /** Answers with each shelf, followed by its levels from the top down. */
  createShelves: (input: ShelvesInput, requestId: string) => send<Thing[]>('POST', '/api/shelves', input, requestId),
  update: (thing: string, patch: ThingPatch, requestId?: string) => send<Thing>('PATCH', `/api/things/${thing}`, patch, requestId),
  tags: () => get<HouseholdTag[]>('/api/tags'),
  changeTag: ({ id, name }: HouseholdTag, change: { rename: string } | { remove: true }, key: string) =>
    send<void>('POST', `/api/tags/${id}`, { name, ...change }, key),
  undoTags: (thing: string, undo: number, key: string) => send<void>('POST', `/api/things/${thing}/tags/undo`, { undo }, key),
  note: (thing: string, change: NoteChange, requestId: string) => send<void>('POST', `/api/things/${thing}/note`, change, requestId),
  noteItems: (input: NoteItemsInput, key: string) => send<UndoNotes>('POST', '/api/notes', input, key),
  split: (thing: string, input: SplitInput, requestId: string) => send<void>('POST', `/api/things/${thing}/split`, input, requestId),
  organize: (thing: string, input: OrganizerInput, requestId: string) => send<void>('POST', `/api/things/${thing}/organizer`, input, requestId),
  remove: (thing: string, version: string, key: string) => remove(`/api/things/${thing}`, version, key),
  move: (thing: string, input: MoveInput, requestId?: string) => send<Thing>('POST', `/api/things/${thing}/move`, input, requestId),
  moveItems: (input: MoveItemsInput, requestId: string) => send<void>('POST', '/api/moves', input, requestId),
  undoMove: (thing: string, input: UndoMoveInput, requestId?: string) => send<Thing>('POST', `/api/things/${thing}/move/undo`, input, requestId),
  pick: (thing: string, input: PickInput, requestId: string) => send<Thing>('POST', `/api/things/${thing}/pick`, input, requestId, true),
  saveTaps: (thing: string, changes: StockChanges) => send<Thing>('POST', `/api/things/${thing}/stock`, changes, undefined, true),
  changeLot: (thing: string, input: LotChange, requestId: string) => send<Thing>('POST', `/api/things/${thing}/lot`, input, requestId, true),
  /** Has `stowedAt` for Undo only as long as nothing else has happened to it. */
  restockLots: (thing: string, input: Omit<LotRestock, 'action'>, requestId: string) =>
    send<Thing & { stowedAt?: number }>('POST', `/api/things/${thing}/lot`, { action: 'restock', ...input }, requestId, true),
  undoRestock: (thing: string, input: { stowedAt: number }, requestId: string) => send<Thing>('POST', `/api/things/${thing}/stock/undo`, input, requestId),
  undoUse: (thing: string, input: { usedAt: number }, requestId: string) => send<Thing>('POST', `/api/things/${thing}/stock/undo`, input, requestId),
  countStock: (thing: string, input: StockCount, requestId: string) => send<Thing>('POST', `/api/things/${thing}/stock/count`, input, requestId, true),
  undoCorrection: (thing: string, correction: number, key: string) => send<Thing>('POST', `/api/things/${thing}/stock/undo`, { correction }, key),
  restock: (thing: string, input: RestockInput, requestId: string) => send<Thing>('POST', `/api/things/${thing}/restock`, input, requestId, true),
  liquidate: (thing: string, input: LiquidateInput, key: string) => send<Thing>('POST', `/api/things/${thing}/liquidate`, input, key),
  undoLiquidation: (thing: string, event: number, key: string) => send<void>('POST', `/api/things/${thing}/liquidate/undo`, { event }, key),
  count: (thing: string, input: CountInput, requestId: string) => send<CountResult>('POST', `/api/things/${thing}/count`, input, requestId),
  attach: (thing: string, kind: FileKind, name: string, file: Blob) =>
    upload(`/api/things/${thing}/files?kind=${kind}&name=${encodeURIComponent(name)}`, file),
  detach: (id: string) => call<void>('DELETE', `/api/files/${id}`),
  orders: (pages: number, words = '') => list<OrderSummary>(words ? `/api/orders?q=${encodeURIComponent(words)}` : '/api/orders', pages),
  invoices: () => get<InvoiceSummary[]>('/api/invoices'),
  invoice: (paper: string) => get<Invoice>(`/api/invoices/${paper}`),
  pairInvoice: (paper: string, input: PairInput, requestId: string) => send<Order>('POST', `/api/invoices/${paper}/pair`, input, requestId),
  orderFromInvoice: (paper: string, input: OrderInput, requestId: string) => send<Order>('POST', `/api/invoices/${paper}/order`, input, requestId),
  dismissInvoice: (paper: string) => send<void>('POST', `/api/invoices/${paper}/dismiss`, {}),
  restoreInvoice: (paper: string) => send<void>('POST', `/api/invoices/${paper}/restore`, {}),
  unpairInvoice: (paper: string, order: number) => call<void>('DELETE', `/api/invoices/${paper}/order/${order}`),
  openReturns: () => get<ReturnOrder[]>('/api/return-checks'),
  setReturnCheck: (order: number, input: ReturnCheckInput, requestId: string) =>
    send<void>('POST', `/api/orders/${order}/checks`, input, requestId),
  order: (id: number, requestId?: string) =>
    call<Order & { receipt?: string | null }>('GET', `/api/orders/${id}`, undefined, undefined, { requestId }),
  createOrder: (input: OrderInput, requestId: string) => send<Order>('POST', '/api/orders', input, requestId),
  updateOrder: (id: number, input: OrderInput, requestId: string) => send<Order>('PUT', `/api/orders/${id}`, input, requestId),
  removeOrder: (id: number, version?: string) => remove(`/api/orders/${id}`, version),
  receive: (id: number, line: number, input: ReceiveInput, requestId: string, basis: string) =>
    send<Thing>('POST', `/api/orders/${id}/lines/${line}/receive`, { ...input, basis }, requestId),
  receiveInFlow: (id: number, input: FlowInput, requestId: string) =>
    send<FlowResult>('POST', `/api/orders/${id}/flow`, input, requestId, true),
  undoReceipt: (id: number, requestId: string, key: string) =>
    send<void>('POST', `/api/orders/${id}/flow/undo`, { requestId }, key, true),
  link: (id: number, line: number, thing: string, requestId?: string, basis?: string) =>
    send<Order>('POST', `/api/orders/${id}/lines/${line}/things`, { thing, basis }, requestId),
  unlink: (id: number, line: number, thing: string, quantity: number, requestId: string) =>
    call<Order>('DELETE', `/api/orders/${id}/lines/${line}/things/${thing}?quantity=${quantity}`, undefined, undefined, { requestId }),
  attachToOrder: (id: number, name: string, file: Blob) =>
    upload(`/api/orders/${id}/files?name=${encodeURIComponent(name)}`, file),
  detachFromOrder: (id: number, file: string) => call<void>('DELETE', `/api/orders/${id}/files/${file}`),
  readReceipt: (file: Blob, name: string) => {
    const form = new FormData();
    form.append('file', file, name);
    return call<OrderDraft>('POST', '/api/receipt-reading', form);
  },
  printing: (pages?: number) => pages
    ? call<PrintOverview>('GET', '/api/print', undefined, undefined, { pages, signal: AbortSignal.timeout(8000) })
    : get<PrintOverview>('/api/print'),
  setItemLabel: (value: ItemLabel) => send<void>('PUT', '/api/print/item-label', { value }, crypto.randomUUID()),
  savePrinter: (input: PrinterInput) => send<PrinterTarget>('POST', '/api/print/printers', input),
  makeDaemon: (name: string, id?: number) => send<{ id: number; key: string }>('POST', '/api/print/daemons', { name, id }),
  checkPairing: (code: string) => send<{ fingerprint: string; expiresAt: number }>('POST', '/api/print/daemons/pairing', { code }),
  pairDaemon: (code: string, fingerprint: string, name: string, id?: number) =>
    send<{ id: number }>('POST', '/api/print/daemons/pair', { code, fingerprint, name, id }),
  revokeDaemon: (id: number) => remove(`/api/print/daemons/${id}`),
  labelPairs: () => get<LabelPair[]>('/api/print/pairs'),
  recentLabels: () => get<PrintedLabel[]>('/api/print/recent'),
  customPreview: (input: CustomBatch) => send<{ png: string; digest: string }>('POST', '/api/print/fold', input),
  printBatch: (input: PrintBatch, key: string) => send<number[]>('POST', '/api/print/batch', input, key),
  /** Null if the label is better drawn here, with the fonts of this device. */
  labelPicture: ({ code, name, assetTag, consumable, slotMap, shelfMap, drawerMap, printerCode, labelSerial }: LabelContent, size: { length?: LabelLength; pole?: boolean; dpi?: number }) =>
    send<{ png: string | null }>('POST', '/api/print/fold', {
      code, name, assetTag, slotMap, shelfMap, drawerMap, printerCode, labelSerial, ...size, consumable: consumable && { code: consumable.code, name: consumable.name },
    }),
  sendLabel: (input: SendLabelInput) => send<{ id: number }>('POST', '/api/print/jobs', input),
  answerJobs: (input: AnswerInput) => send<PrintOverview>('POST', '/api/print/answers', input),
  scripts: () => get<Script[]>('/api/scripts'),
  script: (id: number) => get<Script>(`/api/scripts/${id}`),
  createScript: (input: ScriptInput) => send<Script>('POST', '/api/scripts', input),
  updateScript: (id: number, input: ScriptInput, before: ScriptInput) => send<Script>('PUT', `/api/scripts/${id}`, { ...input, before }),
  removeScript: (id: number, before: ScriptInput) => send<void>('DELETE', `/api/scripts/${id}`, { before }),
  wouldScriptHelp: (label: ConfirmedInput) => send<{ isUseful: boolean }>('POST', '/api/scripts/offer', label),
  writeScript: (label: ConfirmedInput) => send<{ proposal: ScriptProposal | null }>('POST', '/api/scripts/write', label),
  tryScript: (input: TrialInput) => send<Trial>('POST', '/api/scripts/try', input),
  products: () => get<CountedProduct[]>('/api/products'),
  kinds: () => get<string[]>('/api/kinds'),
  product: (id: number) => get<ProductDetail>(`/api/products/${id}`),
  vendors: () => get<string[]>('/api/vendors'),
  productThings: (id: number, pages: number) => list<Thing>(`/api/products/${id}/things`, pages),
  addProduct: (input: ProductInput, requestId: string) => send<CountedProduct>('POST', '/api/products', input, requestId),
  updateProduct: (id: number, input: ProductInput, requestId: string) => send<CountedProduct>('PUT', `/api/products/${id}`, input, requestId),
  removeProduct: (id: number, version: string | undefined, requestId: string) => remove(`/api/products/${id}`, version, requestId),
  photoService: () => get<PhotoService>('/api/labels'),
  readLabel: (mode: LabelMode, codes: LabelCode[], photos: Blob[] = [], confirmed: ConfirmedLabel['values'] = [], retail = false) => {
    const form = new FormData();
    form.append('request', JSON.stringify({ mode, codes: codes.slice(0, MAX_CODES), confirmed, ...(retail && { retail }), barcodesRead: true }));
    for (const photo of photos) form.append('photo', photo, 'photo.jpg');
    return call<LabelReading>('POST', '/api/labels', form);
  },
};
