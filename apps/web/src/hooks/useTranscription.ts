import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { Language, Phase, ProviderStatus, Segment } from '../lib/types';

export interface LiveState {
  phase: Phase;
  sessionId: string | null;
  partial: { text: string; startMs: number; endMs: number } | null;
  segments: Segment[];
  elapsedMs: number;
  level: number;
  provider: ProviderStatus | null;
  error: string | null;
  saved: boolean;
  metrics: { decodeMs: number; rtf: number } | null;
}

const initial: LiveState = {
  phase: 'idle',
  sessionId: null,
  partial: null,
  segments: [],
  elapsedMs: 0,
  level: 0,
  provider: null,
  error: null,
  saved: false,
  metrics: null,
};

function micError(err: unknown): string {
  const name = (err as DOMException)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone permission was denied. Allow mic access in the browser, then try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone found. Plug one in and reload.';
  }
  if (name === 'NotReadableError') {
    return 'The microphone is busy in another app. Close it and try again.';
  }
  return err instanceof Error ? err.message : String(err);
}

/**
 * Owns the whole capture lifecycle: REST session creation, the PCM websocket,
 * the AudioWorklet graph and teardown. Kept in one hook so the UI only has to
 * render state and call start/stop.
 */
export function useTranscription(onSaved: (sessionId: string) => void) {
  const [state, setState] = useState<LiveState>(initial);

  const wsRef = useRef<WebSocket | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);
  const startedAtRef = useRef(0);
  const tickRef = useRef<number | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const patch = useCallback((next: Partial<LiveState>) => {
    setState((prev) => ({ ...prev, ...next }));
  }, []);

  const teardownAudio = useCallback(async () => {
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
    nodeRef.current?.port.postMessage({ type: 'stop' });
    try {
      nodeRef.current?.disconnect();
    } catch {
      /* already disconnected */
    }
    nodeRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (ctxRef.current && ctxRef.current.state !== 'closed') {
      await ctxRef.current.close().catch(() => undefined);
    }
    ctxRef.current = null;
  }, []);

  const start = useCallback(
    async (language: Language) => {
      if (state.phase === 'starting' || state.phase === 'recording' || state.phase === 'stopping') return;
      setState({ ...initial, phase: 'starting' });

      let sessionId: string | null = null;
      try {
        const session = await api.createSession(language);
        sessionId = session.id;

        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${window.location.host}/ws/stream?sessionId=${encodeURIComponent(
          session.id,
        )}&language=${language}`;
        const socket = new WebSocket(url);
        wsRef.current = socket;
        socket.binaryType = 'arraybuffer';

        const ready = new Promise<void>((resolve, reject) => {
          const timer = window.setTimeout(() => reject(new Error('Speech service did not respond.')), 15000);

          socket.onmessage = (event) => {
            let msg: any;
            try {
              msg = JSON.parse(String(event.data));
            } catch {
              return;
            }
            switch (msg.type) {
              case 'ready':
                patch({ provider: msg.provider ?? null, sessionId: msg.sessionId ?? session.id });
                window.clearTimeout(timer);
                resolve();
                break;
              case 'partial':
                patch({
                  partial: { text: msg.text, startMs: msg.startMs, endMs: msg.endMs },
                  level: Math.max(state.level, 0.2),
                });
                break;
              case 'final': {
                const segment = msg.segment as Segment;
                setState((prev) => ({
                  ...prev,
                  partial: null,
                  segments: [...prev.segments, segment],
                  metrics: { decodeMs: msg.decodeMs ?? 0, rtf: msg.rtf ?? 0 },
                }));
                break;
              }
              case 'title':
                break;
              case 'error':
                if (msg.fatal) {
                  window.clearTimeout(timer);
                  reject(new Error(msg.message ?? 'Speech service error'));
                } else {
                  patch({ error: msg.message ?? 'Transcription error' });
                }
                break;
              case 'done':
                patch({ saved: true, partial: null });
                break;
            }
          };

          socket.onerror = () => {
            window.clearTimeout(timer);
            reject(new Error('Could not connect to the speech service. Is the API running?'));
          };
          socket.onclose = (event) => {
            wsRef.current = null;
            if (event.code !== 1000 && event.code !== 4404) {
              setState((prev) =>
                prev.phase === 'recording' || prev.phase === 'starting'
                  ? { ...prev, phase: 'error', error: 'Connection to the speech service was lost.' }
                  : prev,
              );
            }
            window.clearTimeout(timer);
          };
        });

        await ready;

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        streamRef.current = stream;

        const ctx = new AudioContext();
        ctxRef.current = ctx;
        await ctx.resume();
        await ctx.audioWorklet.addModule('/pcm-worklet.js');

        const source = ctx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ctx, 'pcm-worklet', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
        });
        nodeRef.current = node;

        // A muted sink keeps the graph pulling without playing the mic back.
        const sink = ctx.createGain();
        sink.gain.value = 0;
        source.connect(node);
        node.connect(sink);
        sink.connect(ctx.destination);

        node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
          const socketNow = wsRef.current;
          if (socketNow && socketNow.readyState === WebSocket.OPEN) socketNow.send(event.data.pcm);
          setState((prev) => ({ ...prev, level: prev.level * 0.65 + Math.min(1, event.data.rms * 4) * 0.35 }));
        };

        startedAtRef.current = performance.now();
        patch({ phase: 'recording', elapsedMs: 0, error: null });
        tickRef.current = window.setInterval(() => {
          setState((prev) =>
            prev.phase === 'recording'
              ? { ...prev, elapsedMs: performance.now() - startedAtRef.current }
              : prev,
          );
        }, 200);
      } catch (err) {
        await teardownAudio();
        wsRef.current?.close();
        wsRef.current = null;
        patch({ phase: 'error', error: micError(err), sessionId });
        if (sessionId) {
          // Nothing useful was captured; keep history clean.
          await api.deleteSession(sessionId, true).catch(() => undefined);
        }
      }
    },
    [patch, state.phase, state.level, teardownAudio],
  );

  const stop = useCallback(async () => {
    if (state.phase !== 'recording') return;
    patch({ phase: 'stopping' });

    await teardownAudio();
    const socket = wsRef.current;
    if (!socket) {
      await api.deleteSession(state.sessionId!, true).catch(() => undefined);
      patch({ phase: 'error', error: 'Connection already closed.' });
      return;
    }

    const settled = new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 12000);
      const previous = socket.onmessage;
      socket.onmessage = (event) => {
        previous?.call(socket, event);
        try {
          if (JSON.parse(String(event.data)).type === 'done') window.clearTimeout(timer);
        } catch {
          /* ignore */
        }
      };
      socket.onclose = () => {
        window.clearTimeout(timer);
        resolve();
      };
    });

    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'stop' }));
    await settled;

    wsRef.current = null;
    socket.close();
    patch({ phase: 'idle', level: 0, saved: true, partial: null });
    if (state.sessionId) onSavedRef.current(state.sessionId);
  }, [patch, state.phase, state.sessionId, teardownAudio]);

  const reset = useCallback(() => {
    if (state.phase === 'recording' || state.phase === 'starting') return;
    setState(initial);
  }, [state.phase]);

  // Close everything if the component unmounts mid-recording.
  useEffect(() => {
    return () => {
      wsRef.current?.close();
      void teardownAudio();
    };
  }, [teardownAudio]);

  return { state, start, stop, reset };
}
