'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { resetTabUser } from './api';

interface AuthState {
  token: string | null;
  refreshToken: string | null;
  user: { id: string; email: string; name?: string } | null;
  workspace: { id: string; slug: string; name: string } | null;
  setAuth: (token: string, user: any, workspace: any, refreshToken?: string) => void;
  setWorkspace: (workspace: { id: string; slug: string; name: string }) => void;
  clear: () => void;
}

export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      refreshToken: null,
      user: null,
      workspace: null,
      setAuth: (token, user, workspace, refreshToken) => {
        if (typeof window !== 'undefined') {
          localStorage.setItem('xrules_token', token);
          if (refreshToken) localStorage.setItem('xrules_refresh_token', refreshToken);
        }
        resetTabUser(user?.email ?? null);
        set({ token, user, workspace, refreshToken: refreshToken ?? null });
      },
      setWorkspace: (workspace) => set({ workspace }),
      clear: () => {
        if (typeof window !== 'undefined') {
          localStorage.removeItem('xrules_token');
          localStorage.removeItem('xrules_refresh_token');
        }
        resetTabUser(null);
        set({ token: null, refreshToken: null, user: null, workspace: null });
      },
    }),
    { name: 'xrules-auth' },
  ),
);

interface ProjectState {
  currentProjectId: string | null;
  setCurrentProject: (id: string | null) => void;
}

export const useProject = create<ProjectState>()(
  persist(
    (set) => ({
      currentProjectId: null,
      setCurrentProject: (id) => set({ currentProjectId: id }),
    }),
    { name: 'xrules-project' },
  ),
);

interface ThemeState {
  theme: 'light' | 'dark';
  setTheme: (t: 'light' | 'dark') => void;
  toggle: () => void;
}

export const useTheme = create<ThemeState>()(
  persist(
    (set, get) => ({
      theme: 'light',
      setTheme: () => {
        if (typeof document !== 'undefined') document.documentElement.setAttribute('data-theme', 'light');
        set({ theme: 'light' });
      },
      toggle: () => {
        const next = get().theme === 'light' ? 'dark' : 'light';
        get().setTheme(next);
      },
    }),
    {
      name: 'xrules-theme',
      onRehydrateStorage: () => (state) => {
        if (state && typeof document !== 'undefined') {
          document.documentElement.setAttribute('data-theme', 'light');
        }
      },
    },
  ),
);
