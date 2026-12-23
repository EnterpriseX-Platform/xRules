'use client';
import { GroupedList } from '@/components/ui/GroupedList';
import { Btn, Modal, Input, PageHead } from '@/components/pipeline/ui';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { ItemState } from '@/components/ui/Pill';
import { flowsApi, api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { useCanFlow } from '@/lib/perms';

type Kind = 'DECISION' | 'INTEGRATION' | 'ALL';

const KIND_META: Record<Exclude<Kind, 'ALL'>, {
  title: string;
  description: string;
  emptyText: string;
  emptyBody: string;
  cta: string;
}> = {
  DECISION: {
    title: 'Decision flows',
    description: 'Synchronous decision orchestration — chain rules together, branch on outputs, return a composed result.',
    emptyText: 'No decision flows yet',
    emptyBody: 'A decision flow takes input, calls one or more rules in sequence (with branching, mapping, and transforms), and returns the composed output. Sync, fast, no jobs.',
    cta: 'New decision flow',
  },
  INTEGRATION: {
    title: 'Integration Flows',
    description: 'Asynchronous orchestration that fetches data from external systems before calling rules — HTTP, DB queries, queues, scheduled jobs.',
    emptyText: 'No integration flows yet',
    emptyBody: 'Integration flows fetch data via Connections (HTTP / Postgres / Kafka / S3), transform it, then run rules. Long-running work goes through Jobs.',
    cta: 'New integration flow',
  },
};

export default function FlowsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayAdd = useCanFlow(projectId)({});   // a flow made here is in no product
  const sp = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const kindParam = (sp.get('kind') || '').toUpperCase();
  const kind: Kind = kindParam === 'DECISION' || kindParam === 'INTEGRATION' ? kindParam : 'ALL';
  const meta = kind !== 'ALL' ? KIND_META[kind] : null;

  const [showCreate, setShowCreate] = useState(false);
  const { data: topicsL = [] } = useQuery(namesOf('topic', projectId));
  const { data: projectsL = [] } = useQuery({ queryKey: ['projects'], queryFn: () => api.get<any[]>('/projects') });
  const topicName = (id?: string | null) => topicsL.find(t => t.id === id)?.name || null;
  const projectName = (projectsL as any[]).find((p: any) => p.id === projectId)?.name || null;
  const { data: flows = [], isLoading } = useQuery({
    queryKey: ['flows', projectId],
    queryFn: () => flowsApi.list(projectId),
  });

  const kindOf = (f: any): string => String(f.kind || 'DECISION').toUpperCase();
  const count = (k: Kind) => (flows as any[]).filter(f => k === 'ALL' || kindOf(f) === k).length;
  const ofKind = (flows as any[]).filter(f => kind === 'ALL' || kindOf(f) === kind);

  return (
    <PageContent>
      <PageHead title="Flows" primary={mayAdd && <Btn onClick={() => setShowCreate(true)}>{meta?.cta || 'New flow'}</Btn>}
        tabs={[{ key: 'ALL', label: 'All', count: count('ALL') }, { key: 'DECISION', label: 'Decision Flows', count: count('DECISION') }, { key: 'INTEGRATION', label: 'Integration Flows', count: count('INTEGRATION') }]}
        tab={kind} onTab={k => router.push(k === 'ALL' ? `/p/${projectId}/flows` : `/p/${projectId}/flows?kind=${k}`)} />

      <GroupedList listKey="flows" tagKind="flow" isLoading={isLoading}
        rows={(ofKind as any[]).map(f => ({ ...f, product: topicName(f.topicId), project: projectName, owner: f.createdBy?.email || f.createdBy?.name || null }))}
        emptyText={meta?.emptyText || 'No flows yet'}
        hrefFor={(f) => `/p/${projectId}/flows/${f.id}`}
        columns={[
          { header: 'Flow', cell: (f: any) => <span className="text-[14px] text-[#161616]">{f.name}</span> },
          { header: 'Tags', cell: (f: any) => <span className="text-[13px] text-[#525252]">{(f.tags || []).join(', ') || '—'}</span> },
          { header: 'Status', cell: (f: any) => <ItemState of={f} /> },
          { header: 'Nodes', cell: (f: any) => <span className="tabular-nums">{(f.graph?.nodes?.length ?? 0)}</span>, align: 'right' },
          { header: 'Version', cell: (f: any) => <span className="tabular-nums">v{f.version}</span>, align: 'right' },
        ]}
      />

      {showCreate && (
        <CreateFlowDialog
          projectId={projectId}
          defaultKind={kind === 'ALL' ? 'DECISION' : kind}
          lockKind={kind !== 'ALL'}
          onClose={() => setShowCreate(false)}
          onCreated={() => qc.invalidateQueries({ queryKey: ['flows', projectId] })}
        />
      )}
    </PageContent>
  );
}

function CreateFlowDialog({
  projectId, defaultKind, lockKind, onClose, onCreated,
}: {
  projectId: string;
  defaultKind: Exclude<Kind, 'ALL'>;
  lockKind: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Exclude<Kind, 'ALL'>>(defaultKind);
  const [error, setError] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: () => flowsApi.create({
      name,
      projectId,
      kind,
      graph: {
        nodes: [
          { id: 'in',  type: 'input',  position: { x:  60, y: 120 }, data: { label: 'Input',  kind: 'input'  } },
          { id: 'out', type: 'output', position: { x: 460, y: 120 }, data: { label: 'Output', kind: 'output' } },
        ],
        edges: [{ id: 'e1', source: 'in', target: 'out' }],
      },
    }),
    onSuccess: (f: any) => { onCreated(); onClose(); if (f?.id) router.push(`/p/${projectId}/flows/${f.id}`); },
    onError: (e: any) => setError(e.message),
  });

  const meta = KIND_META[kind];

  return (
    <Modal title={meta.cta} onClose={onClose} onSubmit={() => mut.mutate()} submitLabel={mut.isPending ? 'Creating…' : 'Create'} submitDisabled={mut.isPending || !name.trim()} error={error}>
      {!lockKind && (
        <div className="tiles grid-cols-2">
          <KindOption active={kind === 'DECISION'} onClick={() => setKind('DECISION')} label="Rule Flow" hint="Sync · chain rules" />
          <KindOption active={kind === 'INTEGRATION'} onClick={() => setKind('INTEGRATION')} label="Integration" hint="Async · fetch + jobs" />
        </div>
      )}
      <Input id="flow-name" label="Name" value={name} onChange={setName} />
    </Modal>
  );
}

function KindOption({ active, onClick, label, hint }: { active: boolean; onClick: () => void; label: string; hint: string }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={`text-left px-4 py-3 ${active ? '!border-[#0f62fe] bg-[#edf5ff]' : 'bg-white hover:bg-[#f4f4f4]'}`}>
      <div className="text-[14px] text-[#161616]">{label}</div><div className="text-[13px] text-[#525252]">{hint}</div>
    </button>
  );
}
