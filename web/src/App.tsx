import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, RouterProvider } from 'react-router-dom';
import { api, BASE } from './lib/api';
import type { User } from './lib/types';
import { ConfirmProvider, ToastProvider } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectLayout } from './pages/ProjectLayout';
import { ProjectHome } from './pages/ProjectHome';
import { NotePage } from './pages/NotePage';
import { TrashPage } from './pages/TrashPage';
import { SettingsPage } from './pages/SettingsPage';
import { SearchPage } from './pages/SearchPage';
import { TimelinePage } from './timeline/TimelinePage';
import { DiagramPage } from './diagram/DiagramPage';
import { BoardPage } from './board/BoardPage';

type AuthState = { user: User; users: Map<number, User>; logout: () => Promise<void>; desktop: boolean };
const AuthCtx = createContext<AuthState>(null!);
export const useAuth = () => useContext(AuthCtx);
export const useUserName = () => {
  const { users } = useAuth();
  return (id: number | null | undefined) => (id != null ? users.get(id)?.name ?? '—' : '—');
};

// ---------- Тема ----------
export type Theme = 'light' | 'dark';
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const t = document.documentElement.dataset.theme as Theme | undefined;
    return t ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  });
  // Сообщаем Electron-обёртке тему — чтобы затемнились рамка окна и меню
  useEffect(() => {
    window.storyworkshop?.setTheme(theme);
  }, [theme]);
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next = t === 'light' ? 'dark' : 'light';
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem('sw-theme', next); } catch { /* ignore */ }
      return next;
    });
  }, []);
  return [theme, toggle];
}

function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ user: User | null; users: User[]; desktop: boolean; loading: boolean }>({ user: null, users: [], desktop: false, loading: true });

  const load = useCallback(async () => {
    try {
      const { user, desktop } = await api.get<{ user: User; desktop?: boolean }>('/auth/me');
      const users = await api.get<User[]>('/users');
      setState({ user, users, desktop: !!desktop, loading: false });
    } catch {
      setState({ user: null, users: [], desktop: false, loading: false });
    }
  }, []);

  useEffect(() => {
    load();
    const onExpired = () => setState((s) => ({ ...s, user: null }));
    window.addEventListener('sw-auth-required', onExpired);
    return () => window.removeEventListener('sw-auth-required', onExpired);
  }, [load]);

  if (state.loading) return <div className="center-screen muted">Загрузка…</div>;
  if (!state.user) return <LoginPage onLogin={load} />;
  const value: AuthState = {
    user: state.user,
    users: new Map(state.users.map((u) => [u.id, u])),
    desktop: state.desktop,
    logout: async () => {
      await api.post('/auth/logout').catch(() => {});
      setState({ user: null, users: [], desktop: false, loading: false });
    },
  };
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

const router = createBrowserRouter(
  [
    {
      path: '/',
      element: <AuthGate><Outlet /></AuthGate>,
      children: [
        { index: true, element: <ProjectsPage /> },
        {
          path: 'p/:pid',
          element: <ProjectLayout />,
          children: [
            { index: true, element: <ProjectHome /> },
            { path: 'n/:nid', element: <NotePage /> },
            { path: 't/:tid', element: <TimelinePage /> },
            { path: 'd/:did', element: <DiagramPage /> },
            { path: 'b/:bid', element: <BoardPage /> },
            { path: 'trash', element: <TrashPage /> },
            { path: 'settings', element: <SettingsPage /> },
            { path: 'search', element: <SearchPage /> },
          ],
        },
        { path: '*', element: <Navigate to="/" replace /> },
      ],
    },
  ],
  { basename: BASE || '/' },
);

export function App() {
  return (
    <ToastProvider>
      <ConfirmProvider>
        <RouterProvider router={router} />
      </ConfirmProvider>
    </ToastProvider>
  );
}
