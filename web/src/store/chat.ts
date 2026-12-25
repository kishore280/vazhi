import { create } from 'zustand';
import { apiClient } from '../lib/api';
import type { AgentRunSummary, SourceReference, ThreadSummary, ToolStep } from '../lib/api';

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

function upsertToolStep(existing: ToolStep[] = [], incoming: ToolStep): ToolStep[] {
  const idx = existing.findIndex((s) => s.id === incoming.id);
  if (idx >= 0) {
    return existing.map((s, i) => (i === idx ? { ...s, ...incoming, status: s.status === 'done' || s.status === 'error' ? s.status : incoming.status } : s));
  }
  return [...existing, incoming];
}

function mapHistoryItem(m: any): ChatMessage {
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
}

function parseUtcTimestamp(ts: string | null | undefined): number {
  if (!ts) return Date.now();
  const normalized = ts.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(ts) ? ts : `${ts}Z`;
  const parsed = Date.parse(normalized);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function formatRunFailure(run: AgentRunSummary | null): string | null {
  if (!run) return null;
  if (run.status === 'failed' || run.status === 'interrupted') {
    return run.error_message?.trim() || `The last response ${run.status}. Click Retry to try again.`;
  }
  if (run.status === 'cancelled' && !run.output_message_id) {
    return 'Generation was cancelled.';
  }
  if (run.status === 'completed' && !run.output_message_id) {
    return 'The assistant finished without producing a final answer. Click Retry to try again.';
  }
  return null;
}

export interface ChatMessage {
  id: number | string;
  role: string;
  type: string;
  content: string;
  created_at: string;
  run_id: string | null;
  streaming?: boolean;
  runStatus?: 'pending' | 'running' | 'failed' | 'cancelled' | 'completed';
  errorText?: string | null;
  startedAtMs?: number;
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
  historyLoading: boolean;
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

let historyLoadToken = 0;

export const useChatStore = create<ChatStore>((set, get) => {
  const detachActiveStream = () => {
    const prev = get().abortController;
    if (prev) {
      prev.abort();
    }
    set({ sending: false, activeRequestId: null, abortController: null });
  };

  const consumeRunStream = async ({
    threadId,
    runId,
    requestId,
    assistantId,
    startedAtMs,
    abortController,
  }: {
    threadId: string;
    runId: string;
    requestId: string;
    assistantId: string;
    startedAtMs: number;
    abortController: AbortController;
  }) => {
    const isCurrent = () =>
      get().threadId === threadId && get().abortController === abortController;

    set({ sending: true, activeRequestId: requestId, abortController });

    try {
      for await (const evt of apiClient.streamRunEvents(runId, abortController.signal)) {
        if (!isCurrent()) return;

        if (evt.event === 'resync') {
          try {
            const view = await apiClient.getThreadView(threadId);
            if (isCurrent()) {
              set({ messages: view.history.map(mapHistoryItem) });
            }
          } catch {
            // next run-finished or manual reload will reconcile
          }
          continue;
        }

        if (evt.event === 'message-delta' && evt.content) {
          set((state) => ({
            messages: state.messages.map((m) =>
              m.id === assistantId
                ? { ...m, runStatus: 'running', content: m.content + evt.content }
                : m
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
              m.id === assistantId
                ? { ...m, runStatus: 'running', steps: upsertToolStep(m.steps, step) }
                : m
            ),
          }));
        } else if (evt.event === 'tool-result' && evt.name) {
          set((state) => ({
            messages: state.messages.map((m) => {
              if (m.id !== assistantId) return m;
              const existingSteps = m.steps || [];
              const hasMatch = existingSteps.some(
                (s) => s.id === evt.id || (s.name === evt.name && s.status === 'running')
              );
              const nextSteps = hasMatch
                ? existingSteps.map((s) =>
                    s.id === evt.id || (s.name === evt.name && s.status === 'running')
                      ? {
                          ...s,
                          status: (evt.status === 'error' ? 'error' : 'done') as ToolStep['status'],
                          preview: evt.preview,
                        }
                      : s
                  )
                : upsertToolStep(existingSteps, {
                    type: 'tool_call',
                    id: evt.id || `${evt.name}-${Date.now()}`,
                    name: evt.name!,
                    status: (evt.status === 'error' ? 'error' : 'done') as ToolStep['status'],
                    preview: evt.preview,
                  });
              const nextSources =
                Array.isArray(evt.sources) && evt.sources.length > 0
                  ? mergeSources(m.sources, evt.sources)
                  : m.sources;
              return { ...m, steps: nextSteps, sources: nextSources };
            }),
          }));
        } else if (evt.event === 'run-finished') {
          const durationMs =
            typeof evt.duration_ms === 'number' && evt.duration_ms > 0
              ? evt.duration_ms
              : Math.max(0, Date.now() - startedAtMs);
          const status = evt.status || 'completed';
          const isCompleted = status === 'completed';
          const errorDetail =
            !isCompleted && evt.error_message ? evt.error_message : !isCompleted ? `Run finished with status: ${status}` : null;

          set((state) => ({
            error: errorDetail || state.error,
            messages: state.messages.map((m) => {
              if (m.id !== assistantId) return m;
              const nextContent =
                m.content ||
                (!isCompleted
                  ? ''
                  : typeof evt.message_id === 'number'
                    ? ''
                    : 'The assistant finished without producing a final answer. Please try rephrasing or click Regenerate.');
              return {
                ...m,
                streaming: false,
                runStatus: isCompleted ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed',
                errorText: errorDetail,
                id: typeof evt.message_id === 'number' ? evt.message_id : m.id,
                run_id: runId,
                content: nextContent,
                durationMs,
                totalTokens: typeof evt.total_tokens === 'number' ? evt.total_tokens : undefined,
                sources:
                  Array.isArray(evt.sources) && evt.sources.length > 0
                    ? mergeSources(m.sources, evt.sources)
                    : m.sources,
              };
            }),
          }));

          // If completed with a saved message_id but no streamed deltas (e.g. non-streaming model or reconnect edge case),
          // sync once from Postgres so the user never sees a blank bubble.
          if (isCompleted && typeof evt.message_id === 'number') {
            const currentMsg = get().messages.find((m) => m.id === evt.message_id);
            if (!currentMsg || !currentMsg.content.trim()) {
              try {
                const view = await apiClient.getThreadView(threadId);
                if (isCurrent()) {
                  set({ messages: view.history.map(mapHistoryItem) });
                }
              } catch {
                // ignore refresh failure; inline fallback remains visible
              }
            }
          }
          void get().loadThreads();
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && isCurrent()) {
        const message = (err as Error).message || 'Stream connection interrupted.';
        set((state) => ({
          error: message,
          messages: state.messages.map((m) =>
            m.id === assistantId
              ? { ...m, streaming: false, runStatus: 'failed', errorText: message }
              : m
          ),
        }));
      } else if (isCurrent()) {
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === assistantId
              ? { ...m, streaming: false, runStatus: 'cancelled', errorText: m.content ? null : 'Generation stopped.' }
              : m
          ),
        }));
      }
    } finally {
      if (get().abortController === abortController) {
        set({ sending: false, activeRequestId: null, abortController: null });
      }
    }
  };

  return {
    threadId: null,
    messages: [],
    threads: [],
    threadsLoading: false,
    historyLoading: false,
    sending: false,
    error: null,
    activeRequestId: null,
    abortController: null,
    selectedKbIds: [],

    startThread: (threadId: string) => {
      historyLoadToken += 1;
      detachActiveStream();
      set({ threadId, messages: [], error: null, historyLoading: false });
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
      const token = ++historyLoadToken;
      const switchingThread = get().threadId !== threadId;
      detachActiveStream();
      set({
        threadId,
        error: null,
        historyLoading: true,
        ...(switchingThread ? { messages: [] } : {}),
      });

      try {
        const view = await apiClient.getThreadView(threadId);
        if (token !== historyLoadToken || get().threadId !== threadId) return;

        const mapped = view.history.map(mapHistoryItem);
        const activeRun = view.active_run;

        if (activeRun) {
          const startedAtMs = parseUtcTimestamp(activeRun.started_at || activeRun.created_at);
          const assistantId = `reconnecting-${activeRun.id}`;
          const placeholder: ChatMessage = {
            id: assistantId,
            role: 'assistant',
            type: 'ai',
            content: '',
            created_at: activeRun.started_at || activeRun.created_at || new Date().toISOString(),
            run_id: activeRun.id,
            streaming: true,
            runStatus: activeRun.status === 'pending' ? 'pending' : 'running',
            startedAtMs,
            steps: [],
            sources: [],
          };
          const abortController = new AbortController();
          set({
            threadId,
            messages: [...mapped, placeholder],
            historyLoading: false,
            error: null,
          });
          void consumeRunStream({
            threadId,
            runId: activeRun.id,
            requestId: activeRun.request_id,
            assistantId,
            startedAtMs,
            abortController,
          });
          return;
        }

        const latestFailure = formatRunFailure(view.latest_run);
        const lastMsg = mapped[mapped.length - 1];
        const showUnansweredFailure =
          latestFailure && (!lastMsg || lastMsg.type !== 'ai');

        set({
          threadId,
          messages: showUnansweredFailure
            ? [
                ...mapped,
                {
                  id: `status-${view.latest_run?.id || 'latest'}`,
                  role: 'assistant',
                  type: 'ai',
                  content: '',
                  created_at: view.latest_run?.finished_at || new Date().toISOString(),
                  run_id: view.latest_run?.id ?? null,
                  streaming: false,
                  runStatus: view.latest_run?.status === 'cancelled' ? 'cancelled' : 'failed',
                  errorText: latestFailure,
                },
              ]
            : mapped,
          error: showUnansweredFailure ? latestFailure : null,
          historyLoading: false,
        });
      } catch (err: any) {
        if (token !== historyLoadToken || get().threadId !== threadId) return;
        if (err?.response?.status === 404) {
          set({ threadId, messages: [], error: null, historyLoading: false });
          return;
        }
        set({ error: (err as Error).message, historyLoading: false });
      }
    },

    sendMessage: async (threadId: string, content: string) => {
      detachActiveStream();
      const startedAtMs = Date.now();
      const userMessage: ChatMessage = {
        id: `local-${startedAtMs}`,
        role: 'user',
        type: 'human',
        content,
        created_at: new Date().toISOString(),
        run_id: null,
      };

      const assistantId = `streaming-${startedAtMs}`;
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        type: 'ai',
        content: '',
        created_at: new Date().toISOString(),
        run_id: null,
        streaming: true,
        runStatus: 'pending',
        startedAtMs,
        steps: [],
        sources: [],
      };

      const abortController = new AbortController();

      set((state) => ({
        threadId,
        messages: [
          ...state.messages.filter((m) => !(typeof m.id === 'string' && m.id.startsWith('status-'))),
          userMessage,
          assistantMessage,
        ],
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
        if (get().threadId !== threadId || get().abortController !== abortController) return;
        void get().loadThreads();

        await consumeRunStream({
          threadId,
          runId: run.run_id,
          requestId: run.request_id,
          assistantId,
          startedAtMs,
          abortController,
        });
      } catch (err) {
        if ((err as Error).name !== 'AbortError' && get().abortController === abortController) {
          const message = (err as Error).message || 'Could not send message.';
          set((state) => ({
            error: message,
            sending: false,
            activeRequestId: null,
            abortController: null,
            messages: state.messages.map((m) =>
              m.id === assistantId
                ? { ...m, streaming: false, runStatus: 'failed', errorText: message }
                : m
            ),
          }));
        }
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
  };
});
