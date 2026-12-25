import axios from 'axios';
import type { AxiosInstance } from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

interface CreateKBRequest {
  name: string;
}

interface IngestDocumentRequest {
  content: string;
  filename?: string;
  preset_id?: string;
  parser_config?: Record<string, any>;
}

interface QueryRequest {
  query_text: string;
  top_k?: number;
  mode?: 'hybrid' | 'vector';
  rerank?: boolean;
}

interface EvalRequest {
  num_questions?: number;
  use_ragas?: boolean;
}

interface CreateRunRequest {
  thread_id: string;
  content: string;
  queue_policy?: string;
  kb_ids?: string[];
}

export interface ToolStep {
  type: 'tool_call';
  id: string;
  name: string;
  args?: Record<string, unknown>;
  status: 'running' | 'done' | 'error';
  preview?: string;
}

export interface SourceReference {
  cite_id?: number;
  kb_id: string;
  kb_name?: string;
  doc_id?: string | null;
  chunk_id: string;
  filename: string;
  score: number;
  rerank_score?: number | null;
  content: string;
  tool?: 'kb_search' | 'query_kb' | 'query_graph' | string;
}

export interface SSEEvent {
  event: 'message-delta' | 'tool-call' | 'tool-result' | 'resync' | 'run-finished';
  content?: string;
  reason?: string;
  status?: string;
  message_id?: number | null;
  error_message?: string | null;
  duration_ms?: number | null;
  total_tokens?: number | null;
  id?: string;
  name?: string;
  args?: Record<string, unknown>;
  preview?: string;
  sources?: SourceReference[];
}

export interface AgentRunSummary {
  id: string;
  conversation_thread_id: string;
  status: string;
  request_id: string;
  input_message_id: number | null;
  output_message_id: number | null;
  error_type: string | null;
  error_message: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string | null;
}

export interface ThreadViewResponse {
  history: any[];
  active_run: AgentRunSummary | null;
  latest_run: AgentRunSummary | null;
}

export interface GraphNode {
  id: string;
  name: string;
  type: string | null;
}

export interface GraphEdge {
  id: string;
  source_id: string;
  target_id: string;
  type: string | null;
}

export interface EvalRunItem {
  item_index: number;
  query_text: string;
  gold_chunk_ids: string[];
  gold_answer: string;
  generated_answer: string | null;
  retrieved_chunk_ids: string[];
  metrics: Record<string, number | string | null>;
}

export interface ThreadSummary {
  id: number;
  thread_id: string;
  title: string;
  agent_slug: string;
  status: string;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface UsageStats {
  total_runs: number;
  total_tokens: number;
  by_status: Record<string, { count: number; tokens: number }>;
  by_day: Array<{ day: string; count: number; tokens: number }>;
}

export interface SystemReady {
  status: 'ready' | 'not_ready';
  checks: Record<string, string>;
}

export interface SystemInfo {
  chat_model: string;
  chat_provider: string;
  embed_model: string;
  embed_dimension: number;
  rerank_model: string | null;
  graph_enabled?: boolean;
  storage_configured?: boolean;
}

export interface AuthUser {
  uid: string;
  email: string;
  display_name: string;
  role: string;
  is_active: boolean;
  created_at: string | null;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: AuthUser;
}

let authToken: string = '';
let onUnauthorizedHandler: (() => void) | null = null;

export const setAuthToken = (token: string) => {
  authToken = token;
};

export const getAuthToken = (): string => authToken;

export const setUnauthorizedHandler = (handler: (() => void) | null) => {
  onUnauthorizedHandler = handler;
};

const createClient = (): AxiosInstance => {
  const client = axios.create({
    baseURL: API_BASE_URL,
    headers: {
      'Content-Type': 'application/json',
      ...(authToken && { Authorization: `Bearer ${authToken}` }),
    },
  });
  client.interceptors.response.use(
    (res) => res,
    (err) => {
      if (err?.response?.status === 401 && authToken && !String(err?.config?.url || '').startsWith('/auth/')) {
        onUnauthorizedHandler?.();
      }
      const detail = err?.response?.data?.detail;
      if (typeof detail === 'string' && detail.trim()) {
        err.message = detail;
      }
      return Promise.reject(err);
    }
  );
  return client;
};

export const apiClient = {
  // Auth
  login: async (email: string, password: string): Promise<AuthResponse> => {
    const res = await axios.post(`${API_BASE_URL}/auth/login`, { email, password });
    return res.data;
  },

  register: async (email: string, password: string, displayName: string): Promise<AuthResponse> => {
    const res = await axios.post(`${API_BASE_URL}/auth/register`, {
      email,
      password,
      display_name: displayName,
    });
    return res.data;
  },

  me: async (): Promise<AuthUser> => {
    const client = createClient();
    const res = await client.get('/auth/me');
    return res.data.user;
  },

  // KBs
  listKBs: async () => {
    const client = createClient();
    const res = await client.get('/knowledge/databases');
    return res.data.databases;
  },

  createKB: async (body: CreateKBRequest) => {
    const client = createClient();
    const res = await client.post('/knowledge/databases', body);
    return res.data;
  },

  updateKB: async (kbId: string, body: { name: string }) => {
    const client = createClient();
    const res = await client.put(`/knowledge/databases/${kbId}`, body);
    return res.data;
  },

  deleteKB: async (kbId: string) => {
    const client = createClient();
    const res = await client.delete(`/knowledge/databases/${kbId}`);
    return res.data;
  },

  // Documents
  listDocuments: async (kbId: string) => {
    const client = createClient();
    const res = await client.get(`/knowledge/databases/${kbId}/documents`);
    return res.data.documents;
  },

  listDocumentChunks: async (kbId: string, docId: string) => {
    const client = createClient();
    const res = await client.get(`/knowledge/databases/${kbId}/documents/${docId}/chunks`);
    return res.data as {
      document: { kb_id: string; doc_id: string; filename: string; created_at: string };
      chunks: Array<{ chunk_id: string; content: string }>;
    };
  },

  ingestDocument: async (kbId: string, body: IngestDocumentRequest) => {
    const client = createClient();
    const res = await client.post(`/knowledge/databases/${kbId}/documents`, body);
    return res.data;
  },

  updateDocument: async (
    kbId: string,
    docId: string,
    body: { filename?: string; content?: string; preset_id?: string; reindex?: boolean }
  ) => {
    const client = createClient();
    const res = await client.put(`/knowledge/databases/${kbId}/documents/${docId}`, body);
    return res.data;
  },

  reindexDocument: async (kbId: string, docId: string, body: { preset_id: string; content?: string }) => {
    const client = createClient();
    const res = await client.post(`/knowledge/databases/${kbId}/documents/${docId}/reindex`, body);
    return res.data;
  },

  deleteDocument: async (kbId: string, docId: string) => {
    const client = createClient();
    const res = await client.delete(`/knowledge/databases/${kbId}/documents/${docId}`);
    return res.data;
  },

  getChunk: async (kbId: string, chunkId: string) => {
    const client = createClient();
    const res = await client.get(`/knowledge/databases/${kbId}/chunks/${encodeURIComponent(chunkId)}`);
    return res.data as { chunk_id: string; kb_id: string; content: string; doc_id?: string | null; filename?: string | null };
  },

  uploadDocument: async (kbId: string, file: File) => {
    const client = createClient();
    const formData = new FormData();
    formData.append('file', file);
    const res = await client.post(`/knowledge/databases/${kbId}/documents/upload`, formData, {
      headers: { 'Content-Type': undefined },
    });
    return res.data;
  },

  // Query
  queryKB: async (kbId: string, body: QueryRequest) => {
    const client = createClient();
    const res = await client.post(`/knowledge/databases/${kbId}/query`, body);
    return res.data.results;
  },

  // Eval
  runEval: async (kbId: string, body: EvalRequest) => {
    const client = createClient();
    const res = await client.post(`/knowledge/databases/${kbId}/eval`, body);
    return res.data;
  },

  listEvals: async (kbId: string) => {
    const client = createClient();
    const res = await client.get(`/knowledge/databases/${kbId}/eval`);
    return res.data.runs;
  },

  getEvalRun: async (kbId: string, runId: string) => {
    const client = createClient();
    const res = await client.get(`/knowledge/databases/${kbId}/eval/${runId}`);
    return res.data;
  },

  // Graph
  getSubgraph: async (kbId: string, maxNodes = 200): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> => {
    const client = createClient();
    const res = await client.get(`/graph/${kbId}/subgraph`, { params: { max_nodes: maxNodes } });
    return res.data;
  },

  // Agent chat
  createRun: async (body: CreateRunRequest) => {
    const client = createClient();
    const res = await client.post('/agent/runs', body);
    return res.data;
  },

  getThreadHistory: async (threadId: string) => {
    const client = createClient();
    const res = await client.get(`/agent/thread/${threadId}/history`);
    return res.data.history;
  },

  getThreadView: async (threadId: string): Promise<ThreadViewResponse> => {
    const client = createClient();
    const res = await client.get(`/agent/thread/${threadId}/history`);
    return {
      history: Array.isArray(res.data?.history) ? res.data.history : [],
      active_run: res.data?.active_run ?? null,
      latest_run: res.data?.latest_run ?? null,
    };
  },

  getActiveRun: async (threadId: string) => {
    const client = createClient();
    const res = await client.get(`/agent/thread/${threadId}/active_run`);
    return res.data.run;
  },

  listThreads: async (limit = 40): Promise<ThreadSummary[]> => {
    const client = createClient();
    const res = await client.get('/agent/threads', { params: { limit } });
    return res.data.threads;
  },

  getUsageStats: async (days = 14): Promise<UsageStats> => {
    const client = createClient();
    const res = await client.get('/agent/stats', { params: { days } });
    return res.data;
  },

  getSystemReady: async (): Promise<SystemReady> => {
    const client = createClient();
    const res = await client.get('/system/ready', {
      validateStatus: (status) => status === 200 || status === 503,
    });
    return res.data;
  },

  getSystemInfo: async (): Promise<SystemInfo> => {
    const client = createClient();
    const res = await client.get('/system/info');
    return res.data;
  },

  submitFeedback: async (messageId: number, rating: string, reason?: string) => {
    const client = createClient();
    const res = await client.post(`/agent/message/${messageId}/feedback`, { rating, reason });
    return res.data;
  },

  cancelRequest: async (requestId: string) => {
    const client = createClient();
    const res = await client.post(`/agent/requests/${requestId}/cancel`);
    return res.data;
  },

  streamRunEvents: async function* (runId: string, signal?: AbortSignal): AsyncGenerator<SSEEvent> {
    const response = await fetch(`${API_BASE_URL}/agent/runs/${runId}/events`, {
      headers: {
        ...(authToken && { Authorization: `Bearer ${authToken}` }),
      },
      signal,
    });
    if (response.status === 401) {
      onUnauthorizedHandler?.();
      return;
    }
    if (!response.ok) {
      let detail = `Stream failed (HTTP ${response.status})`;
      try {
        const text = await response.text();
        if (text) {
          const parsed = JSON.parse(text);
          if (typeof parsed?.detail === 'string' && parsed.detail) detail = parsed.detail;
        }
      } catch {
        // keep HTTP fallback message
      }
      throw new Error(detail);
    }
    if (!response.body) {
      throw new Error('Response stream was empty.');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let receivedFinished = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const messages = buffer.split(/\r?\n\r?\n/);
      buffer = messages.pop() || '';

      for (const raw of messages) {
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        let eventType = 'message';
        let data = '';
        for (const line of raw.split(/\r?\n/)) {
          if (line.startsWith('event:')) {
            eventType = line.slice(6).replace(/^ /, '');
          } else if (line.startsWith('data:')) {
            const part = line.slice(5).replace(/^ /, '');
            data = data ? `${data}\n${part}` : part;
          }
        }
        if (!data) continue;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data) as Record<string, unknown>;
        } catch {
          continue;
        }
        yield { event: eventType as SSEEvent['event'], ...parsed } as SSEEvent;
        if (eventType === 'run-finished') {
          receivedFinished = true;
          return;
        }
      }
    }

    if (!receivedFinished && !signal?.aborted) {
      throw new Error('Connection closed before the response finished. Reload or retry.');
    }
  },
};
