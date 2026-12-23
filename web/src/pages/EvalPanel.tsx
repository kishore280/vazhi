import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, InputNumber, Table, Tag, Empty, Spin, Tooltip } from 'antd';
import { PlayCircleOutlined } from '@ant-design/icons';
import { apiClient } from '../lib/api';
import type { EvalRunItem } from '../lib/api';
import './EvalPanel.css';

interface EvalRun {
  run_id: string;
  status: string;
  overall_score: number | null;
  metrics: Record<string, number>;
  total_items: number;
  completed_items: number;
  started_at: string;
  completed_at: string | null;
}

const STATUS_COLOR: Record<string, string> = {
  running: 'processing',
  completed: 'success',
  failed: 'error',
  pending: 'warning',
};

export default function EvalPanel({ kbId }: { kbId: string }) {
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [numQuestions, setNumQuestions] = useState(5);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<{ items: EvalRunItem[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadRuns = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await apiClient.listEvals(kbId);
      setRuns(data);
      setError(null);
      if (!silent && !selectedRunId) {
        const firstCompleted = data.find((r: EvalRun) => r.status === 'completed');
        if (firstCompleted) {
          void handleSelectRun(firstCompleted.run_id);
        }
      }
    } catch (err) {
      setError((err as Error).message || 'Failed to load evaluation runs.');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const handleCreateRun = async () => {
    setCreating(true);
    setError(null);
    try {
      await apiClient.runEval(kbId, { num_questions: numQuestions });
      await loadRuns();
    } catch (err) {
      setError((err as Error).message || 'Failed to start evaluation.');
    } finally {
      setCreating(false);
    }
  };

  const handleSelectRun = async (runId: string) => {
    setSelectedRunId(runId);
    setDetailLoading(true);
    try {
      const detail = await apiClient.getEvalRun(kbId, runId);
      setRunDetail(detail);
      setError(null);
    } catch (err) {
      setError((err as Error).message || 'Failed to load evaluation details.');
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    loadRuns();
  }, [kbId]);

  const hasActiveRun = runs.some((r) => r.status === 'pending' || r.status === 'running');
  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      loadRuns(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, kbId]);

  const latestCompleted = runs.find((r) => r.status === 'completed' && r.overall_score != null);
  const totalQuestions = runs.reduce((sum, r) => sum + (r.total_items || 0), 0);

  const completedRunsAsc = useMemo(
    () =>
      [...runs]
        .filter((r) => r.status === 'completed' && r.overall_score != null)
        .reverse(),
    [runs]
  );

  const runColumns = [
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      width: 118,
      render: (status: string) => <Tag color={STATUS_COLOR[status] || 'default'}>{status}</Tag>,
    },
    {
      title: 'Overall score',
      dataIndex: 'overall_score',
      key: 'overall_score',
      width: 136,
      render: (v: number | null) => (
        <span className={`eval-num eval-score-text ${v != null && v >= 0.8 ? 'eval-score-good' : ''}`}>
          {v == null ? '—' : `${(v * 100).toFixed(1)}%`}
        </span>
      ),
    },
    {
      title: 'Completed',
      key: 'progress',
      width: 115,
      render: (_: unknown, r: EvalRun) => (
        <span className="eval-num eval-muted">{`${r.completed_items} / ${r.total_items}`}</span>
      ),
    },
    {
      title: 'Started',
      dataIndex: 'started_at',
      key: 'started_at',
      render: (v: string) => <span className="eval-date">{new Date(v).toLocaleString()}</span>,
    },
  ];

  const itemColumns = [
    {
      title: 'Question',
      dataIndex: 'query_text',
      key: 'query_text',
      width: 260,
      render: (v: string) => <span className="eval-question">{v}</span>,
    },
    {
      title: 'Generated answer',
      dataIndex: 'generated_answer',
      key: 'generated_answer',
      width: 310,
      render: (v: string | null) => <span className="eval-answer">{v || '—'}</span>,
    },
    {
      title: 'Retrieval',
      key: 'retrieval',
      width: 190,
      render: (_: unknown, item: EvalRunItem) => (
        <div className="metric-chips">
          {Object.entries(item.metrics)
            .filter(([k]) => k.startsWith('recall') || k.startsWith('f1'))
            .map(([k, v]) => (
              <span key={k} className="metric-chip">
                <small>{k}</small>
                <strong className="eval-num">{Number(v).toFixed(2)}</strong>
              </span>
            ))}
        </div>
      ),
    },
    {
      title: 'Judge',
      key: 'judge',
      width: 290,
      render: (_: unknown, item: EvalRunItem) => {
        const score = item.metrics.judge_score;
        if (score === undefined) return '—';
        const pass = Number(score) > 0.5;
        return (
          <div>
            <Tag color={pass ? 'success' : 'error'}>{pass ? 'correct' : 'incorrect'}</Tag>
            <div className="judge-reasoning">{String(item.metrics.judge_reasoning || '')}</div>
          </div>
        );
      },
    },
  ];

  return (
    <div className="eval-panel">
      {error ? (
        <Alert
          message={error}
          type="error"
          closable
          onClose={() => setError(null)}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      {runs.length > 0 ? (
        <div className="eval-summary-grid">
          <div className="eval-stat-card eval-stat-accent">
            <span className="eval-stat-label">Latest score</span>
            <strong className="eval-stat-value eval-num">
              {latestCompleted?.overall_score != null
                ? `${(latestCompleted.overall_score * 100).toFixed(1)}%`
                : '—'}
            </strong>
          </div>
          <div className="eval-stat-card">
            <span className="eval-stat-label">Recall@1</span>
            <strong className="eval-stat-value eval-num">
              {latestCompleted?.metrics?.['recall@1'] != null
                ? `${(latestCompleted.metrics['recall@1'] * 100).toFixed(0)}%`
                : '—'}
            </strong>
          </div>
          <div className="eval-stat-card">
            <span className="eval-stat-label">Judge pass rate</span>
            <strong className="eval-stat-value eval-num">
              {latestCompleted?.metrics?.judge_score != null
                ? `${(latestCompleted.metrics.judge_score * 100).toFixed(0)}%`
                : '—'}
            </strong>
          </div>
          <div className="eval-stat-card">
            <span className="eval-stat-label">Questions evaluated</span>
            <strong className="eval-stat-value eval-num">{totalQuestions}</strong>
          </div>
        </div>
      ) : null}

      {completedRunsAsc.length > 0 ? (
        <div className="eval-trend-card">
          <div className="eval-trend-header">
            <span className="eval-trend-title">Completed run scores</span>
            <span className="eval-trend-meta">
              {completedRunsAsc.length} run{completedRunsAsc.length === 1 ? '' : 's'}
            </span>
          </div>
          <div className="eval-trend-bars">
            {completedRunsAsc.map((run) => {
              const pct = Math.max(8, Math.round((run.overall_score ?? 0) * 100));
              const active = run.run_id === selectedRunId;
              return (
                <Tooltip
                  key={run.run_id}
                  title={`${((run.overall_score ?? 0) * 100).toFixed(1)}% · ${run.completed_items}/${run.total_items} items · ${new Date(run.started_at).toLocaleString()}`}
                >
                  <button
                    type="button"
                    className={`eval-trend-item ${active ? 'eval-trend-item-active' : ''}`}
                    onClick={() => handleSelectRun(run.run_id)}
                  >
                    <div className="eval-trend-track">
                      <div className="eval-trend-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="eval-trend-score eval-num">{pct}%</span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="eval-toolbar">
        <span className="eval-toolbar-label">Questions</span>
        <InputNumber min={1} max={50} value={numQuestions} onChange={(v) => setNumQuestions(v || 5)} />
        <Button type="primary" icon={<PlayCircleOutlined />} onClick={handleCreateRun} loading={creating}>
          Run Evaluation
        </Button>
      </div>

      <div className="eval-table-card" style={{ marginBottom: 24 }}>
        <Table
          rowKey="run_id"
          columns={runColumns}
          dataSource={runs}
          loading={loading}
          pagination={false}
          onRow={(r) => ({ onClick: () => handleSelectRun(r.run_id), style: { cursor: 'pointer' } })}
          rowClassName={(r) => (r.run_id === selectedRunId ? 'eval-row-selected' : '')}
          locale={{
            emptyText: (
              <Empty description="No evaluation runs yet. Start one above to measure retrieval and answer quality." />
            ),
          }}
        />
      </div>

      {selectedRunId ? (
        <div className="eval-results">
          <div className="eval-results-header">
            <h3>Item-level results</h3>
            <span className="eval-results-id">{selectedRunId.slice(0, 8)}</span>
          </div>
          {detailLoading ? (
            <div className="eval-results-loading">
              <Spin />
            </div>
          ) : (
            <div className="eval-table-card">
              <Table
                rowKey="item_index"
                columns={itemColumns}
                dataSource={runDetail?.items || []}
                pagination={false}
                scroll={{ x: 1050 }}
              />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
