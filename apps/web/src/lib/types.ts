export type Language = 'auto' | 'hi' | 'en';
export type SessionStatus = 'recording' | 'completed' | 'aborted';

export interface Session {
  id: string;
  title: string;
  language: string;
  provider: string;
  model: string;
  status: SessionStatus;
  durationMs: number;
  speechMs: number;
  text: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Segment {
  id: number;
  seq: number;
  text: string;
  startMs: number;
  endMs: number;
  source: string;
  createdAt: string;
}

export interface Revision {
  version: number;
  text: string;
  editKind: string;
  note: string | null;
  createdAt: string;
}

export interface SessionDetail {
  session: Session;
  segments: Segment[];
  revisions: Revision[];
}

export interface ProviderStatus {
  name: string;
  model: string;
  state: 'idle' | 'loading' | 'ready' | 'error';
  detail?: string;
}

export interface Health {
  ok: boolean;
  stt: ProviderStatus;
  web: boolean;
  uptimeSec: number;
}

export interface Stats {
  sessions: number;
  completed: number;
  words: number;
  speechMs: number;
}

export type Phase = 'idle' | 'starting' | 'recording' | 'stopping' | 'error';
