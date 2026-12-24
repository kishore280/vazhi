import { useMemo, useState } from 'react';
import { Modal, Tag, Button, message as antdMessage } from 'antd';
import { FileTextOutlined, CopyOutlined, ShareAltOutlined, SearchOutlined } from '@ant-design/icons';
import type { SourceReference } from '../lib/api';
import './SourceCitations.css';

export interface GroupedSource {
  key: string;
  kbId: string;
  docId: string | null;
  filename: string;
  chunks: SourceReference[];
  maxScore: number;
}

export function groupSourcesByFile(sources: SourceReference[]): GroupedSource[] {
  const map = new Map<string, GroupedSource>();
  for (const s of sources) {
    const filename = s.filename || s.doc_id || s.chunk_id;
    const key = `${s.kb_id}:${s.doc_id || filename}`;
    const existing = map.get(key);
    const score = typeof s.rerank_score === 'number' ? s.rerank_score : s.score;
    if (existing) {
      existing.chunks.push(s);
      existing.maxScore = Math.max(existing.maxScore, score);
    } else {
      map.set(key, {
        key,
        kbId: s.kb_id,
        docId: s.doc_id ?? null,
        filename,
        chunks: [s],
        maxScore: score,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.maxScore - a.maxScore);
}

/**
 * Grouped source chips below an assistant message.
 */
export function KnowledgeSourceSection({
  sources,
  onSelectGroup,
}: {
  sources: SourceReference[];
  onSelectGroup: (group: GroupedSource) => void;
}) {
  const groups = useMemo(() => groupSourcesByFile(sources), [sources]);
  if (groups.length === 0) return null;

  return (
    <div className="source-section">
      <div className="source-section-title">
        Sources ({sources.length} chunk{sources.length === 1 ? '' : 's'} · {groups.length} file
        {groups.length === 1 ? '' : 's'})
      </div>
      <div className="source-group-list">
        {groups.map((group) => (
          <button
            key={group.key}
            type="button"
            className="source-file-chip"
            onClick={() => onSelectGroup(group)}
            title={`Inspect ${group.chunks.length} retrieved chunk(s) from ${group.filename}`}
          >
            <FileTextOutlined className="source-file-icon" />
            <span className="source-file-name">{group.filename}</span>
            <span className="source-chunk-count">
              {group.chunks.length} chunk{group.chunks.length === 1 ? '' : 's'}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Modal inspecting all retrieved chunks from a cited file.
 */
export function SourceChunksModal({
  open,
  group,
  highlightChunkId,
  onClose,
}: {
  open: boolean;
  group: GroupedSource | null;
  highlightChunkId?: string | null;
  onClose: () => void;
}) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (chunkId: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(chunkId);
      window.setTimeout(() => setCopiedId((prev) => (prev === chunkId ? null : prev)), 1400);
      antdMessage.success('Chunk copied');
    } catch {
      antdMessage.error('Could not copy chunk');
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={720}
      title={
        group ? (
          <span className="source-modal-title">
            <FileTextOutlined style={{ color: 'var(--accent)' }} />
            <span>{group.filename}</span>
            <span className="source-modal-count">
              {group.chunks.length} chunk{group.chunks.length === 1 ? '' : 's'}
            </span>
          </span>
        ) : (
          'Source chunks'
        )
      }
      destroyOnClose
    >
      {group ? (
        <div className="source-chunks-list">
          {group.chunks.map((chunk, idx) => {
            const isHighlighted = highlightChunkId && chunk.chunk_id === highlightChunkId;
            const displayScore = typeof chunk.rerank_score === 'number' ? chunk.rerank_score : chunk.score;
            const isGraph = chunk.tool === 'query_graph';
            return (
              <div
                key={chunk.chunk_id}
                className={`source-chunk-card ${isHighlighted ? 'source-chunk-highlighted' : ''}`}
              >
                <div className="source-chunk-header">
                  <div className="source-chunk-meta">
                    <span className="source-chunk-rank">
                      {typeof chunk.cite_id === 'number' ? `[${chunk.cite_id}]` : `#${idx + 1}`}
                    </span>
                    <Tag
                      icon={isGraph ? <ShareAltOutlined /> : <SearchOutlined />}
                      color={isGraph ? 'cyan' : 'blue'}
                      bordered={false}
                      style={{ margin: 0 }}
                    >
                      {isGraph ? 'GraphRAG' : 'Hybrid RAG'}
                    </Tag>
                    {chunk.kb_name ? (
                      <span className="source-chunk-kb">{chunk.kb_name}</span>
                    ) : null}
                    <span className="source-chunk-score">
                      {typeof chunk.rerank_score === 'number' ? 'Rerank' : 'Score'}{' '}
                      {Number(displayScore || 0).toFixed(3)}
                    </span>
                    <code className="source-chunk-id" title={chunk.chunk_id}>
                      {chunk.chunk_id.length > 22 ? `…${chunk.chunk_id.slice(-18)}` : chunk.chunk_id}
                    </code>
                  </div>
                  <Button
                    size="small"
                    type="text"
                    icon={<CopyOutlined />}
                    onClick={() => handleCopy(chunk.chunk_id, chunk.content)}
                  >
                    {copiedId === chunk.chunk_id ? 'Copied' : 'Copy'}
                  </Button>
                </div>
                <div className="source-chunk-body">{chunk.content}</div>
              </div>
            );
          })}
        </div>
      ) : null}
    </Modal>
  );
}
