import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Tabs,
  Table,
  Input,
  Button,
  Alert,
  Empty,
  Upload,
  Tag,
  Select,
  Switch,
  Progress,
  Modal,
  Popconfirm,
  Tooltip,
  Spin,
  message as antdMessage,
} from 'antd';
import type { TabsProps, UploadProps } from 'antd';
import {
  FileTextOutlined,
  SearchOutlined,
  LeftOutlined,
  ShareAltOutlined,
  BarChartOutlined,
  InboxOutlined,
  CopyOutlined,
  MessageOutlined,
  CloudUploadOutlined,
  CheckCircleFilled,
  EditOutlined,
  DeleteOutlined,
  EyeOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { apiClient } from '../lib/api';
import { useAppStore } from '../store/app';
import type { Document as KBDoc, QueryResult } from '../store/app';
import GraphPanel from './GraphPanel';
import EvalPanel from './EvalPanel';
import './KBDetail.css';

const { TextArea } = Input;

const CHUNK_PRESETS = [
  {
    id: 'general',
    label: 'General',
    description: 'Splits by delimiter and length. Good default for most plain documents.',
  },
  {
    id: 'qa',
    label: 'QA',
    description: 'Extracts question-answer pairs. Good for FAQs and Q&A documents.',
  },
  {
    id: 'book',
    label: 'Book',
    description: 'Detects chapter/heading structure and merges along it. Good for manuals and long structured documents.',
  },
  {
    id: 'semantic',
    label: 'Semantic',
    description: 'Structural Markdown-aware splitting with an embedding-cluster fallback for oversized paragraphs.',
  },
  {
    id: 'separator',
    label: 'Separator',
    description: 'Strict delimiter splitting. Only splits further inside oversized sections.',
  },
] as const;

function getFileExtension(filename: string): string {
  const parts = filename.split('.');
  return parts.length > 1 ? parts[parts.length - 1].toUpperCase() : 'TEXT';
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'has', 'have',
  'does', 'did', 'what', 'where', 'when', 'who', 'why', 'how', 'use', 'used', 'using', 'into',
]);

function renderHighlighted(text: string, query: string): React.ReactNode {
  const terms = [
    ...new Set(
      query
        .trim()
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3 && !STOP_WORDS.has(t))
    ),
  ];
  if (terms.length === 0) return text;
  const regex = new RegExp(`\\b(${terms.map(escapeRegExp).join('|')})\\b`, 'gi');
  const termSet = new Set(terms);
  const parts = text.split(regex);
  return parts.map((part, i) =>
    termSet.has(part.toLowerCase()) ? (
      <mark key={i} className="query-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

export default function KBDetail() {
  const { kbId } = useParams<{ kbId: string }>();
  const navigate = useNavigate();
  const {
    kbs,
    documents,
    docsLoading,
    uploading,
    querying,
    mutating,
    error,
    loadKBs,
    updateKB,
    deleteKB,
    loadDocuments,
    ingestDocument,
    updateDocument,
    deleteDocument,
    uploadDocument,
    queryKB,
    clearError,
  } = useAppStore();
  const currentKB = kbs.find((kb) => kb.kb_id === kbId);

  const [activeTab, setActiveTab] = useState('query');
  const activeTabRef = useRef('query');
  const switchTab = (key: string) => {
    activeTabRef.current = key;
    setActiveTab(key);
  };
  const [queryText, setQueryText] = useState('');
  const [lastQuery, setLastQuery] = useState('');
  const [topK, setTopK] = useState(5);
  const [searchMode, setSearchMode] = useState<'hybrid' | 'vector'>('hybrid');
  const [useRerank, setUseRerank] = useState(true);
  const [queryResults, setQueryResults] = useState<QueryResult[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [docSearch, setDocSearch] = useState('');
  const [ingestContent, setIngestContent] = useState('');
  const [ingestFilename, setIngestFilename] = useState('document.md');
  const [presetId, setPresetId] = useState<string>('general');

  // KB rename modal
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState('');

  // Document chunks viewer modal
  const [chunksModalDoc, setChunksModalDoc] = useState<KBDoc | null>(null);
  const [chunksLoading, setChunksLoading] = useState(false);
  const [docChunks, setDocChunks] = useState<Array<{ chunk_id: string; content: string }>>([]);

  // Document edit / re-index modal
  const [editDoc, setEditDoc] = useState<KBDoc | null>(null);
  const [editLoading, setEditLoading] = useState(false);
  const [editFilename, setEditFilename] = useState('');
  const [editContent, setEditContent] = useState('');
  const [editPresetId, setEditPresetId] = useState<string>('general');
  const [editReindex, setEditReindex] = useState(true);

  useEffect(() => {
    setQueryText('');
    setLastQuery('');
    setQueryResults([]);
    setHasSearched(false);
    setDocSearch('');
    setChunksModalDoc(null);
    setDocChunks([]);
    setEditDoc(null);
    if (kbs.length === 0) {
      loadKBs();
    }
    if (kbId) loadDocuments(kbId);
  }, [kbId]);

  const filteredDocs = useMemo(() => {
    const q = docSearch.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter((d) => d.filename.toLowerCase().includes(q));
  }, [documents, docSearch]);

  const handleQuery = async () => {
    if (!kbId || !queryText.trim()) return;
    const trimmed = queryText.trim();
    setHasSearched(true);
    setLastQuery(trimmed);
    const results = await queryKB(kbId, trimmed, topK, searchMode, useRerank);
    setQueryResults(results);
  };

  const handleIngest = async () => {
    if (!kbId || !ingestContent.trim()) return;
    const name = ingestFilename.trim() || 'document.md';
    const ok = await ingestDocument(kbId, ingestContent, name, presetId);
    if (ok) {
      setIngestContent('');
      if (activeTabRef.current === 'ingest') {
        switchTab('documents');
      }
      antdMessage.success(`Ingested "${name}" using ${presetId} preset`);
    }
  };

  const handleRenameKB = async () => {
    if (!kbId || !renameValue.trim()) return;
    const updated = await updateKB(kbId, renameValue.trim());
    if (updated) {
      setRenameOpen(false);
      antdMessage.success(`Renamed to "${updated.name}"`);
    }
  };

  const handleDeleteKB = async () => {
    if (!kbId) return;
    const ok = await deleteKB(kbId);
    if (ok) {
      antdMessage.success('Knowledge base deleted');
      navigate('/');
    }
  };

  const handleOpenChunks = async (doc: KBDoc) => {
    if (!kbId) return;
    setChunksModalDoc(doc);
    setChunksLoading(true);
    try {
      const res = await apiClient.listDocumentChunks(kbId, doc.doc_id);
      setDocChunks(res.chunks);
    } catch (err) {
      antdMessage.error((err as Error).message || 'Failed to load chunks');
      setDocChunks([]);
    } finally {
      setChunksLoading(false);
    }
  };

  const handleOpenEdit = async (doc: KBDoc) => {
    if (!kbId) return;
    setEditDoc(doc);
    setEditFilename(doc.filename);
    setEditPresetId('general');
    setEditReindex(true);
    setEditLoading(true);
    try {
      const res = await apiClient.listDocumentChunks(kbId, doc.doc_id);
      setEditContent(res.chunks.map((c) => c.content).join('\n\n'));
    } catch (err) {
      antdMessage.error((err as Error).message || 'Failed to load document text');
      setEditContent('');
    } finally {
      setEditLoading(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!kbId || !editDoc || !editFilename.trim()) return;
    const ok = await updateDocument(kbId, editDoc.doc_id, {
      filename: editFilename.trim(),
      content: editReindex ? editContent : undefined,
      preset_id: editReindex ? editPresetId : undefined,
      reindex: editReindex,
    });
    if (ok) {
      antdMessage.success(
        editReindex
          ? `Updated and re-indexed "${editFilename.trim()}" (${editPresetId})`
          : `Renamed to "${editFilename.trim()}"`
      );
      setEditDoc(null);
    }
  };

  const handleDeleteDoc = async (doc: KBDoc) => {
    if (!kbId) return;
    const ok = await deleteDocument(kbId, doc.doc_id);
    if (ok) {
      antdMessage.success(`Deleted "${doc.filename}"`);
    }
  };

  const handleCopyChunk = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      antdMessage.success('Chunk copied');
    } catch {
      antdMessage.error('Could not copy chunk');
    }
  };

  const uploadProps: UploadProps = {
    accept: '.pdf,.txt,.md',
    showUploadList: false,
    beforeUpload: async (file) => {
      if (kbId) {
        const ok = await uploadDocument(kbId, file);
        if (ok) {
          if (activeTabRef.current === 'ingest') {
            switchTab('documents');
          }
          antdMessage.success(`Uploaded "${file.name}"`);
        }
      }
      return false;
    },
  };

  const documentColumns = [
    {
      title: 'Filename',
      dataIndex: 'filename',
      key: 'filename',
      render: (name: string) => (
        <span className="doc-name-cell">
          <span className="doc-icon-wrap">
            <FileTextOutlined />
          </span>
          <span>{name}</span>
        </span>
      ),
    },
    {
      title: 'Type',
      key: 'ext',
      width: 100,
      render: (_: unknown, row: KBDoc) => (
        <span className="doc-ext-pill">{getFileExtension(row.filename)}</span>
      ),
    },
    {
      title: 'Created',
      dataIndex: 'created_at',
      key: 'created_at',
      width: 210,
      render: (v: string) => <span className="doc-date-cell">{new Date(v).toLocaleString()}</span>,
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 168,
      render: (_: unknown, row: KBDoc) => (
        <div className="doc-row-actions">
          <Tooltip title="View chunks">
            <Button
              size="small"
              type="text"
              icon={<EyeOutlined />}
              aria-label={`View chunks for ${row.filename}`}
              onClick={() => handleOpenChunks(row)}
            />
          </Tooltip>
          <Tooltip title="Edit / Re-index">
            <Button
              size="small"
              type="text"
              icon={<EditOutlined />}
              aria-label={`Edit ${row.filename}`}
              onClick={() => handleOpenEdit(row)}
            />
          </Tooltip>
          <Popconfirm
            title={`Delete "${row.filename}"?`}
            description="Clears its chunks from Milvus and graph nodes from Neo4j."
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={() => handleDeleteDoc(row)}
          >
            <Tooltip title="Delete">
              <Button
                size="small"
                type="text"
                danger
                icon={<DeleteOutlined />}
                aria-label={`Delete ${row.filename}`}
              />
            </Tooltip>
          </Popconfirm>
        </div>
      ),
    },
  ];

  const charCount = ingestContent.length;
  const wordCount = ingestContent.trim() ? ingestContent.trim().split(/\s+/).length : 0;

  const items: TabsProps['items'] = [
    {
      key: 'query',
      label: (
        <span className="tab-label">
          <SearchOutlined /> Retrieval Testing
        </span>
      ),
      children: (
        <div className="tab-panel">
          <div className="query-card">
            <div className="query-box">
              <Input
                placeholder="Ask a question to inspect retrieved chunks and relevance scores…"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                onPressEnter={handleQuery}
                prefix={<SearchOutlined style={{ color: 'var(--text-muted)' }} />}
                size="large"
              />
              <Select
                size="large"
                value={searchMode}
                onChange={setSearchMode}
                style={{ width: 118 }}
                options={[
                  { label: 'Hybrid', value: 'hybrid' },
                  { label: 'Vector', value: 'vector' },
                ]}
              />
              <Select
                size="large"
                value={topK}
                onChange={setTopK}
                style={{ width: 108 }}
                options={[
                  { label: 'Top 3', value: 3 },
                  { label: 'Top 5', value: 5 },
                  { label: 'Top 10', value: 10 },
                ]}
              />
              <Button type="primary" size="large" onClick={handleQuery} loading={querying} disabled={!queryText.trim()}>
                Search
              </Button>
            </div>
            <div className="query-options-row">
              <div className="query-toggle">
                <Switch size="small" checked={useRerank} onChange={setUseRerank} id="rerank-switch" />
                <label htmlFor="rerank-switch" className="query-options-label">
                  Rerank with <code>BAAI/bge-reranker-base</code>
                </label>
              </div>
              {hasSearched && !querying ? (
                <span className="query-meta-summary">
                  {queryResults.length} chunk{queryResults.length === 1 ? '' : 's'} · {searchMode === 'hybrid' ? 'BM25 + Dense' : 'Dense'}
                  {useRerank ? ' · Reranked' : ''}
                </span>
              ) : null}
            </div>
          </div>

          <div className="results">
            {queryResults.map((r, idx) => {
              const displayScore = typeof r.rerank_score === 'number' ? r.rerank_score : r.score;
              const scorePct = Math.max(0, Math.min(100, Math.round(displayScore * 100)));
              return (
                <div key={r.chunk_id} className="result-card">
                  <div className="result-card-top">
                    <div className="result-meta">
                      <span className="result-rank">#{idx + 1}</span>
                      {r.filename ? (
                        <Tag icon={<FileTextOutlined />} className="result-source-tag">
                          {r.filename}
                        </Tag>
                      ) : null}
                      {typeof r.rerank_score === 'number' ? (
                        <>
                          <span className="result-score">Rerank {r.rerank_score.toFixed(3)}</span>
                          {typeof r.vector_score === 'number' ? (
                            <span className="result-score result-score-muted">
                              {searchMode} {r.vector_score.toFixed(3)}
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <span className="result-score">Score {r.score.toFixed(3)}</span>
                      )}
                      <div className="result-progress">
                        <Progress
                          percent={scorePct}
                          showInfo={false}
                          size="small"
                          strokeColor={scorePct >= 60 ? 'var(--accent)' : 'var(--text-muted)'}
                          trailColor="var(--bg-surface-muted)"
                        />
                      </div>
                    </div>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      onClick={() => handleCopyChunk(r.content)}
                    >
                      Copy
                    </Button>
                  </div>
                  <div className="result-content">{renderHighlighted(r.content, lastQuery)}</div>
                </div>
              );
            })}
            {queryResults.length === 0 && !querying ? (
              <div className="results-empty">
                <Empty
                  description={
                    hasSearched
                      ? 'No matching chunks found. Try a broader query or ingest more documents.'
                      : 'Run a query above to test hybrid retrieval and BGE reranking.'
                  }
                />
              </div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      key: 'documents',
      label: (
        <span className="tab-label">
          <FileTextOutlined /> File Management
          {documents.length > 0 ? <span className="tab-count">{documents.length}</span> : null}
        </span>
      ),
      children: (
        <div className="tab-panel">
          {documents.length > 0 ? (
            <div className="docs-toolbar">
              <Input
                placeholder="Filter documents…"
                prefix={<SearchOutlined style={{ color: 'var(--text-muted)' }} />}
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                allowClear
                style={{ maxWidth: 320 }}
              />
              <Button icon={<CloudUploadOutlined />} onClick={() => switchTab('ingest')}>
                Add Document
              </Button>
            </div>
          ) : null}
          <div className="kb-table-card">
            <Table
              columns={documentColumns}
              dataSource={filteredDocs}
              rowKey="doc_id"
              loading={docsLoading}
              pagination={false}
              locale={{
                emptyText: (
                  <Empty description={docSearch ? `No documents match "${docSearch}".` : 'No documents ingested yet.'}>
                    {!docSearch ? (
                      <Button type="primary" onClick={() => switchTab('ingest')}>
                        Ingest First Document
                      </Button>
                    ) : null}
                  </Empty>
                ),
              }}
            />
          </div>
        </div>
      ),
    },
    {
      key: 'ingest',
      label: (
        <span className="tab-label">
          <CloudUploadOutlined /> Ingest
        </span>
      ),
      children: (
        <div className="tab-panel ingest-panel">
          <Upload.Dragger {...uploadProps} className="ingest-dragger">
            <p className="ant-upload-drag-icon">
              <InboxOutlined />
            </p>
            <p className="ant-upload-text">Click or drag a file to upload</p>
            <p className="ant-upload-hint">
              Supports <code>.pdf</code>, <code>.txt</code>, and <code>.md</code> — automatically chunked, embedded, and graph-indexed.
            </p>
          </Upload.Dragger>

          <div className="ingest-divider">
            <span>or paste text directly</span>
          </div>

          <div className="ingest-form-card">
            <div className="ingest-field">
              <label className="ingest-label" htmlFor="ingest-filename">Filename</label>
              <Input
                id="ingest-filename"
                placeholder="e.g. architecture_notes.md"
                value={ingestFilename}
                onChange={(e) => setIngestFilename(e.target.value)}
              />
            </div>

            <div className="ingest-field">
              <div className="ingest-label-row">
                <span className="ingest-label">Chunking Strategy</span>
                <span className="ingest-label-hint">Sent directly to backend parser</span>
              </div>
              <div className="preset-grid" role="radiogroup" aria-label="Chunking strategy">
                {CHUNK_PRESETS.map((preset) => {
                  const active = presetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`preset-card ${active ? 'preset-card-active' : ''}`}
                      onClick={() => setPresetId(preset.id)}
                    >
                      <div className="preset-card-top">
                        <span className="preset-name">{preset.label}</span>
                        {active ? <CheckCircleFilled className="preset-check" /> : null}
                      </div>
                      <span className="preset-desc">{preset.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="ingest-field">
              <label className="ingest-label" htmlFor="ingest-content">Document Content</label>
              <TextArea
                id="ingest-content"
                placeholder="Paste markdown, notes, or FAQ content…"
                value={ingestContent}
                onChange={(e) => setIngestContent(e.target.value)}
                rows={10}
              />
            </div>

            <div className="ingest-footer">
              <span className="ingest-counts">
                {wordCount.toLocaleString()} words · {charCount.toLocaleString()} chars · preset <code>{presetId}</code>
              </span>
              <Button
                type="primary"
                onClick={handleIngest}
                loading={uploading}
                disabled={!ingestContent.trim()}
              >
                Ingest Document
              </Button>
            </div>
          </div>
        </div>
      ),
    },
    {
      key: 'graph',
      label: (
        <span className="tab-label">
          <ShareAltOutlined /> Knowledge Graph
        </span>
      ),
      children: kbId ? <GraphPanel kbId={kbId} /> : null,
    },
    {
      key: 'evaluation',
      label: (
        <span className="tab-label">
          <BarChartOutlined /> Evaluation
        </span>
      ),
      children: kbId ? <div className="eval-tab-wrap"><EvalPanel kbId={kbId} /></div> : null,
    },
  ];

  return (
    <div className="kb-detail page-enter">
      <div className="kb-detail-header">
        <div className="kb-detail-header-left">
          <button className="back-btn" onClick={() => navigate('/')}>
            <LeftOutlined /> Knowledge Bases
          </button>
          <div className="kb-detail-title-row">
            <h1>{currentKB?.name || 'Knowledge Base'}</h1>
            {documents.length > 0 ? (
              <span className="kb-detail-badge">
                {documents.length} doc{documents.length === 1 ? '' : 's'}
              </span>
            ) : null}
          </div>
        </div>
        <div className="kb-detail-header-actions">
          <Tooltip title="Rename knowledge base">
            <Button
              icon={<EditOutlined />}
              onClick={() => {
                setRenameValue(currentKB?.name || '');
                setRenameOpen(true);
              }}
            >
              Rename
            </Button>
          </Tooltip>
          <Popconfirm
            title={`Delete "${currentKB?.name || 'this knowledge base'}"?`}
            description="Removes all Milvus chunks, Neo4j graph nodes, eval runs, and documents."
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={handleDeleteKB}
          >
            <Button danger icon={<DeleteOutlined />}>
              Delete
            </Button>
          </Popconfirm>
          <Button type="primary" icon={<MessageOutlined />} onClick={() => navigate('/chat')}>
            Ask in Agent
          </Button>
        </div>
      </div>

      {error ? (
        <Alert
          message={error}
          type="error"
          closable
          onClose={clearError}
          style={{ margin: '0 var(--page-padding) 16px' }}
        />
      ) : null}

      <Tabs
        className="pill-tabs"
        items={items}
        activeKey={activeTab}
        onChange={switchTab}
        tabBarStyle={{ padding: '0 var(--page-padding)' }}
      />

      <Modal
        title="Rename Knowledge Base"
        open={renameOpen}
        onOk={handleRenameKB}
        onCancel={() => setRenameOpen(false)}
        okText="Save"
        okButtonProps={{ disabled: !renameValue.trim() }}
        confirmLoading={mutating}
      >
        <Input
          size="large"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onPressEnter={handleRenameKB}
          autoFocus
        />
      </Modal>

      <Modal
        open={Boolean(chunksModalDoc)}
        onCancel={() => setChunksModalDoc(null)}
        footer={null}
        width={740}
        title={
          chunksModalDoc ? (
            <span className="chunks-modal-title">
              <FileTextOutlined style={{ color: 'var(--accent)' }} />
              <span>{chunksModalDoc.filename}</span>
              <span className="kb-detail-badge">
                {docChunks.length} chunk{docChunks.length === 1 ? '' : 's'}
              </span>
            </span>
          ) : (
            'Chunks'
          )
        }
        destroyOnClose
      >
        {chunksLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '40px 0' }}>
            <Spin />
          </div>
        ) : docChunks.length === 0 ? (
          <Empty description="No chunks found in Milvus for this document." />
        ) : (
          <div className="doc-chunks-list">
            {docChunks.map((chunk, idx) => (
              <div key={chunk.chunk_id} className="doc-chunk-item">
                <div className="doc-chunk-item-top">
                  <div className="doc-chunk-item-meta">
                    <span className="result-rank">#{idx + 1}</span>
                    <code className="doc-chunk-id">{chunk.chunk_id}</code>
                  </div>
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    onClick={() => handleCopyChunk(chunk.content)}
                  >
                    Copy
                  </Button>
                </div>
                <div className="doc-chunk-content">{chunk.content}</div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(editDoc)}
        onCancel={() => setEditDoc(null)}
        onOk={handleSaveEdit}
        okText={editReindex ? 'Save & Re-index' : 'Save Name'}
        okButtonProps={{
          disabled: !editFilename.trim() || (editReindex && !editContent.trim()) || editLoading,
          icon: editReindex ? <ReloadOutlined /> : undefined,
        }}
        confirmLoading={mutating}
        width={760}
        title={editDoc ? `Edit & Re-index — ${editDoc.filename}` : 'Edit document'}
        destroyOnClose
      >
        {editLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '40px 0' }}>
            <Spin />
          </div>
        ) : (
          <div className="edit-doc-form">
            <div className="ingest-field">
              <label className="ingest-label" htmlFor="edit-doc-filename">Filename</label>
              <Input
                id="edit-doc-filename"
                value={editFilename}
                onChange={(e) => setEditFilename(e.target.value)}
              />
            </div>

            <div className="edit-reindex-toggle">
              <Switch size="small" checked={editReindex} onChange={setEditReindex} id="edit-reindex-switch" />
              <label htmlFor="edit-reindex-switch" className="query-options-label">
                Re-index chunks & rebuild Neo4j graph (clears old Milvus & graph records first)
              </label>
            </div>

            {editReindex ? (
              <>
                <div className="ingest-field">
                  <label className="ingest-label" htmlFor="edit-doc-preset">Chunking Preset</label>
                  <Select
                    id="edit-doc-preset"
                    value={editPresetId}
                    onChange={setEditPresetId}
                    options={CHUNK_PRESETS.map((p) => ({
                      value: p.id,
                      label: `${p.label} — ${p.description}`,
                    }))}
                  />
                </div>
                <div className="ingest-field">
                  <label className="ingest-label" htmlFor="edit-doc-content">Content</label>
                  <TextArea
                    id="edit-doc-content"
                    rows={10}
                    value={editContent}
                    onChange={(e) => setEditContent(e.target.value)}
                  />
                </div>
              </>
            ) : null}
          </div>
        )}
      </Modal>
    </div>
  );
}
