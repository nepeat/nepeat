import type { Arrange, Arranged, Catalog, Change, Changed, Deleted, Failure, Paper, Results, Seen, Upload } from '../shared/types.js';

const base = '/api/v1';
const paper = (id: string) => `/papers/${encodeURIComponent(id)}`;

export const transport = {
  request: (path: string, init?: RequestInit) => fetch(path, { ...init, credentials: 'same-origin' }),
  image: (id: string, n: number, size: 'thumb' | 'full') => `${base}${paper(id)}/pages/${n}?size=${size}`,
};

/** The server has said no, so nothing was changed. After any other error a change may still have arrived. */
export class Refused extends Error {}
export class Gone extends Refused {}

const ANSWER_WITHIN = 20_000;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const signal = init?.body instanceof FormData ? undefined : AbortSignal.timeout(ANSWER_WITHIN);
  const response = await transport.request(base + path, { signal, ...init }).catch(() => { throw new Error('No connection'); });
  if (!response.ok) {
    const failure: Failure | null = await response.json().catch(() => null);
    const Kind = response.status === 404 ? Gone : response.status < 500 ? Refused : Error;
    throw new Kind(failure?.error || `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json().catch(err => { throw new Error(err instanceof SyntaxError ? 'Unexpected answer' : 'No connection'); });
}

function post<T>(path: string, body?: Change | Seen | Arrange) {
  return request<T>(path, {
    method: 'POST',
    headers: body && { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const api = {
  catalog: () => request<Catalog>('/catalog'),
  detail: (id: string) => request<Paper>(paper(id)),
  original: (id: string) => `${base}${paper(id)}/original`,
  search: (text: string) => request<Results>(`/search?q=${encodeURIComponent(text)}`),
  change: (id: string, change: Change) => post<Changed>(`${paper(id)}/changes`, change),
  undo: (token: string) => post<void>(`/undo/${encodeURIComponent(token)}`),
  seen: (through: string) => post<void>('/seen', { through }),
  deleted: () => request<Deleted[]>('/deleted'),
  arrange: (body: Arrange) => post<Arranged>('/arrange', body),
  upload(files: File[], starts: number[] = []) {
    const body = new FormData();
    if (starts.length) body.append('starts', JSON.stringify(starts));
    for (const file of files) body.append('file', file);
    return request<Upload>('/uploads', { method: 'POST', body });
  },
  progress: (job: string) => request<Upload>(`/uploads/${encodeURIComponent(job)}`),
};
