import type { Health, Language, Session, SessionDetail, Stats } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Only declare a JSON body when there is one: Fastify rejects an empty body
  // that claims Content-Type: application/json (this broke bodyless DELETE).
  const headers: Record<string, string> = { ...((init?.headers as Record<string, string>) ?? {}) };
  if (init?.body !== undefined && init.body !== null) headers['Content-Type'] = 'application/json';

  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = await res.json();
      message = body.error ?? message;
    } catch {
      /* ignore non-json error bodies */
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  health: () => request<Health>('/api/health'),
  stats: () => request<Stats>('/api/stats'),

  listSessions: (params: { q?: string; includeDeleted?: boolean; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q) search.set('q', params.q);
    if (params.includeDeleted) search.set('includeDeleted', 'true');
    search.set('limit', String(params.limit ?? 30));
    return request<{ items: Session[]; nextCursor: string | null }>(`/api/sessions?${search}`);
  },

  createSession: (language: Language) =>
    request<Session>('/api/sessions', { method: 'POST', body: JSON.stringify({ language }) }),

  getSession: (id: string) => request<SessionDetail>(`/api/sessions/${id}`),

  patchSession: (id: string, patch: { title?: string; language?: Language; fullText?: string }) =>
    request<SessionDetail>(`/api/sessions/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  deleteSession: (id: string, hard = false) =>
    request<{ deleted: boolean }>(`/api/sessions/${id}${hard ? '?hard=true' : ''}`, { method: 'DELETE' }),

  restoreSession: (id: string) =>
    request<{ restored: boolean }>(`/api/sessions/${id}/restore`, { method: 'POST' }),

  patchSegment: (id: string, segmentId: number, text: string) =>
    request<{ session: Session; segments: SessionDetail['segments'] }>(
      `/api/sessions/${id}/segments/${segmentId}`,
      { method: 'PATCH', body: JSON.stringify({ text }) },
    ),

  deleteSegment: (id: string, segmentId: number) =>
    request<{ session: Session; segments: SessionDetail['segments'] }>(
      `/api/sessions/${id}/segments/${segmentId}`,
      { method: 'DELETE' },
    ),

  restoreRevision: (id: string, version: number) =>
    request<SessionDetail>(`/api/sessions/${id}/revisions/${version}/restore`, { method: 'POST' }),
};
