import { memo, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button, Select, Tag, Tooltip, message as antdMessage } from 'antd';
import {
  ArrowUpOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  CloseCircleOutlined,
  CopyOutlined,
  DatabaseOutlined,
  DislikeFilled,
  DislikeOutlined,
  DownOutlined,
  LikeFilled,
  LikeOutlined,
  LoadingOutlined,
  PauseOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  ToolOutlined,
  BookOutlined,
  ShareAltOutlined,
  ExperimentOutlined,
} from '@ant-design/icons';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { apiClient } from '../lib/api';
import type { SourceReference, SystemInfo, ToolStep } from '../lib/api';
import { useChatStore } from '../store/chat';
import type { ChatMessage } from '../store/chat';
import { BrandMark } from '../components/BrandMark';
import {
  KnowledgeSourceSection,
  SourceChunksModal,
  groupSourcesByFile,
} from '../components/SourceCitations';
import type { GroupedSource } from '../components/SourceCitations';
import './Chat.css';

function newThreadId(): string {
  return crypto.randomUUID();
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

const STARTER_PROMPTS = [
  {
    icon: <BookOutlined />,
    title: 'Summarize knowledge base',
    prompt: 'Summarize what is in my knowledge base',
  },
  {
    icon: <ShareAltOutlined />,
    title: 'Explore entity graph',
    prompt: 'List key entities and how they relate',
  },
  {
    icon: <ExperimentOutlined />,
    title: 'Test retrieval quality',
    prompt: 'Help me test retrieval quality for a topic',
  },
];

export default function Chat() {
  const { threadId: routeThreadId } = useParams<{ threadId: string }>();
  const navigate = useNavigate();
  const {
    messages,
    threads,
    sending,
    error,
    selectedKbIds,
    setSelectedKbIds,
    startThread,
    loadHistory,
    sendMessage,
    regenerateLast,
    submitFeedback,
    stopGeneration,
    clearError,
  } = useChatStore();

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [knowledgeBases, setKnowledgeBases] = useState<Array<{ kb_id: string; name: string }>>([]);
  const [activeSource, setActiveSource] = useState<{
    group: GroupedSource;
    chunkId?: string | null;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const freshThreadIdRef = useRef<string | null>(null);

  useEffect(() => {
    apiClient
      .getSystemInfo()
      .then(setSystemInfo)
      .catch(() => {});
    apiClient
      .listKBs()
      .then((res: Array<{ kb_id: string; name: string }>) => setKnowledgeBases(res || []))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (routeThreadId) {
      if (freshThreadIdRef.current === routeThreadId) {
        freshThreadIdRef.current = null;
        return;
      }
      loadHistory(routeThreadId);
    } else {
      const id = newThreadId();
      freshThreadIdRef.current = id;
      startThread(id);
      navigate(`/chat/${id}`, { replace: true });
    }
  }, [routeThreadId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = async (content: string) => {
    if (!routeThreadId || sending) return;
    await sendMessage(routeThreadId, content);
  };

  const handleRegenerate = async () => {
    if (!routeThreadId || sending) return;
    await regenerateLast(routeThreadId);
  };

  const handleNewChat = () => {
    const id = newThreadId();
    freshThreadIdRef.current = id;
    startThread(id);
    navigate(`/chat/${id}`);
  };

  const handleSelectSourceGroup = (group: GroupedSource) => {
    setActiveSource({ group, chunkId: null });
  };

  const handleOpenInlineCitation = (sources: SourceReference[] | undefined, citeRef: string) => {
    if (!sources || sources.length === 0) return;
    const numericId = Number(citeRef);
    const matched =
      Number.isInteger(numericId) && numericId > 0
        ? sources.find((s) => s.cite_id === numericId)
        : undefined;
    const targetChunkId = matched?.chunk_id || citeRef;
    const groups = groupSourcesByFile(sources);
    const group =
      groups.find((g) => g.chunks.some((c) => c.chunk_id === targetChunkId)) ||
      groups.find((g) => g.filename === citeRef);
    if (group) {
      setActiveSource({ group, chunkId: matched?.chunk_id || targetChunkId });
    }
  };

  const activeThread = threads.find((t) => t.thread_id === routeThreadId);
  const headerTitle =
    activeThread?.title || (messages.length > 0 ? messages[0].content.slice(0, 48) : 'New chat');

  const lastAssistantIdx = messages.findLastIndex((m) => m.type === 'ai');

  return (
    <div className="chat">
      <div className="chat-header">
        <div className="header__left">
          <span className="conversation-title">{headerTitle}</span>
        </div>
        <div className="header__right">
          {systemInfo ? (
            <Tooltip
              title={`Chat: ${systemInfo.chat_model} (${systemInfo.chat_provider}) · Embed: ${systemInfo.embed_model}${systemInfo.rerank_model ? ` · Rerank: ${systemInfo.rerank_model}` : ''}`}
            >
              <Tag className="model-badge" bordered={false}>
                <span className="model-badge-dot" />
                {systemInfo.chat_model}
                <span className="model-badge-provider">· {systemInfo.chat_provider}</span>
              </Tag>
            </Tooltip>
          ) : null}
          <Tooltip title="New chat">
            <button className="agent-nav-btn" aria-label="New chat" onClick={handleNewChat}>
              <PlusOutlined />
            </button>
          </Tooltip>
        </div>
      </div>

      {error ? (
        <div className="chat-error-banner" role="alert">
          <span>{error}</span>
          <div className="chat-error-actions">
            {messages.some((m) => m.type === 'human') && !sending ? (
              <button onClick={handleRegenerate} className="chat-error-retry" type="button">
                Retry
              </button>
            ) : null}
            <button onClick={clearError} className="chat-error-close" aria-label="Dismiss error" type="button">
              ×
            </button>
          </div>
        </div>
      ) : null}

      <MessageList
        messages={messages}
        lastAssistantIdx={lastAssistantIdx}
        sending={sending}
        bottomRef={bottomRef}
        onSelectPrompt={handleSend}
        onFeedback={submitFeedback}
        onRegenerate={handleRegenerate}
        onSelectSourceGroup={handleSelectSourceGroup}
        onOpenInlineCitation={handleOpenInlineCitation}
      />

      <Composer
        sending={sending}
        knowledgeBases={knowledgeBases}
        selectedKbIds={selectedKbIds}
        onChangeKbIds={setSelectedKbIds}
        onSend={handleSend}
        onStop={stopGeneration}
      />

      <SourceChunksModal
        open={Boolean(activeSource)}
        group={activeSource?.group ?? null}
        highlightChunkId={activeSource?.chunkId}
        onClose={() => setActiveSource(null)}
      />
    </div>
  );
}

function GeneratingStatus({ label, startedAtMs }: { label: string; startedAtMs?: number }) {
  const [elapsedSec, setElapsedSec] = useState(() =>
    startedAtMs ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)) : 0
  );

  useEffect(() => {
    if (!startedAtMs) return;
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [startedAtMs]);

  return (
    <div className="generating-status">
      <div className="loading-dots">
        <div />
        <div />
        <div />
      </div>
      <span>{label}</span>
      {elapsedSec >= 3 ? <span className="generating-elapsed">{elapsedSec}s</span> : null}
    </div>
  );
}

const ToolTracePanel = memo(function ToolTracePanel({ steps }: { steps: ToolStep[] }) {
  const hasRunning = steps.some((s) => s.status === 'running');
  const [expanded, setExpanded] = useState(hasRunning);

  useEffect(() => {
    if (hasRunning) setExpanded(true);
  }, [hasRunning]);

  const errorCount = steps.filter((s) => s.status === 'error').length;
  const label = hasRunning
    ? `Running ${steps.length} tool call${steps.length === 1 ? '' : 's'}…`
    : errorCount > 0
      ? `Used ${steps.length} tool${steps.length === 1 ? '' : 's'} (${errorCount} error)`
      : `Used ${steps.length} tool${steps.length === 1 ? '' : 's'}`;

  return (
    <div className="tool-trace">
      <button
        type="button"
        className="tool-trace-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
      >
        <ToolOutlined className="tool-trace-icon" />
        <span>{label}</span>
        {expanded ? <DownOutlined className="tool-trace-chevron" /> : <RightOutlined className="tool-trace-chevron" />}
      </button>
      {expanded ? (
        <div className="tool-trace-body">
          {steps.map((step) => (
            <div key={step.id} className="tool-step">
              <div className="tool-step-header">
                <span className={`tool-step-status tool-step-${step.status}`}>
                  {step.status === 'running' ? (
                    <LoadingOutlined />
                  ) : step.status === 'error' ? (
                    <CloseCircleOutlined />
                  ) : (
                    <CheckCircleOutlined />
                  )}
                </span>
                <code className="tool-step-name">{step.name}</code>
                {step.args && Object.keys(step.args).length > 0 ? (
                  <span className="tool-step-args">{JSON.stringify(step.args)}</span>
                ) : null}
              </div>
              {step.preview ? <pre className="tool-step-preview">{step.preview}</pre> : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
});

function preprocessCitations(content: string, sources?: SourceReference[]): string {
  const byCiteId = new Map<number, SourceReference>();
  for (const s of sources || []) {
    if (typeof s.cite_id === 'number' && s.cite_id > 0) {
      byCiteId.set(s.cite_id, s);
    }
  }

  // First keep backward compatibility with legacy [source=... chunk=... score=...] markers.
  let output = content.replace(
    /\[source=([^\s\]]+)(?:\s+chunk=([^\s\]]+))?(?:\s+score=[^\s\]]+)?\]/g,
    (_full, source, chunkId) => `[${source}](#cite:${encodeURIComponent(chunkId || source)})`
  );

  // Convert adjacent numeric citations like [1][2] or [1, 2] into a single readable filename capsule.
  if (byCiteId.size > 0) {
    output = output.replace(
      /(?:\[(\d{1,3})\](?:\s*\[(\d{1,3})\])*|\[(\d{1,3}(?:\s*,\s*\d{1,3})+)\])/g,
      (full) => {
        const nums = [...full.matchAll(/\d{1,3}/g)].map((m) => Number(m[0]));
        const matched = nums.map((n) => byCiteId.get(n)).filter((s): s is SourceReference => Boolean(s));
        if (matched.length === 0) return full;
        const uniqueFiles = [...new Set(matched.map((s) => s.filename || s.doc_id || s.chunk_id))];
        const first = matched[0];
        const label =
          uniqueFiles.length > 1 ? `${uniqueFiles[0]} +${uniqueFiles.length - 1}` : uniqueFiles[0];
        return `[${label}](#cite:${encodeURIComponent(String(first.cite_id))})`;
      }
    );
  }

  return output;
}

const MarkdownContent = memo(function MarkdownContent({
  content,
  sources,
  onCiteClick,
}: {
  content: string;
  sources?: SourceReference[];
  onCiteClick?: (chunkId: string) => void;
}) {
  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre({ children }) {
            return <CodeBlock>{children}</CodeBlock>;
          },
          a({ href, children }) {
            if (href && href.startsWith('#cite:')) {
              const id = decodeURIComponent(href.slice('#cite:'.length));
              return (
                <button
                  type="button"
                  className="inline-cite-chip"
                  onClick={() => onCiteClick?.(id)}
                >
                  {children}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {preprocessCitations(content, sources)}
      </ReactMarkdown>
    </div>
  );
});

function CodeBlock({ children }: { children: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  const handleCopy = async () => {
    const text = preRef.current?.innerText || '';
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      antdMessage.error('Could not copy code');
    }
  };

  return (
    <div className="code-block-wrapper">
      <button type="button" className="code-copy-btn" onClick={handleCopy} aria-label="Copy code">
        {copied ? <CheckOutlined /> : <CopyOutlined />}
        <span>{copied ? 'Copied' : 'Copy'}</span>
      </button>
      <pre ref={preRef}>{children}</pre>
    </div>
  );
}

const MessageActions = memo(function MessageActions({
  message,
  isLast,
  sending,
  onFeedback,
  onRegenerate,
}: {
  message: ChatMessage;
  isLast: boolean;
  sending: boolean;
  onFeedback: (messageId: number, rating: 'like' | 'dislike') => void;
  onRegenerate: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const numericId = typeof message.id === 'number' ? message.id : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      antdMessage.error('Could not copy message');
    }
  };

  return (
    <div className="message-actions">
      <Tooltip title={copied ? 'Copied' : 'Copy'}>
        <button type="button" className="msg-action-btn" onClick={handleCopy} aria-label="Copy message">
          {copied ? <CheckOutlined /> : <CopyOutlined />}
        </button>
      </Tooltip>
      {numericId !== null ? (
        <>
          <Tooltip title="Helpful">
            <button
              type="button"
              className={`msg-action-btn ${message.feedback === 'like' ? 'msg-action-active' : ''}`}
              aria-label="Mark helpful"
              aria-pressed={message.feedback === 'like'}
              onClick={() => onFeedback(numericId, 'like')}
            >
              {message.feedback === 'like' ? <LikeFilled /> : <LikeOutlined />}
            </button>
          </Tooltip>
          <Tooltip title="Not helpful">
            <button
              type="button"
              className={`msg-action-btn ${message.feedback === 'dislike' ? 'msg-action-active-error' : ''}`}
              aria-label="Mark not helpful"
              aria-pressed={message.feedback === 'dislike'}
              onClick={() => onFeedback(numericId, 'dislike')}
            >
              {message.feedback === 'dislike' ? <DislikeFilled /> : <DislikeOutlined />}
            </button>
          </Tooltip>
        </>
      ) : null}
      {isLast && !sending ? (
        <Tooltip title="Regenerate response">
          <button
            type="button"
            className="msg-action-btn"
            aria-label="Regenerate response"
            onClick={onRegenerate}
          >
            <ReloadOutlined />
          </button>
        </Tooltip>
      ) : null}
      {message.durationMs || message.totalTokens ? (
        <span className="msg-meta-pill">
          {message.durationMs ? formatDuration(message.durationMs) : null}
          {message.durationMs && message.totalTokens ? ' · ' : null}
          {message.totalTokens ? `${message.totalTokens.toLocaleString()} tok` : null}
        </span>
      ) : null}
    </div>
  );
});

const MessageList = memo(function MessageList({
  messages,
  lastAssistantIdx,
  sending,
  bottomRef,
  onSelectPrompt,
  onFeedback,
  onRegenerate,
  onSelectSourceGroup,
  onOpenInlineCitation,
}: {
  messages: ChatMessage[];
  lastAssistantIdx: number;
  sending: boolean;
  bottomRef: React.RefObject<HTMLDivElement | null>;
  onSelectPrompt: (prompt: string) => void;
  onFeedback: (messageId: number, rating: 'like' | 'dislike') => void;
  onRegenerate: () => void;
  onSelectSourceGroup: (group: GroupedSource) => void;
  onOpenInlineCitation: (sources: SourceReference[] | undefined, chunkId: string) => void;
}) {
  return (
    <div className="chat-content-container">
      <div className="chat-main">
        <div className="chat-box">
          {messages.length === 0 ? (
            <div className="chat-greeting-input page-enter">
              <div className="greeting-badge">
                <BrandMark size={48} />
              </div>
              <h1>What can I help with?</h1>
              <p className="chat-greeting-subtitle">
                Ask questions across your documents, entities, and knowledge bases.
              </p>
              <div className="starter-prompts">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    className="starter-prompt-btn"
                    onClick={() => onSelectPrompt(item.prompt)}
                  >
                    <span className="starter-prompt-icon">{item.icon}</span>
                    <span>{item.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, idx) => (
              <div key={m.id} className={`message-box ${m.type}`}>
                {m.type === 'human' ? (
                  <p className="message-text">{m.content}</p>
                ) : (
                  <div className="assistant-row">
                    <div className="assistant-avatar" aria-hidden="true">
                      <BrandMark size={28} variant="subtle" />
                    </div>
                    <div className="assistant-message">
                      {m.steps && m.steps.length > 0 ? <ToolTracePanel steps={m.steps} /> : null}
                      {m.content ? (
                        <MarkdownContent
                          content={m.content}
                          sources={m.sources}
                          onCiteClick={(chunkId) => onOpenInlineCitation(m.sources, chunkId)}
                        />
                      ) : m.streaming ? (
                        <GeneratingStatus
                          label={m.runStatus === 'pending' ? 'Queued…' : 'Thinking…'}
                          startedAtMs={m.startedAtMs}
                        />
                      ) : (
                        <div className="assistant-status-note" role="status">
                          <span>
                            {m.errorText ||
                              'No answer was returned for this message. Click Retry to try again.'}
                          </span>
                          {idx === lastAssistantIdx && !sending ? (
                            <Button size="small" icon={<ReloadOutlined />} onClick={onRegenerate}>
                              Retry
                            </Button>
                          ) : null}
                        </div>
                      )}
                      {m.sources && m.sources.length > 0 ? (
                        <KnowledgeSourceSection
                          sources={m.sources}
                          onSelectGroup={onSelectSourceGroup}
                        />
                      ) : null}
                      {!m.streaming && m.content ? (
                        <MessageActions
                          message={m}
                          isLast={idx === lastAssistantIdx}
                          sending={sending}
                          onFeedback={onFeedback}
                          onRegenerate={onRegenerate}
                        />
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      </div>
    </div>
  );
});

function Composer({
  sending,
  knowledgeBases,
  selectedKbIds,
  onChangeKbIds,
  onSend,
  onStop,
}: {
  sending: boolean;
  knowledgeBases: Array<{ kb_id: string; name: string }>;
  selectedKbIds: string[];
  onChangeKbIds: (kbIds: string[]) => void;
  onSend: (content: string) => void;
  onStop: () => void;
}) {
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const handleSend = () => {
    if (!input.trim() || sending) return;
    const content = input.trim();
    setInput('');
    onSend(content);
  };

  return (
    <div className="bottom">
      <div className="message-input-wrapper">
        {knowledgeBases.length > 0 ? (
          <div className="composer-toolbar">
            <span className="composer-scope-label">
              <DatabaseOutlined />
              <span>Scope</span>
            </span>
            <Select
              mode="multiple"
              size="small"
              allowClear
              maxTagCount="responsive"
              className="kb-scope-select"
              placeholder="All knowledge bases"
              aria-label="Filter knowledge bases for this chat"
              value={selectedKbIds}
              onChange={(vals) => onChangeKbIds(vals)}
              options={knowledgeBases.map((kb) => ({ value: kb.kb_id, label: kb.name }))}
            />
          </div>
        ) : null}
        <form
          className="input-box"
          onSubmit={(e) => {
            e.preventDefault();
            handleSend();
          }}
        >
          <label htmlFor="chat-composer-input" className="visually-hidden">
            Message
          </label>
          <textarea
            id="chat-composer-input"
            ref={textareaRef}
            className="user-input"
            placeholder="Ask something..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (e.nativeEvent.isComposing || e.keyCode === 229) {
                  return;
                }
                handleSend();
              }
            }}
            rows={1}
          />
          <Tooltip title={sending ? 'Stop' : 'Send'}>
            <Button
              className="send-button"
              type="primary"
              htmlType={sending ? 'button' : 'submit'}
              shape="circle"
              aria-label={sending ? 'Stop generation' : 'Send message'}
              icon={sending ? <PauseOutlined /> : <ArrowUpOutlined />}
              onClick={sending ? onStop : undefined}
              disabled={!sending && !input.trim()}
            />
          </Tooltip>
        </form>
        <p className="note">Enter to send · Shift+Enter for new line · Vazhi can make mistakes.</p>
      </div>
    </div>
  );
}
