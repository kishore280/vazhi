import { create } from 'zustand';
import { apiClient } from '../lib/api';
import type { SourceReference, ThreadSummary, ToolStep } from '../lib/api';

function mergeSources(existing: SourceReference[] = [], incoming: SourceReference[] = []): SourceReference[] {
  const seen = new Set(existing.map((s) => `${s.kb_id}:${s.chunk_id}`));
  const next = [...existing];
  for (const s of incoming) {
    const key = `${s.kb_id}:${s.chunk_id}`;
    if (!seen.has(key)) {
      seen.add(key);
      next.push(s);
    }
  }
  return next;
}

export interface ChatMessage {
  id: number | string;
  role: string;
  type: string;
  content: string;
  created_at: string;
  run_id: string | null;
  streaming?: boolean;
  feedback?: 'like' | 'dislike' | null;
  steps?: ToolStep[];
  sources?: SourceReference[];
  durationMs?: number;
  totalTokens?: number;
}

interface ChatStore {
  threadId: string | null;
  messages: ChatMessage[];
  threads: ThreadSummary[];
  threadsLoading: boolean;
  sending: boolean;
  error: string | null;
  activeRequestId: string | null;
  abortController: AbortController | null;
  selectedKbIds: string[];

  startThread: (threadId: string) => void;
  setSelectedKbIds: (kbIds: string[]) => void;
  loadThreads: () => Promise<void>;
  loadHistory: (threadId: string) => Promise<void>;
  sendMessage: (threadId: string, content: string) => Promise<void>;
  regenerateLast: (threadId: string) => Promise<void>;
  submitFeedback: (messageId: number, rating: 'like' | 'dislike') => Promise<void>;
  stopGeneration: () => Promise<void>;
  clearError: () => void;
}

export const useChatStore = create<ChatStore>((set, get) => ({
  threadId: null,
  messages: [],
  threads: [],
  threadsLoading: false,
  sending: false,
  error: null,
  activeRequestId: null,
  abortController: null,
  selectedKbIds: [],

  startThread: (threadId: string) => {
    set({ threadId, messages: [], error: null });
  },

  setSelectedKbIds: (kbIds: string[]) => {
    set({ selectedKbIds: kbIds });
  },

  loadThreads: async () => {
    set({ threadsLoading: true });
    try {
      const threads = await apiClient.listThreads(40);
      set({ threads });
    } catch {
      // Keep sidebar usable even if recent threads fail to load
    } finally {
      set({ threadsLoading: false });
    }
  },

  loadHistory: async (threadId: string) => {
    set({ error: null });
    try {
      const history = await apiClient.getThreadHistory(threadId);
      set({
        threadId,
        messages: history.map((m: any) => {
          const started = m.run_started_at ? new Date(m.run_started_at).getTime() : null;
          const finished = m.run_finished_at ? new Date(m.run_finished_at).getTime() : null;
          const meta = m.metadata || {};
          const durationMs =
            typeof meta.duration_ms === 'number'
              ? meta.duration_ms
              : started && finished && finished >= started
                ? finished - started
                : undefined;
          return {
            id: m.id,
            role: m.role,
            type: m.type,
            content: m.content,
            created_at: m.created_at,
            run_id: m.run_id,
            feedback: m.feedback ?? null,
            steps: Array.isArray(meta.steps) ? meta.steps : undefined,
            sources: Array.isArray(meta.sources) ? meta.sources : undefined,
            durationMs,
            totalTokens: typeof meta.total_tokens === 'number' ? meta.total_tokens : undefined,
          };
        }),
      });
    } catch (err: any) {
      if (err?.response?.status === 404) {
        set({ threadId, messages: [], error: null });
        return;
      }
      set({ error: (err as Error).message });
    }
  },

  sendMessage: async (threadId: string, content: string) => {
    const startedAt = Date.now();
    const userMessage: ChatMessage = {
      id: `local-${startedAt}`,
      role: 'user',
      type: 'human',
      content,
      created_at: new Date().toISOString(),
      run_id: null,
    };

    const assistantMessage: ChatMessage = {
      id: `streaming-${startedAt}`,
      role: 'assistant',
      type: 'ai',
      content: '',
      created_at: new Date().toISOString(),
      run_id: null,
      streaming: true,
      steps: [],
      sources: [],
    };

    const abortController = new AbortController();

    set((state) => ({
      messages: [...state.messages, userMessage, assistantMessage],
      sending: true,
      error: null,
      abortController,
    }));

    try {
      const { selectedKbIds } = get();
      const run = await apiClient.createRun({
        thread_id: threadId,
        content,
        ...(selectedKbIds.length > 0 ? { kb_ids: selectedKbIds } : {}),
      });
      set({ activeRequestId: run.request_id });
      void get().loadThreads();

      for await (const evt of apiClient.streamRunEvents(run.run_id, abortController.signal)) {
        if (evt.event === 'message-delta' && evt.content) {
          set((state) => ({
            messages: state.messages.map((m) =>
              m.id === assistantMessage.id ? { ...m, content: m.content + evt.content } : m
            ),
          }));
        } else if (evt.event === 'tool-call' && evt.name) {
          const step: ToolStep = {
            type: 'tool_call',
            id: evt.id || `${evt.name}-${Date.now()}`,
            name: evt.name,
            args: evt.args,
            status: 'running',
          };
          set((state) => ({
            messages: state.messages.map((m) =>
              m.id === assistantMessage.id ? { ...m, steps: [...(m.steps || []), step] } : m
            ),
          }));
        } else if (evt.event === 'tool-result' && evt.name) {
          set((state) => ({
            messages: state.messages.map((m) => {
              if (m.id !== assistantMessage.id) return m;
              const nextSteps = (m.steps || []).map((s) =>
                s.id === evt.id || (s.name === evt.name && s.status === 'running')
                  ? {
                      ...s,
                      status: (evt.status === 'error' ? 'error' : 'done') as ToolStep['status'],
                      preview: evt.preview,
                    }
                  : s
              );
              const nextSources =
                Array.isArray(evt.sources) && evt.sources.length > 0
                  ? mergeSources(m.sources, evt.sources)
                  : m.sources;
              return { ...m, steps: nextSteps, sources: nextSources };
            }),
          }));
        } else if (evt.event === 'run-finished') {
          const durationMs = Date.now() - startedAt;
          set((state) => ({
            messages: state.messages.map((m) =>
              m.id === assistantMessage.id
                ? {
                    ...m,
                    streaming: false,
                    id: typeof evt.message_id === 'number' ? evt.message_id : m.id,
                    run_id: run.run_id,
                    durationMs,
                    totalTokens: typeof evt.total_tokens === 'number' ? evt.total_tokens : undefined,
                    sources:
                      Array.isArray(evt.sources) && evt.sources.length > 0
                        ? mergeSources(m.sources, evt.sources)
                        : m.sources,
                  }
                : m
            ),
          }));
          if (evt.status && evt.status !== 'completed') {
            set({ error: `Run finished with status: ${evt.status}` });
          }
          void get().loadThreads();
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        set({ error: (err as Error).message });
      }
      set((state) => ({
        messages: state.messages.map((m) =>
          m.id === assistantMessage.id ? { ...m, streaming: false } : m
        ),
      }));
    } finally {
      set({ sending: false, activeRequestId: null, abortController: null });
    }
  },

  regenerateLast: async (threadId: string) => {
    const { messages, sending, sendMessage } = get();
    if (sending) return;
    const lastUser = messages.findLast((m) => m.type === 'human' && m.content.trim());
    if (!lastUser) return;
    await sendMessage(threadId, lastUser.content);
  },

  submitFeedback: async (messageId: number, rating: 'like' | 'dislike') => {
    const previous = get().messages.find((m) => m.id === messageId)?.feedback ?? null;
    set((state) => ({
      messages: state.messages.map((m) => (m.id === messageId ? { ...m, feedback: rating } : m)),
    }));
    try {
      await apiClient.submitFeedback(messageId, rating);
    } catch (err) {
      set((state) => ({
        error: (err as Error).message || 'Could not save feedback.',
        messages: state.messages.map((m) => (m.id === messageId ? { ...m, feedback: previous } : m)),
      }));
    }
  },

  stopGeneration: async () => {
    const { activeRequestId, abortController } = get();
    abortController?.abort();
    if (activeRequestId) {
      try {
        await apiClient.cancelRequest(activeRequestId);
      } catch {
        // request may have already finished server-side; nothing to do
      }
    }
  },

  clearError: () => {
    set({ error: null });
  },
}));
