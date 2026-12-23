import { useState } from 'react';
import { Input, Button, Alert, Divider, Segmented } from 'antd';
import {
  SearchOutlined,
  ShareAltOutlined,
  ThunderboltOutlined,
  CheckCircleOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { BrandMark } from '../components/BrandMark';
import { useAppStore } from '../store/app';
import './Login.css';

const DEMO_EMAIL = 'demo@vazhi.ai';
const DEMO_PASSWORD = 'vazhi-demo-1234';

type AuthMode = 'signin' | 'signup';

export default function Login() {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  const login = useAppStore((state) => state.login);
  const register = useAppStore((state) => state.register);
  const loading = useAppStore((state) => state.loading);
  const error = useAppStore((state) => state.error);
  const clearError = useAppStore((state) => state.clearError);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password || loading) return;
    if (mode === 'signin') {
      await login(email, password);
    } else {
      await register(email, password, displayName);
    }
  };

  const handleDemoLogin = async () => {
    if (loading) return;
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    setMode('signin');
    await login(DEMO_EMAIL, DEMO_PASSWORD);
  };

  return (
    <div className="login-page">
      <div className="login-shell">
        <div className="login-hero">
          <div className="login-hero-brand">
            <BrandMark size={38} />
            <span>Vazhi</span>
          </div>
          <h1>Your private AI knowledge workspace.</h1>
          <p>
            Ingest PDFs and notes, test hybrid vector + BGE reranking, explore extracted Neo4j
            knowledge graphs, and run grounded agentic conversations with live tool traces.
          </p>
          <div className="login-features">
            <div className="login-feature">
              <SearchOutlined />
              <span>Hybrid BM25 + dense search with BGE reranking</span>
            </div>
            <div className="login-feature">
              <ShareAltOutlined />
              <span>Automated Neo4j knowledge graph extraction</span>
            </div>
            <div className="login-feature">
              <ThunderboltOutlined />
              <span>Streaming LangGraph agent with tool call tracing</span>
            </div>
            <div className="login-feature">
              <CheckCircleOutlined />
              <span>Built-in RAG benchmark generation & LLM judge</span>
            </div>
          </div>
        </div>

        <div className="login-card">
          <h2>{mode === 'signin' ? 'Sign in to workspace' : 'Create your account'}</h2>
          <p className="login-card-sub">
            {mode === 'signin'
              ? 'Use your account credentials or continue with the demo workspace.'
              : 'Create a private workspace isolated to your account.'}
          </p>

          <Segmented
            block
            value={mode}
            onChange={(val) => {
              clearError();
              setMode(val as AuthMode);
            }}
            options={[
              { label: 'Sign in', value: 'signin' },
              { label: 'Create account', value: 'signup' },
            ]}
            style={{ marginBottom: 18 }}
          />

          {error ? (
            <Alert
              message={error}
              type="error"
              closable
              onClose={clearError}
              style={{ marginBottom: 16, textAlign: 'left' }}
            />
          ) : null}

          <form onSubmit={handleSubmit} className="login-form">
            {mode === 'signup' ? (
              <div className="login-field">
                <label htmlFor="name-input" className="login-label">
                  Name
                </label>
                <Input
                  id="name-input"
                  placeholder="Alex Rivera"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  size="large"
                  autoComplete="name"
                />
              </div>
            ) : null}

            <div className="login-field">
              <label htmlFor="email-input" className="login-label">
                Email
              </label>
              <Input
                id="email-input"
                type="email"
                placeholder="you@company.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                size="large"
                autoComplete="email"
                required
              />
            </div>

            <div className="login-field">
              <label htmlFor="password-input" className="login-label">
                Password
              </label>
              <Input.Password
                id="password-input"
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                size="large"
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                required
              />
            </div>

            <Button
              id="login-submit-btn"
              type="primary"
              htmlType="submit"
              size="large"
              block
              loading={loading}
              style={{ marginTop: 6, height: 42, fontWeight: 600 }}
            >
              {mode === 'signin' ? 'Sign in' : 'Create account'}
            </Button>
          </form>

          <Divider plain style={{ margin: '18px 0 14px', fontSize: 12, color: 'var(--text-muted)' }}>
            or
          </Divider>

          <Button
            id="demo-login-btn"
            size="large"
            block
            icon={<UserOutlined />}
            disabled={loading}
            onClick={handleDemoLogin}
            style={{ height: 42, fontWeight: 600 }}
          >
            Continue as Demo User
          </Button>

          <p className="login-hint">
            Demo: <code>{DEMO_EMAIL}</code> / <code>{DEMO_PASSWORD}</code>
          </p>
        </div>
      </div>
    </div>
  );
}
