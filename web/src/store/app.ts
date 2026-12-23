import { create } from 'zustand';
import { setApiKey, apiClient } from '../lib/api';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface KB {
  kb_id: string;
  name: string;
  created_at: string;
  created_by: string;
}

export interface Document {
  kb_id: string;
  doc_id: string;
  filename: string;
  created_at: string;
}

export interface QueryResult {
  chunk_id: string;
  content: string;
  score: number;
  doc_id?: string | null;
  filename?: string | null;
  vector_score?: number;
  rerank_score?: number;
}

const API_KEY_STORAGE_KEY = 'vazhi_api_key';
const THEME_STORAGE_KEY = 'vazhi_theme';

function getStoredApiKey(): string | null {
  try {
    const key = localStorage.getItem(API_KEY_STORAGE_KEY);
    if (key) {
      setApiKey(key);
      return key;
    }
  } catch {
    // localStorage may be unavailable
  }
  return null;
}

function getStoredThemeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      return stored;
    }
  } catch {
    // ignore storage errors
  }
  return 'light';
}

interface AppStore {
  apiKey: string | null;
  themeMode: ThemeMode;
  kbs: KB[];
  selectedKbId: string | null;
  documents: Document[];
  loading: boolean;
  error: string | null;

  // Theme
  setThemeMode: (mode: ThemeMode) => void;

  // Auth
  setApiKey: (key: string) => void;
  loginWithKey: (key: string) => Promise<boolean>;
  logout: () => void;

  // KBs
  loadKBs: () => Promise<void>;
  createKB: (name: string) => Promise<KB | null>;
  updateKB: (kbId: string, name: string) => Promise<KB | null>;
  deleteKB: (kbId: string) => Promise<boolean>;
  selectKB: (kbId: string) => void;

  // Documents
  loadDocuments: (kbId: string) => Promise<void>;
  ingestDocument: (kbId: string, content: string, filename?: string, presetId?: string) => Promise<boolean>;
  updateDocument: (
    kbId: string,
    docId: string,
    body: { filename?: string; content?: string; preset_id?: string; reindex?: boolean }
  ) => Promise<boolean>;
  deleteDocument: (kbId: string, docId: string) => Promise<boolean>;
  uploadDocument: (kbId: string, file: File) => Promise<boolean>;

  // Query
  queryKB: (
    kbId: string,
    query: string,
    topK?: number,
    mode?: 'hybrid' | 'vector',
    rerank?: boolean
  ) => Promise<QueryResult[]>;

  // State reset
  clearError: () => void;
}

export const useAppStore = create<AppStore>((set, get) => ({
  apiKey: getStoredApiKey(),
  themeMode: getStoredThemeMode(),
  kbs: [],
  selectedKbId: null,
  documents: [],
  loading: false,
  error: null,

  setThemeMode: (mode: ThemeMode) => {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // ignore storage errors
    }
    set({ themeMode: mode });
  },

  setApiKey: (key: string) => {
    setApiKey(key);
    try {
      localStorage.setItem(API_KEY_STORAGE_KEY, key);
    } catch {
      // ignore storage errors
    }
    set({ apiKey: key });
  },

  loginWithKey: async (key: string) => {
    const trimmed = key.trim();
    if (!trimmed) return false;
    set({ loading: true, error: null });
    setApiKey(trimmed);
    try {
      const kbs = await apiClient.listKBs();
      try {
        localStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
      } catch {
        // ignore storage errors
      }
      set({ apiKey: trimmed, kbs, error: null });
      return true;
    } catch (err: any) {
      setApiKey('');
      const status = err?.response?.status;
      const msg =
        status === 401
          ? 'Invalid API key. Check DEV_API_KEY in backend/.env and try again.'
          : (err as Error).message || 'Could not reach the backend server.';
      set({ error: msg });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  logout: () => {
    setApiKey('');
    try {
      localStorage.removeItem(API_KEY_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    set({ apiKey: null, kbs: [], selectedKbId: null, documents: [], error: null });
  },

  loadKBs: async () => {
    const state = get();
    if (!state.apiKey) return;

    set({ loading: true, error: null });
    try {
      const kbs = await apiClient.listKBs();
      set({ kbs });
    } catch (err) {
      set({ error: (err as Error).message });
    } finally {
      set({ loading: false });
    }
  },

  createKB: async (name: string) => {
    const state = get();
    if (!state.apiKey) return null;

    set({ loading: true, error: null });
    try {
      const newKB = await apiClient.createKB({ name });
      set({ kbs: [newKB, ...state.kbs] });
      return newKB;
    } catch (err) {
      set({ error: (err as Error).message });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  updateKB: async (kbId: string, name: string) => {
    set({ loading: true, error: null });
    try {
      const updated = await apiClient.updateKB(kbId, { name });
      set((state) => ({
        kbs: state.kbs.map((kb) => (kb.kb_id === kbId ? updated : kb)),
      }));
      return updated;
    } catch (err) {
      set({ error: (err as Error).message });
      return null;
    } finally {
      set({ loading: false });
    }
  },

  deleteKB: async (kbId: string) => {
    set({ loading: true, error: null });
    try {
      await apiClient.deleteKB(kbId);
      set((state) => ({
        kbs: state.kbs.filter((kb) => kb.kb_id !== kbId),
        selectedKbId: state.selectedKbId === kbId ? null : state.selectedKbId,
        documents: state.selectedKbId === kbId ? [] : state.documents,
      }));
      return true;
    } catch (err) {
      set({ error: (err as Error).message });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  selectKB: (kbId: string) => {
    set({ selectedKbId: kbId, documents: [] });
  },

  loadDocuments: async (kbId: string) => {
    set({ loading: true, error: null });
    try {
      const documents = await apiClient.listDocuments(kbId);
      set({ documents });
    } catch (err) {
      set({ error: (err as Error).message });
    } finally {
      set({ loading: false });
    }
  },

  ingestDocument: async (kbId: string, content: string, filename?: string, presetId = 'general') => {
    set({ loading: true, error: null });
    try {
      await apiClient.ingestDocument(kbId, {
        content,
        filename: filename || 'document.md',
        preset_id: presetId,
      });
      await get().loadDocuments(kbId);
      return true;
    } catch (err) {
      set({ error: (err as Error).message });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  updateDocument: async (kbId, docId, body) => {
    set({ loading: true, error: null });
    try {
      await apiClient.updateDocument(kbId, docId, body);
      await get().loadDocuments(kbId);
      return true;
    } catch (err) {
      set({ error: (err as Error).message });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  deleteDocument: async (kbId: string, docId: string) => {
    set({ loading: true, error: null });
    try {
      await apiClient.deleteDocument(kbId, docId);
      set((state) => ({
        documents: state.documents.filter((d) => d.doc_id !== docId),
      }));
      return true;
    } catch (err) {
      set({ error: (err as Error).message });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  uploadDocument: async (kbId: string, file: File) => {
    set({ loading: true, error: null });
    try {
      await apiClient.uploadDocument(kbId, file);
      await get().loadDocuments(kbId);
      return true;
    } catch (err) {
      set({ error: (err as Error).message });
      return false;
    } finally {
      set({ loading: false });
    }
  },

  queryKB: async (kbId: string, query: string, topK = 5, mode = 'hybrid', rerank = true) => {
    set({ loading: true, error: null });
    try {
      const results = await apiClient.queryKB(kbId, {
        query_text: query,
        top_k: topK,
        mode,
        rerank,
      });
      return results;
    } catch (err) {
      set({ error: (err as Error).message });
      return [];
    } finally {
      set({ loading: false });
    }
  },

  clearError: () => {
    set({ error: null });
  },
}));
