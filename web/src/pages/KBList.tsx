import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Modal, Input, Alert, Empty, Spin, Popconfirm, Tooltip, message as antdMessage } from 'antd';
import {
  PlusOutlined,
  DatabaseOutlined,
  SearchOutlined,
  RightOutlined,
  CalendarOutlined,
  EditOutlined,
  DeleteOutlined,
} from '@ant-design/icons';
import { useAppStore } from '../store/app';
import type { KB } from '../store/app';
import './KBList.css';

export default function KBList() {
  const navigate = useNavigate();
  const { kbs, kbsLoading, mutating, error, loadKBs, createKB, updateKB, deleteKB, clearError } = useAppStore();
  const [newKBName, setNewKBName] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<KB | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    loadKBs();
  }, []);

  const filteredKBs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return kbs;
    return kbs.filter((kb) => kb.name.toLowerCase().includes(q));
  }, [kbs, search]);

  const handleCreate = async () => {
    const name = newKBName.trim();
    if (!name) return;
    const created = await createKB(name);
    if (created) {
      setNewKBName('');
      setModalOpen(false);
      antdMessage.success(`Created "${name}"`);
    }
  };

  const openRename = (e: React.MouseEvent, kb: KB) => {
    e.stopPropagation();
    setRenameTarget(kb);
    setRenameValue(kb.name);
  };

  const handleRename = async () => {
    if (!renameTarget) return;
    const name = renameValue.trim();
    if (!name) return;
    const updated = await updateKB(renameTarget.kb_id, name);
    if (updated) {
      antdMessage.success(`Renamed to "${name}"`);
      setRenameTarget(null);
      setRenameValue('');
    }
  };

  const handleDelete = async (kb: KB) => {
    const ok = await deleteKB(kb.kb_id);
    if (ok) {
      antdMessage.success(`Deleted "${kb.name}"`);
    }
  };

  return (
    <div className="kb-list-page page-enter">
      <header className="kb-list-header">
        <div>
          <div className="kb-title-row">
            <h1>Knowledge Bases</h1>
            {kbs.length > 0 ? <span className="count-pill">{kbs.length}</span> : null}
          </div>
          <p className="kb-list-subtitle">
            Organize documents, tune hybrid retrieval + reranking, explore knowledge graphs, and evaluate answer quality.
          </p>
        </div>
        <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setModalOpen(true)}>
          New Knowledge Base
        </Button>
      </header>

      {kbs.length > 0 ? (
        <div className="kb-toolbar">
          <Input
            size="large"
            placeholder="Filter knowledge bases…"
            prefix={<SearchOutlined style={{ color: 'var(--text-muted)' }} />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            allowClear
            style={{ maxWidth: 360 }}
          />
        </div>
      ) : null}

      {error ? (
        <Alert
          message={error}
          type="error"
          closable
          onClose={clearError}
          action={
            <Button size="small" onClick={loadKBs}>
              Retry
            </Button>
          }
          style={{ marginBottom: 18 }}
        />
      ) : null}

      {kbsLoading && kbs.length === 0 ? (
        <div className="kb-list-loading">
          <Spin size="large" />
        </div>
      ) : kbs.length === 0 ? (
        error ? null : (
          <div className="kb-empty-card">
            <Empty description="No knowledge bases yet. Create one to upload PDFs, build a graph, and run evaluations.">
              <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setModalOpen(true)}>
                Create Knowledge Base
              </Button>
            </Empty>
          </div>
        )
      ) : filteredKBs.length === 0 ? (
        <Empty description={`No knowledge bases match "${search}".`} />
      ) : (
        <div className="kb-grid">
          {filteredKBs.map((kb) => (
            <div
              key={kb.kb_id}
              role="button"
              tabIndex={0}
              className="kb-card"
              onClick={() => navigate(`/kb/${kb.kb_id}`)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  navigate(`/kb/${kb.kb_id}`);
                }
              }}
            >
              <div className="kb-card-top">
                <div className="kb-card-icon-wrap">
                  <DatabaseOutlined className="kb-card-icon" />
                </div>
                <div className="kb-card-actions" onClick={(e) => e.stopPropagation()}>
                  <Tooltip title="Rename">
                    <button
                      type="button"
                      className="kb-card-action-btn"
                      aria-label={`Rename ${kb.name}`}
                      onClick={(e) => openRename(e, kb)}
                    >
                      <EditOutlined />
                    </button>
                  </Tooltip>
                  <Popconfirm
                    title={`Delete "${kb.name}"?`}
                    description="Removes all chunks from Milvus, graph nodes from Neo4j, and documents."
                    okText="Delete"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => handleDelete(kb)}
                  >
                    <Tooltip title="Delete">
                      <button
                        type="button"
                        className="kb-card-action-btn kb-card-action-danger"
                        aria-label={`Delete ${kb.name}`}
                      >
                        <DeleteOutlined />
                      </button>
                    </Tooltip>
                  </Popconfirm>
                  <RightOutlined className="kb-card-arrow" />
                </div>
              </div>
              <div className="kb-card-body">
                <h3>{kb.name}</h3>
                <div className="kb-card-meta">
                  <CalendarOutlined />
                  <span>
                    Created{' '}
                    {new Date(kb.created_at).toLocaleDateString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        title="New Knowledge Base"
        open={modalOpen}
        onOk={handleCreate}
        onCancel={() => setModalOpen(false)}
        okText="Create"
        okButtonProps={{ disabled: !newKBName.trim() }}
        confirmLoading={mutating}
      >
        <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
          Give this knowledge base a clear name. You can upload PDFs, Markdown, or paste text next.
        </p>
        <Input
          size="large"
          placeholder="e.g. Engineering Docs"
          value={newKBName}
          onChange={(e) => setNewKBName(e.target.value)}
          onPressEnter={handleCreate}
          autoFocus
        />
      </Modal>

      <Modal
        title="Rename Knowledge Base"
        open={Boolean(renameTarget)}
        onOk={handleRename}
        onCancel={() => setRenameTarget(null)}
        okText="Save"
        okButtonProps={{ disabled: !renameValue.trim() }}
        confirmLoading={mutating}
      >
        <Input
          size="large"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onPressEnter={handleRename}
          autoFocus
        />
      </Modal>
    </div>
  );
}
