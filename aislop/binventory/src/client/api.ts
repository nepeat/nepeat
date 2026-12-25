import type {
  CountInput,
  LiquidateInput,
  MoveInput,
  PickInput,
  ProductInput,
  RestockInput,
  ThingInput,
  ThingPatch,
} from '../shared/inputs.js';
import type { AnswerInput, PrintOverview, SendLabelInput } from '../shared/printing.js';
import type { ConfirmedInput, Script, ScriptInput, ScriptProposal, Trial, TrialInput } from '../shared/scripts.js';
import { MAX_CODES, type LabelMode, type LabelReading, type PhotoService } from '../shared/label-values.js';
import type { LabelCode } from '../shared/labels.js';
import type {
  CountedProduct,
  CountResult,
  FileKind,
  HistoryEvent,
  List,
  Overview,
  OwnAccount,
  Session,
  Thing,
  ThingDetail,
} from '../shared/types.js';

export const SAVED = 'binventory:saved';

async function call<T>(method: string, path: string, body?: BodyInit, contentType?: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      body: body ?? null,
      headers: { 'x-requested-with': 'XMLHttpRequest', ...(contentType && { 'content-type': contentType }) },
    });
  } catch {
    throw new Error('No connection. Nothing was changed.');
  }
  if (response.status === 401) {
    location.reload();
    return new Promise<never>(() => undefined);
  }
  if (response.ok && method !== 'GET' && !path.startsWith('/api/print')) dispatchEvent(new Event(SAVED));
  if (response.status === 204) return undefined as T;
  const json = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !json) throw new Error(json?.error ?? 'The server did not answer as expected.');
  return json;
}

const get = <T>(path: string) => call<T>('GET', path);
const send = <T>(method: string, path: string, body: unknown) =>
  call<T>(method, path, JSON.stringify(body), 'application/json');

export const api = {
  session: () => get<Session>('/api/session'),
  signOut: () => call<void>('POST', '/auth/sign-out'),
  account: () => get<OwnAccount>('/api/account'),
  addLogin: (provider: string) => send<{ location: string }>('POST', '/auth/add-login', { provider }),
  removeLogin: (id: number) => call<void>('DELETE', `/api/logins/${id}`),
  overview: () => get<Overview>('/api/overview'),
  search: (query: string) => get<Thing[]>(`/api/search?q=${encodeURIComponent(query)}`),
  scan: (code: string) => get<Thing[]>(`/api/scan?code=${encodeURIComponent(code)}`),
  list: (list: List) => get<Thing[]>(`/api/things?list=${list}`),
  history: (before?: number) => get<HistoryEvent[]>(`/api/history${before ? `?before=${before}` : ''}`),
  detail: (code: string) => get<ThingDetail>(`/api/things/${code}`),
  create: (input: ThingInput) => send<Thing>('POST', '/api/things', input),
  update: (code: string, patch: ThingPatch) => send<Thing>('PATCH', `/api/things/${code}`, patch),
  remove: (code: string) => call<void>('DELETE', `/api/things/${code}`),
  move: (code: string, input: MoveInput) => send<Thing>('POST', `/api/things/${code}/move`, input),
  pick: (code: string, input: PickInput) => send<Thing>('POST', `/api/things/${code}/pick`, input),
  restock: (code: string, input: RestockInput) => send<Thing>('POST', `/api/things/${code}/restock`, input),
  liquidate: (code: string, input: LiquidateInput) => send<Thing>('POST', `/api/things/${code}/liquidate`, input),
  count: (code: string, input: CountInput) => send<CountResult>('POST', `/api/things/${code}/count`, input),
  attach: (code: string, kind: FileKind, name: string, file: Blob) =>
    call<{ id: string }>(
      'POST',
      `/api/things/${code}/files?kind=${kind}&name=${encodeURIComponent(name)}`,
      file,
      file.type || 'application/octet-stream',
    ),
  detach: (id: string) => call<void>('DELETE', `/api/files/${id}`),
  printing: () => get<PrintOverview>('/api/print'),
  sendLabel: (input: SendLabelInput) => send<{ id: number }>('POST', '/api/print/jobs', input),
  answerJobs: (input: AnswerInput) => send<PrintOverview>('POST', '/api/print/answers', input),
  scripts: () => get<Script[]>('/api/scripts'),
  script: (id: number) => get<Script>(`/api/scripts/${id}`),
  createScript: (input: ScriptInput) => send<Script>('POST', '/api/scripts', input),
  updateScript: (id: number, input: ScriptInput) => send<Script>('PUT', `/api/scripts/${id}`, input),
  removeScript: (id: number) => call<void>('DELETE', `/api/scripts/${id}`),
  wouldScriptHelp: (label: ConfirmedInput) => send<{ isUseful: boolean }>('POST', '/api/scripts/offer', label),
  writeScript: (label: ConfirmedInput) => send<{ proposal: ScriptProposal | null }>('POST', '/api/scripts/write', label),
  tryScript: (input: TrialInput) => send<Trial>('POST', '/api/scripts/try', input),
  products: () => get<CountedProduct[]>('/api/products'),
  product: (id: number) => get<CountedProduct>(`/api/products/${id}`),
  vendors: () => get<string[]>('/api/vendors'),
  addProduct: (input: ProductInput) => send<CountedProduct>('POST', '/api/products', input),
  updateProduct: (id: number, input: ProductInput) => send<CountedProduct>('PUT', `/api/products/${id}`, input),
  removeProduct: (id: number) => call<void>('DELETE', `/api/products/${id}`),
  photoService: () => get<PhotoService>('/api/labels'),
  /** The rules run on the codes. Photos are only for Claude, so without photos it is not asked. */
  readLabel: (mode: LabelMode, codes: LabelCode[], photos: Blob[] = []) => {
    const form = new FormData();
    form.append('request', JSON.stringify({ mode, codes: codes.slice(0, MAX_CODES) }));
    for (const photo of photos) form.append('photo', photo, 'photo.jpg');
    return call<LabelReading>('POST', '/api/labels', form);
  },
};
