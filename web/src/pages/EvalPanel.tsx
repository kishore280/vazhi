import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, InputNumber, Switch, Table, Tag, Empty, Spin, Tooltip } from 'antd';
import { PlayCircleOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { apiClient } from '../lib/api';
import type { EvalRunItem } from '../lib/api';
import './EvalPanel.css';

interface EvalRun {
  run_id: string;
  status: string;
  overall_score: number | null;
  metrics: Record<string, number | null | undefined>;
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

const RAGAS_META: Array<{
  key: string;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    key: 'ragas_faithfulness',
    label: 'Faithfulness',
    shortLabel: 'faith',
    description: 'Share of claims in the generated answer supported by the retrieved context.',
  },
  {
    key: 'ragas_answer_relevancy',
    label: 'Answer relevancy',
    shortLabel: 'relevancy',
    description: 'How directly and completely the generated answer addresses the question.',
  },
  {
    key: 'ragas_context_precision',
    label: 'Context precision',
    shortLabel: 'ctx prec',
    description: 'Whether relevant chunks are ranked above irrelevant chunks against the reference.',
  },
  {
    key: 'ragas_context_recall',
    label: 'Context recall',
    shortLabel: 'ctx recall',
    description: 'How well the retrieved context covers the information in the reference answer.',
  },
];

function scoreTier(value: number | null | undefined): 'good' | 'mid' | 'low' | 'na' {
  if (value == null || Number.isNaN(value)) return 'na';
  if (value >= 0.8) return 'good';
  if (value >= 0.5) return 'mid';
  return 'low';
}

function getRagasAverage(metrics: Record<string, number | null | undefined> | undefined): number | null {
  if (!metrics) return null;
  const values = RAGAS_META.map((m) => metrics[m.key]).filter(
    (v): v is number => typeof v === 'number' && !Number.isNaN(v)
  );
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

export default function EvalPanel({ kbId }: { kbId: string }) {
  const [runs, setRuns] = useState<EvalRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [numQuestions, setNumQuestions] = useState(5);
  const [useRagas, setUseRagas] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<{ items: EvalRunItem[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadRuns = async (silent = false, forceSelectFirst = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await apiClient.listEvals(kbId);
      setRuns(data);
      setError(null);
      const firstCompleted = data.find((r: EvalRun) => r.status === 'completed');
      const selectedStillCompleted =
        !forceSelectFirst &&
        selectedRunId &&
        data.some((r: EvalRun) => r.run_id === selectedRunId && r.status === 'completed');
      if (firstCompleted && !selectedStillCompleted) {
        void handleSelectRun(firstCompleted.run_id);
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
      await apiClient.runEval(kbId, { num_questions: numQuestions, use_ragas: useRagas });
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
    setSelectedRunId(null);
    setRunDetail(null);
    setRuns([]);
    setError(null);
    void loadRuns(false, true);
  }, [kbId]);

  const hasActiveRun = runs.some((r) => r.status === 'pending' || r.status === 'running');
  useEffect(() => {
    if (!hasActiveRun) return;
    const timer = window.setInterval(() => {
      void loadRuns(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasActiveRun, kbId, selectedRunId]);

  const latestCompleted = runs.find((r) => r.status === 'completed' && r.overall_score != null);
  const focusRun =
    runs.find((r) => r.run_id === selectedRunId && r.status === 'completed') || latestCompleted;
  const focusRagasAvg = getRagasAverage(focusRun?.metrics);
  const hasRagasMetrics =
    focusRun?.metrics != null && RAGAS_META.some((m) => focusRun.metrics[m.key] != null);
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
      width: 112,
      render: (status: string) => <Tag color={STATUS_COLOR[status] || 'default'}>{status}</Tag>,
    },
    {
      title: 'Overall score',
      dataIndex: 'overall_score',
      key: 'overall_score',
      width: 126,
      render: (v: number | null) => (
        <span className={`eval-num eval-score-text ${v != null && v >= 0.8 ? 'eval-score-good' : ''}`}>
          {v == null ? '—' : `${(v * 100).toFixed(1)}%`}
        </span>
      ),
    },
    {
      title: 'MRR',
      key: 'mrr',
      width: 90,
      render: (_: unknown, r: EvalRun) => {
        const val = r.metrics?.mrr;
        return (
          <span className="eval-num eval-muted">
            {typeof val === 'number' ? val.toFixed(2) : '—'}
          </span>
        );
      },
    },
    {
      title: 'RAGAS avg',
      key: 'ragas_avg',
      width: 116,
      render: (_: unknown, r: EvalRun) => {
        const avg = getRagasAverage(r.metrics);
        if (avg == null) return <span className="eval-muted">—</span>;
        const tier = scoreTier(avg);
        return (
          <span className={`eval-pill eval-pill-${tier} eval-num`}>
            {(avg * 100).toFixed(0)}%
          </span>
        );
      },
    },
    {
      title: 'Completed',
      key: 'progress',
      width: 110,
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

  const hasDetailRagas = Boolean(
    runDetail?.items?.some((item) => RAGAS_META.some((m) => m.key in (item.metrics || {})))
  );

  const itemColumns = [
    {
      title: 'Question',
      dataIndex: 'query_text',
      key: 'query_text',
      width: 185,
      render: (v: string) => <span className="eval-question">{v}</span>,
    },
    {
      title: 'Generated answer',
      dataIndex: 'generated_answer',
      key: 'generated_answer',
      width: 215,
      render: (v: string | null) => <span className="eval-answer">{v || '—'}</span>,
    },
    {
      title: 'Retrieval',
      key: 'retrieval',
      width: 175,
      render: (_: unknown, item: EvalRunItem) => (
        <div className="metric-chips">
          {Object.entries(item.metrics)
            .filter(([k, v]) => (k === 'mrr' || k.startsWith('recall') || k.startsWith('f1') || k.startsWith('ndcg')) && typeof v === 'number')
            .filter(([k]) => ['mrr', 'recall@1', 'recall@5', 'f1@5', 'ndcg@5'].includes(k))
            .map(([k, v]) => (
              <span key={k} className="metric-chip">
                <small>{k}</small>
                <strong className="eval-num">{Number(v).toFixed(2)}</strong>
              </span>
            ))}
        </div>
      ),
    },
    ...(hasDetailRagas
      ? [
          {
            title: 'RAGAS',
            key: 'ragas',
            width: 190,
            render: (_: unknown, item: EvalRunItem) => (
              <div className="metric-chips">
                {RAGAS_META.map((meta) => {
                  const raw = item.metrics?.[meta.key];
                  const val = typeof raw === 'number' ? raw : null;
                  const tier = scoreTier(val);
                  return (
                    <Tooltip key={meta.key} title={`${meta.label}: ${meta.description}`}>
                      <span className={`metric-chip metric-chip-${tier}`}>
                        <small>{meta.shortLabel}</small>
                        <strong className="eval-num">{val == null ? 'n/a' : val.toFixed(2)}</strong>
                      </span>
                    </Tooltip>
                  );
                })}
              </div>
            ),
          },
        ]
      : []),
    {
      title: 'Judge',
      key: 'judge',
      width: 235,
      render: (_: unknown, item: EvalRunItem) => {
        const score = item.metrics.judge_score;
        if (score === undefined || score === null) return '—';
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
              {typeof latestCompleted?.metrics?.['recall@1'] === 'number'
                ? `${(latestCompleted.metrics['recall@1'] * 100).toFixed(0)}%`
                : '—'}
            </strong>
          </div>
          <div className="eval-stat-card">
            <span className="eval-stat-label">MRR</span>
            <strong className="eval-stat-value eval-num">
              {typeof latestCompleted?.metrics?.mrr === 'number'
                ? latestCompleted.metrics.mrr.toFixed(2)
                : '—'}
            </strong>
          </div>
          <div className="eval-stat-card">
            <span className="eval-stat-label">Judge pass rate</span>
            <strong className="eval-stat-value eval-num">
              {typeof latestCompleted?.metrics?.judge_score === 'number'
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

      {hasRagasMetrics && focusRun ? (
        <div className="ragas-panel-card">
          <div className="ragas-panel-header">
            <div className="ragas-panel-title-wrap">
              <span className="ragas-panel-title">RAGAS metrics</span>
              <span className="ragas-badge">official ragas</span>
              <span className="eval-results-id">{focusRun.run_id.slice(0, 8)}</span>
            </div>
            {focusRagasAvg != null ? (
              <span className={`eval-pill eval-pill-${scoreTier(focusRagasAvg)} eval-num`}>
                Avg {(focusRagasAvg * 100).toFixed(0)}%
              </span>
            ) : null}
          </div>
          <div className="ragas-metrics-grid">
            {RAGAS_META.map((meta) => {
              const raw = focusRun.metrics[meta.key];
              const value = typeof raw === 'number' && !Number.isNaN(raw) ? raw : null;
              const tier = scoreTier(value);
              const pct = value == null ? 0 : Math.max(0, Math.min(100, Math.round(value * 100)));
              return (
                <Tooltip key={meta.key} title={meta.description}>
                  <div className={`ragas-metric-card ragas-metric-${tier}`}>
                    <div className="ragas-metric-top">
                      <span className="ragas-metric-label">{meta.label}</span>
                      <strong className="ragas-metric-value eval-num">
                        {value == null ? 'n/a' : `${pct}%`}
                      </strong>
                    </div>
                    <div className="ragas-metric-track">
                      <div className="ragas-metric-fill" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </Tooltip>
              );
            })}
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
        <Tooltip title="Score Faithfulness, Answer Relevancy, Context Precision, and Context Recall with the official ragas package. Runs extra LLM calls per question.">
          <label className="eval-ragas-toggle">
            <Switch size="small" checked={useRagas} onChange={setUseRagas} />
            <span className="eval-toolbar-label">Include RAGAS</span>
            <InfoCircleOutlined className="eval-toggle-info" />
          </label>
        </Tooltip>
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
              <Empty description="No evaluation runs yet. Start one above to measure retrieval, RAGAS, and answer quality." />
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
                scroll={{ x: hasDetailRagas ? 1000 : 810 }}
              />
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
