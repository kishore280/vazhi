import { create } from 'zustand';
import { setAuthToken, setUnauthorizedHandler, apiClient } from '../lib/api';
import type { AuthUser } from '../lib/api';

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

const TOKEN_STORAGE_KEY = 'vazhi_auth_token';
const USER_STORAGE_KEY = 'vazhi_auth_user';
const THEME_STORAGE_KEY = 'vazhi_theme';

function getStoredToken(): string | null {
  try {
    const token = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (token) {
      setAuthToken(token);
      return token;
    }
  } catch {
    // localStorage may be unavailable
  }
  return null;
}

function getStoredUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw) as AuthUser;
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

function persistSession(token: string, user: AuthUser) {
  setAuthToken(token);
  try {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // ignore storage errors
  }
}

function clearStoredSession() {
  setAuthToken('');
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(USER_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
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
  token: string | null;
  user: AuthUser | null;
  themeMode: ThemeMode;
  kbs: KB[];
  selectedKbId: string | null;
  documents: Document[];
  loading: boolean;
  kbsLoading: boolean;
  docsLoading: boolean;
  uploading: boolean;
  querying: boolean;
  mutating: boolean;
  error: string | null;

  // Theme
  setThemeMode: (mode: ThemeMode) => void;

  // Auth
  login: (email: string, password: string) => Promise<boolean>;
  register: (email: string, password: string, displayName: string) => Promise<boolean>;
  hydrateAuth: () => Promise<void>;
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

export const useAppStore = create<AppStore>((set, get) => {
  setUnauthorizedHandler(() => {
    clearStoredSession();
    set({ token: null, user: null, kbs: [], selectedKbId: null, documents: [], error: null });
  });

  return {
    token: getStoredToken(),
    user: getStoredUser(),
    themeMode: getStoredThemeMode(),
    kbs: [],
    selectedKbId: null,
    documents: [],
    loading: false,
    kbsLoading: false,
    docsLoading: false,
    uploading: false,
    querying: false,
    mutating: false,
    error: null,

    setThemeMode: (mode: ThemeMode) => {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, mode);
      } catch {
        // ignore storage errors
      }
      set({ themeMode: mode });
    },

    login: async (email: string, password: string) => {
      set({ loading: true, error: null });
      try {
        const res = await apiClient.login(email.trim(), password);
        persistSession(res.access_token, res.user);
        set({ token: res.access_token, user: res.user, error: null });
        return true;
      } catch (err: any) {
        clearStoredSession();
        const detail = err?.response?.data?.detail;
        set({
          token: null,
          user: null,
          error: typeof detail === 'string' ? detail : (err as Error).message || 'Sign in failed.',
        });
        return false;
      } finally {
        set({ loading: false });
      }
    },

    register: async (email: string, password: string, displayName: string) => {
      set({ loading: true, error: null });
      try {
        const res = await apiClient.register(email.trim(), password, displayName.trim());
        persistSession(res.access_token, res.user);
        set({ token: res.access_token, user: res.user, error: null });
        return true;
      } catch (err: any) {
        clearStoredSession();
        const detail = err?.response?.data?.detail;
        set({
          token: null,
          user: null,
          error: typeof detail === 'string' ? detail : (err as Error).message || 'Registration failed.',
        });
        return false;
      } finally {
        set({ loading: false });
      }
    },

    hydrateAuth: async () => {
      if (!get().token) return;
      try {
        const user = await apiClient.me();
        const token = get().token;
        if (token) persistSession(token, user);
        set({ user });
      } catch (err: any) {
        if (err?.response?.status === 401) {
          clearStoredSession();
          set({ token: null, user: null, kbs: [], selectedKbId: null, documents: [] });
        }
      }
    },

    logout: () => {
      clearStoredSession();
      set({ token: null, user: null, kbs: [], selectedKbId: null, documents: [], error: null });
    },

    loadKBs: async () => {
      const state = get();
      if (!state.token) return;

      set({ kbsLoading: true, error: null });
      try {
        const kbs = await apiClient.listKBs();
        set({ kbs });
      } catch (err) {
        set({ error: (err as Error).message });
      } finally {
        set({ kbsLoading: false });
      }
    },

    createKB: async (name: string) => {
      const state = get();
      if (!state.token) return null;

      set({ mutating: true, error: null });
      try {
        const newKB = await apiClient.createKB({ name });
        set((s) => ({ kbs: [newKB, ...s.kbs] }));
        return newKB;
      } catch (err) {
        set({ error: (err as Error).message });
        return null;
      } finally {
        set({ mutating: false });
      }
    },

    updateKB: async (kbId: string, name: string) => {
      set({ mutating: true, error: null });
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
        set({ mutating: false });
      }
    },

    deleteKB: async (kbId: string) => {
      set({ mutating: true, error: null });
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
        set({ mutating: false });
      }
    },

    selectKB: (kbId: string) => {
      set({ selectedKbId: kbId, documents: [] });
    },

    loadDocuments: async (kbId: string) => {
      set({ docsLoading: true, error: null, selectedKbId: kbId, ...(get().selectedKbId !== kbId ? { documents: [] } : {}) });
      try {
        const documents = await apiClient.listDocuments(kbId);
        if (get().selectedKbId !== kbId) return;
        set({ documents });
      } catch (err) {
        if (get().selectedKbId !== kbId) return;
        set({ error: (err as Error).message });
      } finally {
        if (get().selectedKbId === kbId) {
          set({ docsLoading: false });
        }
      }
    },

    ingestDocument: async (kbId: string, content: string, filename?: string, presetId = 'general') => {
      set({ uploading: true, error: null });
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
        set({ uploading: false });
      }
    },

    updateDocument: async (kbId, docId, body) => {
      set({ mutating: true, error: null });
      try {
        await apiClient.updateDocument(kbId, docId, body);
        await get().loadDocuments(kbId);
        return true;
      } catch (err) {
        set({ error: (err as Error).message });
        return false;
      } finally {
        set({ mutating: false });
      }
    },

    deleteDocument: async (kbId: string, docId: string) => {
      set({ mutating: true, error: null });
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
        set({ mutating: false });
      }
    },

    uploadDocument: async (kbId: string, file: File) => {
      set({ uploading: true, error: null });
      try {
        await apiClient.uploadDocument(kbId, file);
        await get().loadDocuments(kbId);
        return true;
      } catch (err) {
        set({ error: (err as Error).message });
        return false;
      } finally {
        set({ uploading: false });
      }
    },

    queryKB: async (kbId: string, query: string, topK = 5, mode = 'hybrid', rerank = true) => {
      set({ querying: true, error: null });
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
        set({ querying: false });
      }
    },

    clearError: () => {
      set({ error: null });
    },
  };
});
