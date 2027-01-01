import type { Admin, AdminEnd, AdminEstimate, AdminJob, Arrange, Arranged, Catalog, Change, Changed, Comparison, Connection, Deleted, Failure, Inventory, Pages, Paper, Query, Removals, Reread, Results, Revision, Seen, Upload, Version } from '../shared/types.js';
import { forgetAll, stopKeeping } from './drafts.js';
import type { Layout } from './covered-page.js';
import type { Settings } from './settings.js';

const base = '/api/v1';
const paper = (id: string) => `/papers/${encodeURIComponent(id)}`;
const photo = (id: string, n: number) => `${base}${paper(id)}/pages/${n}/original`;
const MAX_UPLOAD_BYTES = 95_000_000;
export const uploadBytes = (files: File[]) => files.reduce((total, file) => total + file.size + 1024, 1024);
export const uploadIsTooLarge = (files: File[]) => uploadBytes(files) > MAX_UPLOAD_BYTES;

export const transport = {
  photo,
  request: (path: string, init?: RequestInit) => fetch(path, { ...init, credentials: 'same-origin' }),
  image: (id: string, n: number, size: 'thumb' | 'full', original = false) =>
    `${base}${paper(id)}/pages/${n}?size=${size}${original ? '&original=true' : ''}`,
  /**
   * To the server's own page, which leads back here after signing in. What was on the screen and in memory goes with
   * this page.
   */
  leave: () => location.replace(`/auth/signed-out?to=${encodeURIComponent(location.pathname + location.search)}`),
};

/** What is not on the screen goes at once, and the rest with this page. */
export const memory = { clear() {} };
let lastCatalog: { tag: string; value: Catalog } | undefined;

let left = false;
/** Once, because each new try would stop the one before. */
function leaveOnce(signedOut = false) {
  if (signedOut) stopKeeping();
  if (left) return;
  left = true;
  lastCatalog = undefined;
  memory.clear();
  try { localStorage.removeItem('papers.rules'); } catch { return transport.leave(); }
  transport.leave();
}

const tabs = new BroadcastChannel('papers signed out');
tabs.onmessage = ({ data }) => leaveOnce(data === true);

/** Every tab has the same session, so all of them leave. */
function leave(signedOut = false) {
  tabs.postMessage(signedOut);
  leaveOnce(signedOut);
}

let checking = false;
let pendingPicture: string | undefined;
/** A picture only says that it failed. This asks whether that was because the session has ended. */
export async function checkPicture(src: string) {
  if (left || !src.startsWith(location.origin + base)) return;
  pendingPicture = src;
  if (checking) return;
  checking = true;
  while (pendingPicture && !left) {
    const picture = pendingPicture;
    pendingPicture = undefined;
    const answer = await transport.request(picture, { method: 'HEAD', signal: AbortSignal.timeout(ANSWER_WITHIN) }).catch(() => undefined);
    if (answer?.status === 401) leave();
  }
  checking = false;
}

/** The server has said no, so nothing was changed. After any other error a change may still have arrived. */
export class Refused extends Error {
  constructor(message: string, readonly status?: number) { super(message); }
}
export class Gone extends Refused {}
/** The person has several households in inventory. */
export class WhichHousehold extends Refused {
  constructor(readonly households: NonNullable<Failure['households']>) { super('Choose a household'); }
}

const ANSWER_WITHIN = 20_000;
/** As long as the server waits for a picture. Pages of photos are drawn one after the other. */
const PICTURE_WITHIN = 120_000;

const request = <T>(path: string, init?: RequestInit) => ask<T>(base + path, init);

async function answer(path: string, init?: RequestInit): Promise<Response> {
  const signal = init?.body instanceof FormData ? undefined : AbortSignal.timeout(ANSWER_WITHIN);
  const response = await transport.request(path, { signal, ...init }).catch(() => { throw new Error('No connection'); });
  if (response.status === 401) {
    leave();
    return new Promise<never>(() => {});
  }
  if (!response.ok && response.status !== 304) {
    const failure: Failure | null = await response.json().catch(() => null);
    if (failure?.households) throw new WhichHousehold(failure.households);
    const message = failure?.error || `Request failed (${response.status})`;
    if (response.status >= 500) throw new Error(message);
    const Kind = response.status === 404 ? Gone : Refused;
    throw new Kind(message, response.status);
  }
  return response;
}

async function ask<T>(path: string, init?: RequestInit): Promise<T> {
  return read(await answer(path, init));
}

async function read<T>(response: Response): Promise<T> {
  if (response.status === 204) return undefined as T;
  return response.json().catch(err => { throw new Error(err instanceof SyntaxError ? 'Unexpected answer' : 'No connection'); });
}

function post<T>(path: string, body?: Change | Query | Seen | Arrange | Version | AdminJob | AdminEnd | { household?: number } | { papers: Revision[] }, signal?: AbortSignal) {
  return request<T>(path, {
    method: 'POST',
    ...(signal && { signal }),
    headers: body && { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const api = {
  leaving: () => left,
  redaction: () => request<Settings>('/redaction'),
  saveRedaction: (settings: Settings) => request<Settings>('/redaction', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
  }),
  async picture(path: string, first: boolean, gone: AbortSignal) {
    const signal = AbortSignal.any([gone, AbortSignal.timeout(PICTURE_WITHIN)]);
    return (await answer(path, { signal, priority: first ? 'high' : 'auto' })).blob();
  },
  layout(path: string, gone?: AbortSignal) {
    const late = AbortSignal.timeout(PICTURE_WITHIN);
    return request<Layout>(`/papers/${path}`, { signal: gone ? AbortSignal.any([gone, late]) : late });
  },
  /** Only the text of a page and where it is, without the picture. */
  lines: (id: string, page: number) =>
    request<Layout>(`${paper(id)}/pages/${page}/layout?size=full&image=false`),
  sizes: (id: string) => request<Pages>(`${paper(id)}/pages`),
  text: (id: string) => request<Pages>(`${paper(id)}/pages?text=true`),
  async catalog() {
    const previous = lastCatalog;
    const response = await answer(`${base}/catalog`, previous && { headers: { 'If-None-Match': previous.tag } });
    if (response.status === 304 && previous) return previous.value;
    const value = await read<Catalog>(response);
    const tag = response.headers.get('etag');
    if (!left && lastCatalog === previous) lastCatalog = tag ? { tag, value } : undefined;
    return value;
  },
  admin: () => request<Admin>('/admin'),
  adminJob: (job: AdminJob) => post<AdminEstimate>('/admin/action', job),
  async adminEnd(end: AdminEnd, current = false) {
    const result = await post<{ count: number }>('/admin/action', end);
    if (current) leave();
    return result;
  },
  detail: (id: string) => request<Paper>(paper(id)),
  compare: (id: string, digital: string, replace?: string) => post<Comparison>(`${paper(id)}/versions`, { action: 'compare', digital, replace }),
  version: (id: string, body: Exclude<Version, { action: 'compare' }>) => post<void>(`${paper(id)}/versions`, body),
  reread: (id: string) => post<Reread>(`${paper(id)}/reread`),
  inventory: (id: string) => request<Inventory>(`${paper(id)}/inventory`),
  /** The file goes along, so it takes as long as an upload. */
  sendToInventory: (id: string, household?: number) =>
    post<Inventory>(`${paper(id)}/inventory`, { ...(household && { household }) }, AbortSignal.timeout(PICTURE_WITHIN)),
  original: (id: string) => `${base}${paper(id)}/original`,
  photo,
  search: (q: string) => post<Results>('/search', { q }),
  change: (id: string, change: Change) => post<Changed>(`${paper(id)}/changes`, change),
  undo: (token: string) => post<void>(`/undo/${encodeURIComponent(token)}`),
  seen: (through: string) => post<void>('/seen', { through }),
  deleted: () => request<Deleted[]>('/deleted'),
  removals: () => request<Removals>('/removals'),
  remove: (papers: Revision[]) => post<Removals>('/removals', { papers }),
  arrange: (body: Arrange) => post<Arranged>('/arrange', body),
  upload(files: File[], starts: number[] = []) {
    if (uploadIsTooLarge(files)) return Promise.reject(new Refused('This upload exceeds 95 MB'));
    const body = new FormData();
    if (starts.length) body.append('starts', JSON.stringify(starts));
    for (const file of files) body.append('file', file);
    return request<Upload>('/uploads', { method: 'POST', body });
  },
  /** Some of the photos of one paper, from the `first` on. The next ones belong to the `job` that this gives. */
  uploadPhotos(photos: File[], { long, first, more, job }: { long: boolean; first: number; more: boolean; job?: string }) {
    const body = new FormData();
    if (long) body.append('long_page', 'true');
    body.append('more', String(more));
    body.append('first', String(first));
    if (job) body.append('job', job);
    for (const photo of photos) body.append('file', photo);
    return request<Upload>('/uploads', { method: 'POST', body });
  },
  progress: (job: string) => request<Upload>(`/uploads/${encodeURIComponent(job)}`),
  connections: () => ask<Connection[]>('/auth/connections'),
  disconnect: (id: string) => ask<void>(`/auth/connections/${encodeURIComponent(id)}/end`, { method: 'POST' }),
  /** `profile` is whose unsent files go. */
  async signOut(profile: string) {
    const answer = await transport.request('/auth/sign-out', { method: 'POST' }).catch(() => undefined);
    if (answer?.status !== 204) throw new Error('Could not sign out');
    stopKeeping();
    tabs.postMessage(true);
    await forgetAll(profile);
    leave(true);
  },
};
