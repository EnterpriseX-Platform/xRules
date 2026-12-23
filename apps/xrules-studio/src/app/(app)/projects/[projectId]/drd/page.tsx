'use client';
// Dependency map (a decision requirements diagram, DMN 1.4) of the whole project; the name in a box opens that rule or strategy.
// Nodes: rules + flows. Edges: explicit RuleDependency rows + flow→rule references.
// Layout: simple topological-ish columns from upstream to downstream.
import { useMemo } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Workflow } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import '@xyflow/react/dist/style.css';
import { ReactFlowProvider, Background, Controls, MarkerType, type Edge, type Node as RFNode } from '@xyflow/react';
type Node = RFNode<any>;
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { Empty } from '@/components/ui/frame';
import { api } from '@/lib/api';
import { kindName } from '@/lib/kinds';
import { seesAny, usePerms } from '@/lib/perms';

const ReactFlow = dynamic(() => import('@xyflow/react').then((m) => m.ReactFlow), { ssr: false });

const TYPE_COLOR: Record<string, string> = {
  DECISION_TABLE: 'rgb(var(--c-info))',
  DECISION_TREE:  'rgb(var(--c-mint))',
  FORMULA:        'rgb(var(--c-warn))',
  SCRIPT:         'rgb(var(--c-text))',
  LOOKUP:         'rgb(var(--c-text))',
  AI_AGENT:       'rgb(var(--c-accent))',
  MODEL_CALL:     'rgb(var(--c-danger))',
  SCORECARD:      'rgb(var(--c-accent))',
  FLOW:           'rgb(var(--c-mint))',
};

interface DrdNode {
  id: string; name: string; slug: string; alias?: string | null; type: string; status?: string; version?: number; isFlow: boolean;
}
interface DrdEdge { fromId: string; toId: string; kind: string }

export default function DrdPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms();

  const { data, isLoading, error } = useQuery<{ nodes: DrdNode[]; edges: DrdEdge[] }>({
    queryKey: ['drd', projectId],
    queryFn: () => api.get(`/tools/drd/${projectId}`),
  });

  const { rfNodes, rfEdges } = useMemo(() => {
    if (!data) return { rfNodes: [] as Node[], rfEdges: [] as Edge[] };
    return layoutDrd(data.nodes, data.edges, projectId);
  }, [data, projectId]);

  return (
    <PageContent>
      <PageHeader title="Dependency map" />
      {isLoading && <Empty boxed>Loading the map</Empty>}
      {!isLoading && !error && !data?.nodes.length && (
        <Empty boxed action={seesAny(perms, ['products']) ? <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link> : undefined}>No rules yet</Empty>
      )}
      {!isLoading && (data?.nodes.length || 0) > 0 && (
        <div className="card overflow-hidden h-[calc(100vh-240px)] min-h-[500px]">
          <ReactFlowProvider>
            <ReactFlow
              nodes={rfNodes}
              edges={rfEdges}
              fitView
              fitViewOptions={{ maxZoom: 1 }}
              minZoom={0.3}
              maxZoom={1.5}
              proOptions={{ hideAttribution: true }}
              nodesDraggable
              nodesConnectable={false}
            >
              <Background gap={16} size={1} />
              <Controls position="bottom-left" />
            </ReactFlow>
          </ReactFlowProvider>
        </div>
      )}
    </PageContent>
  );
}

// Topological layering — nodes with no incoming edges go in column 0,
// then their children in column 1, etc. Within a column, sort by name.
function layoutDrd(nodes: DrdNode[], edges: DrdEdge[], projectId: string): { rfNodes: Node[]; rfEdges: Edge[] } {
  const incoming = new Map<string, number>();
  const childrenOf = new Map<string, string[]>();
  for (const n of nodes) { incoming.set(n.id, 0); childrenOf.set(n.id, []); }
  for (const e of edges) {
    incoming.set(e.toId, (incoming.get(e.toId) || 0) + 1);
    childrenOf.set(e.fromId, [...(childrenOf.get(e.fromId) || []), e.toId]);
  }

  // Kahn-style BFS column assignment
  const column = new Map<string, number>();
  const queue: string[] = [];
  Array.from(incoming.entries()).forEach(([id, n]) => { if (n === 0) { column.set(id, 0); queue.push(id); } });
  while (queue.length) {
    const id = queue.shift()!;
    const c = column.get(id)!;
    for (const child of childrenOf.get(id) || []) {
      const next = (column.get(child) ?? -1) < c + 1 ? c + 1 : column.get(child)!;
      column.set(child, next);
      queue.push(child);
    }
  }
  // Anything not reached (cycle) → column 0
  for (const n of nodes) if (!column.has(n.id)) column.set(n.id, 0);

  // what neither calls nor is called stands in rows under the rest, in a block about as wide as the window, not in one long column
  const linked = new Set(edges.flatMap(e => [e.fromId, e.toId]));
  const alone = nodes.filter(n => !linked.has(n.id)).sort((a, b) => a.name.localeCompare(b.name));

  // Group by column
  const byCol = new Map<number, DrdNode[]>();
  for (const n of nodes) {
    if (!linked.has(n.id)) continue;
    const c = column.get(n.id)!;
    const arr = byCol.get(c) || [];
    arr.push(n);
    byCol.set(c, arr);
  }
  Array.from(byCol.values()).forEach((arr: DrdNode[]) => arr.sort((a, b) => a.name.localeCompare(b.name)));

  const COL_WIDTH = 270;
  const ROW_HEIGHT = 104;

  const across = Math.max(4, byCol.size, Math.ceil(Math.sqrt((alone.length * 1.7 * ROW_HEIGHT) / COL_WIDTH)));
  const rfNodes: Node[] = [];
  const deepest = Math.max(0, ...Array.from(byCol.values()).map(l => l.length)); const top = deepest ? deepest * ROW_HEIGHT + 40 : 0;
  const places: { n: DrdNode; x: number; y: number }[] = [
    ...Array.from(byCol.entries()).flatMap(([c, list]) => list.map((n, i) => ({ n, x: c * COL_WIDTH, y: i * ROW_HEIGHT }))),
    ...alone.map((n, i) => ({ n, x: (i % across) * COL_WIDTH, y: top + Math.floor(i / across) * ROW_HEIGHT }))];
  places.forEach(({ n, x, y }) => {
      const color = TYPE_COLOR[n.type] || 'rgb(var(--c-subtle))';
      const href = n.isFlow
        ? `/p/${projectId}/flows/${n.id.replace(/^flow:/, '')}`
        : `/p/${projectId}/rules/${n.id}`;
      rfNodes.push({
        id: n.id,
        type: 'default',
        position: { x, y },
        data: {
          label: (
            <div className="text-left p-1">
              <div className="flex items-center gap-1.5 mb-0.5">
                {n.isFlow ? <Workflow className="h-2.5 w-2.5" style={{ color }} /> : <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />}
                <span className="text-[12px] text-[#525252]">{kindName(n.type)}</span>
              </div>
              <Link href={href} title={n.name} className="nodrag block text-[13px] leading-tight break-words line-clamp-3 text-[#0f62fe] hover:underline">{n.name}</Link>
            </div>
          ),
        } as any,
        style: {
          width: 220,
          padding: 4,
          borderRadius: 6,
          background: 'rgb(var(--c-surface))',
          borderColor: color,
          borderWidth: 1.5,
          color: 'rgb(var(--c-text))',
        },
      });
  });

  const rfEdges: Edge[] = edges.map((e, i) => ({
    id: `e${i}`,
    source: e.fromId, target: e.toId,
    label: e.kind === 'flow_call' ? '' : e.kind,
    labelStyle: { fontSize: 9, fontFamily: 'monospace' },
    style: { stroke: e.kind === 'flow_call' ? 'rgb(var(--c-mint))' : 'rgb(var(--c-subtle))', strokeWidth: 1.2 },
    markerEnd: { type: MarkerType.ArrowClosed, color: 'rgb(var(--c-subtle))' },
    animated: e.kind === 'flow_call',
  }));

  return { rfNodes, rfEdges };
}
