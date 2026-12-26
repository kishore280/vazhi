import { useEffect, useRef, useState } from 'react';
import { Graph } from '@antv/g6';
import { Input, Button, Empty, Spin, Tooltip } from 'antd';
import { SearchOutlined, ReloadOutlined, ExpandOutlined } from '@ant-design/icons';
import { apiClient } from '../lib/api';
import type { GraphNode, GraphEdge } from '../lib/api';
import './GraphPanel.css';

const NODE_PALETTE = [
  '#2554e8',
  '#0ea5a0',
  '#d97706',
  '#e11d48',
  '#0284c7',
  '#16a34a',
  '#ea580c',
  '#475569',
  '#2563eb',
];

const EDGE_PALETTE = [
  '#8c9ab0',
  '#64748b',
  '#60a5fa',
  '#2dd4bf',
  '#94a3b8',
  '#38bdf8',
];

function hashToColor(key: string, palette: string[]): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  return palette[Math.abs(hash) % palette.length];
}

function truncateLabel(text: string, maxLen = 20): string {
  const clean = (text || '').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function isDarkMode(): boolean {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.dataset.theme;
    if (attr === 'dark') return true;
    if (attr === 'light') return false;
  }
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

interface TypeCount {
  type: string;
  count: number;
  color: string;
}

export default function GraphPanel({ kbId }: { kbId: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<Graph | null>(null);
  const cachedDataRef = useRef<{ nodes: GraphNode[]; edges: GraphEdge[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [empty, setEmpty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [nodeCount, setNodeCount] = useState(0);
  const [edgeCount, setEdgeCount] = useState(0);
  const [nodeTypeCounts, setNodeTypeCounts] = useState<TypeCount[]>([]);
  const [edgeTypeCounts, setEdgeTypeCounts] = useState<TypeCount[]>([]);
  const [selected, setSelected] = useState<{ kind: 'node' | 'edge'; data: GraphNode | GraphEdge } | null>(
    null
  );

  const loadGraph = async () => {
    setLoading(true);
    setError(null);
    try {
      const { nodes, edges } = await apiClient.getSubgraph(kbId, 200);
      const q = search.trim().toLowerCase();
      const filteredNodes = q
        ? nodes.filter((n) => n.name?.toLowerCase().includes(q) || n.type?.toLowerCase().includes(q))
        : nodes;
      const nodeIds = new Set(filteredNodes.map((n) => n.id));
      const filteredEdges = q
        ? edges.filter((e) => nodeIds.has(e.source_id) && nodeIds.has(e.target_id))
        : edges;

      cachedDataRef.current = { nodes: filteredNodes, edges: filteredEdges };
      setNodeCount(filteredNodes.length);
      setEdgeCount(filteredEdges.length);
      setEmpty(filteredNodes.length === 0);
      computeCounts(filteredNodes, filteredEdges);
      renderGraph(filteredNodes, filteredEdges);
    } catch (err) {
      cachedDataRef.current = null;
      setError((err as Error).message);
      setEmpty(true);
      setNodeCount(0);
      setEdgeCount(0);
    } finally {
      setLoading(false);
    }
  };

  const computeCounts = (nodes: GraphNode[], edges: GraphEdge[]) => {
    const nodeCounts = new Map<string, number>();
    for (const n of nodes) {
      const type = n.type || 'Entity';
      nodeCounts.set(type, (nodeCounts.get(type) || 0) + 1);
    }
    const edgeCounts = new Map<string, number>();
    for (const e of edges) {
      const type = e.type || 'RELATED_TO';
      edgeCounts.set(type, (edgeCounts.get(type) || 0) + 1);
    }
    setNodeTypeCounts(
      [...nodeCounts.entries()]
        .map(([type, count]) => ({ type, count, color: hashToColor(type, NODE_PALETTE) }))
        .sort((a, b) => b.count - a.count)
    );
    setEdgeTypeCounts(
      [...edgeCounts.entries()]
        .map(([type, count]) => ({ type, count, color: hashToColor(type, EDGE_PALETTE) }))
        .sort((a, b) => b.count - a.count)
    );
  };

  const renderGraph = (nodes: GraphNode[], edges: GraphEdge[]) => {
    if (!containerRef.current) return;

    const dark = isDarkMode();
    const labelColor = dark ? '#e5e9f2' : '#111318';
    const labelBg = dark ? 'rgba(21, 25, 34, 0.9)' : 'rgba(255, 255, 255, 0.92)';
    const nodeStroke = dark ? '#151922' : '#ffffff';
    const edgeColor = dark ? '#4b556b' : '#94a3b8';

    const degree = new Map<string, number>();
    for (const e of edges) {
      degree.set(e.source_id, (degree.get(e.source_id) || 0) + 1);
      degree.set(e.target_id, (degree.get(e.target_id) || 0) + 1);
    }

    const g6Data = {
      nodes: nodes.map((n) => ({
        id: String(n.id),
        data: { original: n },
        style: {
          size: Math.min(20 + (degree.get(n.id) || 0) * 6, 46),
          fill: hashToColor(n.type || 'Entity', NODE_PALETTE),
          stroke: nodeStroke,
          lineWidth: 2.5,
          labelText: truncateLabel(n.name, 20),
          labelFill: labelColor,
          labelFontFamily: 'Plus Jakarta Sans, sans-serif',
          labelFontSize: 11,
          labelFontWeight: 600,
          labelPlacement: 'bottom' as const,
          labelOffsetY: 7,
          labelBackground: true,
          labelBackgroundFill: labelBg,
          labelBackgroundRadius: 5,
          labelPadding: [2, 5],
        },
      })),
      edges: edges.map((e) => {
        const isGeneric = !e.type || e.type.toLowerCase() === 'relationship' || e.type.toLowerCase() === 'related_to';
        return {
          id: String(e.id),
          source: String(e.source_id),
          target: String(e.target_id),
          data: { original: e },
          style: {
            stroke: dark ? edgeColor : hashToColor(e.type || 'RELATED_TO', EDGE_PALETTE),
            lineWidth: 1.6,
            opacity: 0.78,
            endArrow: true,
            endArrowSize: 6,
            labelText: isGeneric ? '' : truncateLabel(e.type || '', 16),
            labelFill: dark ? '#939db2' : '#4a5160',
            labelFontFamily: 'JetBrains Mono, monospace',
            labelFontSize: 9,
            labelBackground: true,
            labelBackgroundFill: labelBg,
            labelBackgroundRadius: 4,
            labelPadding: [1, 4],
            labelAutoRotate: false,
          },
        };
      }),
    };

    if (graphRef.current) {
      graphRef.current.destroy();
    }

    const graph = new Graph({
      container: containerRef.current,
      padding: [48, 60, 48, 60],
      autoFit: 'view',
      autoResize: true,
      data: g6Data,
      node: {
        type: 'circle',
      },
      edge: {
        type: 'quadratic',
        style: {
          curveOffset: 16,
        },
      },
      layout: {
        type: 'd3-force',
        preventOverlap: true,
        alphaDecay: 0.08,
        alphaMin: 0.01,
        velocityDecay: 0.55,
        iterations: 220,
        force: {
          center: { x: 0.5, y: 0.5, strength: 0.08 },
          charge: { strength: -980, distanceMax: 860 },
          link: { distance: 195, strength: 0.7 },
        },
        collide: { radius: 76, strength: 0.92, iterations: 4 },
      } as any,
      behaviors: ['drag-element', 'zoom-canvas', 'drag-canvas', 'hover-activate'],
    });

    graph.on('node:click', (evt: any) => {
      const nodeData = graph.getNodeData(evt.target.id);
      const original = nodeData?.data?.original as GraphNode | undefined;
      if (original) setSelected({ kind: 'node', data: original });
    });
    graph.on('edge:click', (evt: any) => {
      const edgeData = graph.getEdgeData(evt.target.id);
      const original = edgeData?.data?.original as GraphEdge | undefined;
      if (original) setSelected({ kind: 'edge', data: original });
    });
    graph.on('canvas:click', () => setSelected(null));

    graph.render().then(() => {
      if (graphRef.current === graph) {
        graph.fitView();
      }
    }).catch(() => {});
    graphRef.current = graph;
  };

  const handleFitView = () => {
    graphRef.current?.fitView();
  };

  useEffect(() => {
    loadGraph();

    const rerenderForTheme = () => {
      if (cachedDataRef.current && cachedDataRef.current.nodes.length > 0) {
        renderGraph(cachedDataRef.current.nodes, cachedDataRef.current.edges);
      }
    };

    const observer = new MutationObserver(rerenderForTheme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', rerenderForTheme);

    return () => {
      observer.disconnect();
      mq.removeEventListener('change', rerenderForTheme);
      graphRef.current?.destroy();
      graphRef.current = null;
    };
  }, [kbId]);

  return (
    <div className="graph-panel">
      <div className="graph-toolbar">
        <div className="graph-toolbar-left">
          <Input
            placeholder="Search entities or types…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onPressEnter={loadGraph}
            prefix={<SearchOutlined style={{ color: 'var(--text-muted)' }} />}
            allowClear
            onClear={() => {
              setSearch('');
              setTimeout(loadGraph, 0);
            }}
            style={{ width: 268 }}
          />
          <Tooltip title="Fit graph to view">
            <Button icon={<ExpandOutlined />} aria-label="Fit graph to view" onClick={handleFitView} disabled={empty} />
          </Tooltip>
          <Tooltip title="Reload graph">
            <Button icon={<ReloadOutlined />} aria-label="Reload graph" onClick={loadGraph} />
          </Tooltip>
        </div>
        {!empty ? (
          <div className="graph-toolbar-meta">
            <span className="graph-count-pill">{nodeCount} entities</span>
            <span className="graph-count-pill">{edgeCount} relations</span>
          </div>
        ) : null}
      </div>

      <div className="graph-canvas-wrapper">
        <div ref={containerRef} className="graph-canvas" />

        {loading ? (
          <div className="graph-overlay">
            <Spin />
          </div>
        ) : null}

        {!loading && empty ? (
          <div className="graph-overlay">
            <Empty description={error || 'No entities found. Ingest documents to build the graph.'}>
              {error ? (
                <Button icon={<ReloadOutlined />} onClick={loadGraph}>
                  Retry
                </Button>
              ) : null}
            </Empty>
          </div>
        ) : null}

        {!loading && !empty ? (
          <div className="graph-stats-panel">
            <div className="stats-group">
              {nodeTypeCounts.map((tc) => (
                <div key={tc.type} className="stats-row">
                  <span className="stats-dot" style={{ background: tc.color }} />
                  <span className="stats-label">{tc.type}</span>
                  <span className="stats-count">{tc.count}</span>
                </div>
              ))}
            </div>
            <div className="stats-group">
              {edgeTypeCounts.map((tc) => (
                <div key={tc.type} className="stats-row">
                  <span className="stats-dot" style={{ background: tc.color }} />
                  <span className="stats-label">{tc.type}</span>
                  <span className="stats-count">{tc.count}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {selected ? (
          <div className="graph-detail-panel">
            <div className="detail-header">
              <span>{selected.kind === 'node' ? 'Entity Inspector' : 'Relation Inspector'}</span>
              <button className="detail-close" aria-label="Close detail panel" onClick={() => setSelected(null)}>
                ×
              </button>
            </div>
            <div className="detail-body">
              {selected.kind === 'node' ? (
                <>
                  <DetailRow label="Name" value={(selected.data as GraphNode).name} />
                  <DetailRow label="Type" value={(selected.data as GraphNode).type || '-'} />
                  <DetailRow label="ID" value={(selected.data as GraphNode).id} mono />
                </>
              ) : (
                <>
                  <DetailRow label="Type" value={(selected.data as GraphEdge).type || '-'} />
                  <DetailRow label="Source" value={(selected.data as GraphEdge).source_id} mono />
                  <DetailRow label="Target" value={(selected.data as GraphEdge).target_id} mono />
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="detail-row">
      <span className="detail-row-label">{label}</span>
      <span className={`detail-row-value ${mono ? 'detail-row-mono' : ''}`}>{value}</span>
    </div>
  );
}
