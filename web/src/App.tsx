import { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { useAppStore } from './store/app';
import AppLayout from './layouts/AppLayout';
import Login from './pages/Login';
import KBList from './pages/KBList';
import KBDetail from './pages/KBDetail';
import Chat from './pages/Chat';
import Usage from './pages/Usage';

function App() {
  const token = useAppStore((state) => state.token);
  const hydrateAuth = useAppStore((state) => state.hydrateAuth);
  const themeMode = useAppStore((state) => state.themeMode);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  );

  useEffect(() => {
    if (token) {
      void hydrateAuth();
    }
  }, [token, hydrateAuth]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemDark);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }, [isDark]);

  const theme = {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: isDark ? '#5578f5' : '#2554e8',
      colorBgContainer: isDark ? '#151922' : '#ffffff',
      colorBgElevated: isDark ? '#1b202b' : '#ffffff',
      colorBorder: isDark ? '#232938' : '#e5e8ef',
      borderRadius: 10,
      fontFamily:
        "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    },
  };

  return (
    <ConfigProvider theme={theme}>
      <BrowserRouter>
        <Routes>
          {!token ? (
            <>
              <Route path="/login" element={<Login />} />
              <Route path="*" element={<Navigate to="/login" />} />
            </>
          ) : (
            <Route element={<AppLayout />}>
              <Route path="/" element={<KBList />} />
              <Route path="/kb/:kbId" element={<KBDetail />} />
              <Route path="/chat" element={<Chat />} />
              <Route path="/chat/:threadId" element={<Chat />} />
              <Route path="/usage" element={<Usage />} />
              <Route path="*" element={<Navigate to="/" />} />
            </Route>
          )}
        </Routes>
      </BrowserRouter>
    </ConfigProvider>
  );
}

export default App;
