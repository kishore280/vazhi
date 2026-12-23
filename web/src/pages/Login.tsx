import { useState } from 'react';
import { Input, Button, Alert } from 'antd';
import {
  SearchOutlined,
  ShareAltOutlined,
  ThunderboltOutlined,
  CheckCircleOutlined,
} from '@ant-design/icons';
import { BrandMark } from '../components/BrandMark';
import { useAppStore } from '../store/app';
import './Login.css';

export default function Login() {
  const [keyInput, setKeyInput] = useState('');
  const loginWithKey = useAppStore((state) => state.loginWithKey);
  const loading = useAppStore((state) => state.loading);
  const error = useAppStore((state) => state.error);
  const clearError = useAppStore((state) => state.clearError);

  const handleLogin = async () => {
    if (!keyInput.trim() || loading) return;
    await loginWithKey(keyInput);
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
          <h2>Sign in to workspace</h2>
          <p className="login-card-sub">Enter your API key to continue</p>

          {error ? (
            <Alert
              message={error}
              type="error"
              closable
              onClose={clearError}
              style={{ marginBottom: 16, textAlign: 'left' }}
            />
          ) : null}

          <Input.Password
            id="api-key-input"
            placeholder="API key"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            onPressEnter={handleLogin}
            size="large"
            autoFocus
          />

          <Button
            id="login-continue-btn"
            type="primary"
            size="large"
            block
            loading={loading}
            onClick={handleLogin}
            style={{ marginTop: 14, height: 42, fontWeight: 600 }}
          >
            Continue
          </Button>

          <p className="login-hint">
            Configured via <code>DEV_API_KEY</code> in <code>backend/.env</code>
          </p>
        </div>
      </div>
    </div>
  );
}
