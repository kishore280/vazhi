import { useEffect, useState } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import { Popover, Tooltip } from 'antd';
import {
  MessageOutlined,
  DatabaseOutlined,
  BarChartOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  PlusOutlined,
  LogoutOutlined,
  SunOutlined,
  MoonOutlined,
  CheckCircleFilled,
  ExclamationCircleFilled,
} from '@ant-design/icons';
import { BrandMark } from '../components/BrandMark';
import { useAppStore } from '../store/app';
import { useChatStore } from '../store/chat';
import { apiClient } from '../lib/api';
import type { SystemInfo, SystemReady } from '../lib/api';
import './AppLayout.css';

interface NavItem {
  key: string;
  label: string;
  icon: React.ReactNode;
  path: string;
}

const NAV_ITEMS: NavItem[] = [
  { key: 'chat', label: 'Agent', icon: <MessageOutlined />, path: '/chat' },
  { key: 'kb', label: 'Knowledge Bases', icon: <DatabaseOutlined />, path: '/' },
  { key: 'usage', label: 'Usage', icon: <BarChartOutlined />, path: '/usage' },
];

export default function AppLayout() {
  const [collapsed, setCollapsed] = useState(false);
  const [systemStatus, setSystemStatus] = useState<SystemReady | null>(null);
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const logout = useAppStore((state) => state.logout);
  const user = useAppStore((state) => state.user);
  const themeMode = useAppStore((state) => state.themeMode);
  const setThemeMode = useAppStore((state) => state.setThemeMode);
  const threads = useChatStore((state) => state.threads);
  const loadThreads = useChatStore((state) => state.loadThreads);

  useEffect(() => {
    void loadThreads();
    apiClient
      .getSystemInfo()
      .then(setSystemInfo)
      .catch(() => {});

    const checkHealth = () => {
      apiClient
        .getSystemReady()
        .then((res) => setSystemStatus(res))
        .catch(() => setSystemStatus({ status: 'not_ready', checks: { api: 'unreachable' } }));
    };
    checkHealth();
    const timer = window.setInterval(checkHealth, 30_000);
    return () => window.clearInterval(timer);
  }, [loadThreads]);

  const isActive = (path: string) =>
    path === '/'
      ? location.pathname === '/' || location.pathname.startsWith('/kb/')
      : location.pathname.startsWith(path);

  const isDark =
    themeMode === 'dark' ||
    (themeMode === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);

  const toggleTheme = () => {
    setThemeMode(isDark ? 'light' : 'dark');
  };

  const isReady = systemStatus?.status === 'ready';

  const statusPopoverContent = (
    <div className="status-popover">
      <div className="status-popover-title">Platform Health</div>
      {systemStatus ? (
        <div className="status-popover-list">
          {Object.entries(systemStatus.checks).map(([key, val]) => {
            const ok = val === 'ok';
            return (
              <div key={key} className="status-popover-row">
                <span className="status-popover-key">{key}</span>
                <span className={ok ? 'status-val-ok' : 'status-val-err'}>
                  {ok ? <CheckCircleFilled /> : <ExclamationCircleFilled />} {val}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="status-popover-meta">Checking services…</div>
      )}
      {systemInfo ? (
        <div className="status-popover-models">
          <div><span>Chat</span><code>{systemInfo.chat_model}</code></div>
          <div><span>Embed</span><code>{systemInfo.embed_model}</code></div>
          <div><span>Rerank</span><code>{systemInfo.rerank_model || 'disabled'}</code></div>
          {typeof systemInfo.graph_enabled === 'boolean' ? (
            <div><span>Graph</span><code>{systemInfo.graph_enabled ? 'enabled' : 'disabled'}</code></div>
          ) : null}
          {typeof systemInfo.storage_configured === 'boolean' ? (
            <div><span>Storage</span><code>{systemInfo.storage_configured ? 'configured' : 'disabled'}</code></div>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="app-layout">
      <aside className={collapsed ? 'sidebar sidebar-collapsed' : 'sidebar'}>
        <div className="sidebar-brand">
          {!collapsed && (
            <button
              type="button"
              className="brand-home-btn"
              onClick={() => navigate('/')}
              aria-label="Vazhi home"
            >
              <BrandMark size={28} />
              <span className="brand-name">Vazhi</span>
            </button>
          )}
          <Tooltip title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} placement="right">
            <button
              className="icon-btn sidebar-collapse-btn"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              onClick={() => setCollapsed(!collapsed)}
            >
              {collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            </button>
          </Tooltip>
        </div>

        <Tooltip title="New chat" placement="right" open={collapsed ? undefined : false}>
          <button
            type="button"
            className="new-chat-cta"
            onClick={() => navigate('/chat')}
          >
            <PlusOutlined />
            {!collapsed && <span>New chat</span>}
          </button>
        </Tooltip>

        <nav className="nav" aria-label="Main navigation">
          {!collapsed ? <div className="sidebar-section-label">Workspace</div> : null}
          {NAV_ITEMS.map((item) => (
            <Tooltip
              key={item.key}
              title={item.label}
              placement="right"
              open={collapsed ? undefined : false}
            >
              <button
                type="button"
                className={isActive(item.path) ? 'nav-item nav-item-active' : 'nav-item'}
                onClick={() => navigate(item.path)}
              >
                <span className="nav-item-icon">{item.icon}</span>
                {!collapsed && <span className="nav-text">{item.label}</span>}
              </button>
            </Tooltip>
          ))}
        </nav>

        {!collapsed ? (
          <div className="sidebar-threads">
            <div className="sidebar-section-label">Recent chats</div>
            {threads.length === 0 ? (
              <div className="threads-empty">No conversations yet</div>
            ) : (
              <div className="threads-list">
                {threads.map((t) => {
                  const active = location.pathname === `/chat/${t.thread_id}`;
                  return (
                    <button
                      key={t.thread_id}
                      type="button"
                      className={active ? 'thread-item thread-item-active' : 'thread-item'}
                      title={t.title}
                      onClick={() => navigate(`/chat/${t.thread_id}`)}
                    >
                      <MessageOutlined className="thread-item-icon" />
                      <span className="thread-item-title">{t.title}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <div className="fill" />
        )}

        <div className="sidebar-footer">
          <Popover content={statusPopoverContent} trigger="click" placement="topLeft">
            <button
              type="button"
              className="system-status-btn"
              aria-label={`Backend status: ${isReady ? 'ready' : 'degraded'}`}
            >
              <span
                className={`status-dot ${
                  systemStatus === null ? 'status-dot-pending' : isReady ? 'status-dot-ok' : 'status-dot-error'
                }`}
              />
              {!collapsed && (
                <span className="status-label">
                  {systemStatus === null ? 'Checking…' : isReady ? 'All systems ready' : 'Service degraded'}
                </span>
              )}
            </button>
          </Popover>

          {!collapsed && user ? (
            <div className="sidebar-user-pill" title={`${user.email} (${user.role})`}>
              <span className="sidebar-user-avatar">
                {(user.display_name || user.email || 'U').charAt(0).toUpperCase()}
              </span>
              <span className="sidebar-user-meta">
                <span className="sidebar-user-name">{user.display_name || user.email}</span>
                <span className="sidebar-user-email">{user.email}</span>
              </span>
            </div>
          ) : null}

          <div className={collapsed ? 'footer-actions footer-actions-col' : 'footer-actions'}>
            <Tooltip title={isDark ? 'Switch to light mode' : 'Switch to dark mode'} placement="right">
              <button
                type="button"
                className="nav-item footer-action-btn"
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                onClick={toggleTheme}
              >
                {isDark ? <SunOutlined /> : <MoonOutlined />}
                {!collapsed && <span className="nav-text">{isDark ? 'Light mode' : 'Dark mode'}</span>}
              </button>
            </Tooltip>
            <Tooltip title="Log out" placement="right" open={collapsed ? undefined : false}>
              <button
                type="button"
                className="icon-btn logout-btn"
                aria-label="Log out"
                onClick={logout}
              >
                <LogoutOutlined />
              </button>
            </Tooltip>
          </div>
        </div>
      </aside>

      <main id="app-router-view">
        <Outlet />
      </main>
    </div>
  );
}
