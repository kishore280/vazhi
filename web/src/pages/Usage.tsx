import { useEffect, useMemo, useState } from 'react';
import { Alert, Empty, Progress, Segmented, Spin, Table, Tag } from 'antd';
import {
  CheckCircleOutlined,
  ThunderboltOutlined,
  FieldTimeOutlined,
  LineChartOutlined,
} from '@ant-design/icons';
import { apiClient } from '../lib/api';
import type { UsageStats } from '../lib/api';
import './Usage.css';

const STATUS_COLORS: Record<string, string> = {
  completed: 'success',
  running: 'processing',
  pending: 'warning',
  failed: 'error',
  cancelled: 'default',
  awaiting_approval: 'purple',
};

function formatCompact(num: number): string {
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return num.toLocaleString();
}

export default function Usage() {
  const [days, setDays] = useState<number>(14);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiClient
      .getUsageStats(days)
      .then((data) => {
        if (active) setStats(data);
      })
      .catch((err) => {
        if (active) setError((err as Error).message || 'Failed to load usage stats.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days]);

  const statusRows = useMemo(() => {
    if (!stats) return [];
    const total = Math.max(stats.total_runs, 1);
    return Object.entries(stats.by_status)
      .map(([status, info]) => ({
        status,
        count: info.count,
        tokens: info.tokens,
        share: Math.round((info.count / total) * 100),
      }))
      .sort((a, b) => b.count - a.count);
  }, [stats]);

  const completedCount = stats?.by_status.completed?.count ?? 0;
  const successRate =
    stats && stats.total_runs > 0 ? Math.round((completedCount / stats.total_runs) * 100) : 0;
  const avgTokens =
    stats && stats.total_runs > 0 ? Math.round(stats.total_tokens / stats.total_runs) : 0;

  const filledDays = useMemo(() => {
    const byDate = new Map((stats?.by_day ?? []).map((d) => [d.day, d]));
    const result: Array<{ day: string; count: number; tokens: number }> = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      result.push(byDate.get(iso) ?? { day: iso, count: 0, tokens: 0 });
    }
    return result;
  }, [stats, days]);

  const maxDayTokens = useMemo(() => {
    return Math.max(...filledDays.map((d) => d.tokens), 1);
  }, [filledDays]);

  const columns = [
    {
      title: 'Status',
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => (
        <Tag color={STATUS_COLORS[status] || 'default'}>{status.replace(/_/g, ' ')}</Tag>
      ),
    },
    {
      title: 'Runs',
      dataIndex: 'count',
      key: 'count',
      render: (v: number) => <span className="usage-num">{v.toLocaleString()}</span>,
    },
    {
      title: 'Tokens',
      dataIndex: 'tokens',
      key: 'tokens',
      render: (v: number) => <span className="usage-num">{v.toLocaleString()}</span>,
    },
    {
      title: 'Share',
      dataIndex: 'share',
      key: 'share',
      width: 240,
      render: (share: number) => (
        <Progress
          percent={share}
          size="small"
          strokeColor="var(--accent)"
          trailColor="var(--bg-surface-muted)"
          format={(p) => `${p}%`}
        />
      ),
    },
  ];

  return (
    <div className="usage-page page-enter">
      <header className="usage-header">
        <div>
          <h1>Usage</h1>
          <p className="usage-subtitle">Agent runs, token consumption, and run outcomes.</p>
        </div>
        <Segmented
          options={[
            { label: '7d', value: 7 },
            { label: '14d', value: 14 },
            { label: '30d', value: 30 },
          ]}
          value={days}
          onChange={(v) => setDays(Number(v))}
        />
      </header>

      {error ? (
        <Alert message={error} type="error" closable onClose={() => setError(null)} style={{ marginBottom: 20 }} />
      ) : null}

      {loading ? (
        <div className="usage-loading">
          <Spin />
        </div>
      ) : !stats ? null : (
        <>
          <section className="usage-kpis">
            <div className="kpi-card">
              <div className="kpi-label">
                <LineChartOutlined /> Total runs
              </div>
              <div className="kpi-value usage-num">{stats.total_runs.toLocaleString()}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <ThunderboltOutlined /> Total tokens
              </div>
              <div className="kpi-value usage-num">{formatCompact(stats.total_tokens)}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <CheckCircleOutlined /> Completion rate
              </div>
              <div className="kpi-value usage-num">{stats.total_runs > 0 ? `${successRate}%` : '—'}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <FieldTimeOutlined /> Avg tokens / run
              </div>
              <div className="kpi-value usage-num">{stats.total_runs > 0 ? avgTokens.toLocaleString() : '—'}</div>
            </div>
          </section>

          <section className="usage-panel">
            <div className="usage-panel-header">
              <h2>Daily token volume</h2>
              <span className="usage-panel-meta">Last {days} days</span>
            </div>
            {stats.by_day.length === 0 ? (
              <Empty description="No agent runs recorded in this window." />
            ) : (
              <div className="usage-chart" role="img" aria-label={`Daily token usage over the last ${days} days`}>
                {filledDays.map((day, idx) => {
                  const pct = day.tokens > 0 ? Math.max(Math.round((day.tokens / maxDayTokens) * 100), 8) : 2;
                  const shortDate = new Date(`${day.day}T00:00:00`).toLocaleDateString(undefined, {
                    month: 'short',
                    day: 'numeric',
                  });
                  const showLabel = days <= 14 || idx % 3 === 0 || idx === filledDays.length - 1;
                  return (
                    <div
                      key={day.day}
                      className="usage-bar-col"
                      title={`${shortDate}: ${day.tokens.toLocaleString()} tokens across ${day.count} run${day.count === 1 ? '' : 's'}`}
                    >
                      <span className="usage-bar-value usage-num">
                        {day.tokens > 0 ? formatCompact(day.tokens) : ''}
                      </span>
                      <div className="usage-bar-track">
                        <div
                          className={day.tokens > 0 ? 'usage-bar-fill' : 'usage-bar-fill usage-bar-empty'}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="usage-bar-label">{showLabel ? shortDate : ''}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="usage-panel">
            <div className="usage-panel-header">
              <h2>Breakdown by status</h2>
            </div>
            <Table
              rowKey="status"
              columns={columns}
              dataSource={statusRows}
              pagination={false}
              locale={{ emptyText: <Empty description="No runs yet. Send a message in Agent chat." /> }}
            />
          </section>
        </>
      )}
    </div>
  );
}
