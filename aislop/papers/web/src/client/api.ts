import type { Catalog, Change, Changed, Failure, Paper, Results, Seen, Upload } from '../shared/types.js';

const base = '/api/v1';
const paper = (id: string) => `/papers/${encodeURIComponent(id)}`;

export const transport = {
  request: (path: string, init?: RequestInit) => fetch(path, { ...init, credentials: 'same-origin' }),
  image: (id: string, n: number, size: 'thumb' | 'full') => `${base}${paper(id)}/pages/${n}?size=${size}`,
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await transport.request(base + path, init);
  if (!response.ok) {
    const failure: Failure | null = await response.json().catch(() => null);
    throw new Error(failure?.error || `Request failed (${response.status})`);
  }
  return response.status === 204 ? undefined as T : response.json();
}

function post<T>(path: string, body?: Change | Seen) {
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
  upload(files: File[]) {
    const body = new FormData();
    for (const file of files) body.append('file', file);
    return request<Upload>('/uploads', { method: 'POST', body });
  },
  progress: (job: string) => request<Upload>(`/uploads/${encodeURIComponent(job)}`),
};
