'use client';
import { GroupedList } from '@/components/ui/GroupedList';
import { Btn, Modal, Input, Notice, PageHead, fmtTime } from '@/components/pipeline/ui';
import { jobState } from '@/lib/job-state';
import { timeAgo } from '@/lib/when-words';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { ItemState } from '@/components/ui/Pill';
import { flowsApi, api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { useCanFlow } from '@/lib/perms';

type Kind = 'DECISION' | 'INTEGRATION' | 'ALL';

const EMPTY: Record<Kind, string> = { ALL: 'No flows yet', DECISION: 'No decision flows yet', INTEGRATION: 'No integration flows yet' };

export default function FlowsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayAdd = useCanFlow(projectId)({});   // a flow made here is in no product
  const sp = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const kindParam = (sp.get('kind') || '').toUpperCase();
  const kind: Kind = kindParam === 'DECISION' || kindParam === 'INTEGRATION' ? kindParam : 'ALL';

  const [showCreate, setShowCreate] = useState(false);
  const { data: topicsL = [] } = useQuery(namesOf('topic', projectId));
  const { data: projectsL = [] } = useQuery({ queryKey: ['projects'], queryFn: () => api.get<any[]>('/projects') });
  const topicName = (id?: string | null) => topicsL.find(t => t.id === id)?.name || null;
  const projectName = (projectsL as any[]).find((p: any) => p.id === projectId)?.name || null;
  const { data: flows = [], isLoading, error } = useQuery({
    queryKey: ['flows', projectId],
    queryFn: () => flowsApi.list(projectId),
  });

  const known = !isLoading && !error;   // no counts beside the tabs before the list is read
  const kindOf = (f: any): string => String(f.kind || 'DECISION').toUpperCase();
  const count = (k: Kind) => (flows as any[]).filter(f => k === 'ALL' || kindOf(f) === k).length;
  const ofKind = (flows as any[]).filter(f => kind === 'ALL' || kindOf(f) === kind);
  // an integration flow runs as a job; the newest one is its last run
  const ranAsJobs = kind !== 'DECISION' && count('INTEGRATION') > 0;
  const { data: jobs = [] } = useQuery({ queryKey: ['jobs', projectId], queryFn: () => api.get<any[]>(`/jobs?project_id=${projectId}`), enabled: ranAsJobs });
  const lastRun = (f: any) => kindOf(f) === 'INTEGRATION' ? jobs.find(j => j.flowId === f.id) : undefined;

  return (
    <PageContent>
      <PageHead title="Flows" primary={mayAdd && <Btn onClick={() => setShowCreate(true)}>New flow</Btn>}
        tabs={[{ key: 'ALL', label: 'All', count: known ? count('ALL') : undefined }, { key: 'DECISION', label: 'Decision flows', count: known ? count('DECISION') : undefined }, { key: 'INTEGRATION', label: 'Integration flows', count: known ? count('INTEGRATION') : undefined }]}
        tab={kind} onTab={k => router.push(k === 'ALL' ? `/p/${projectId}/flows` : `/p/${projectId}/flows?kind=${k}`)} />

      {error && <div className="mb-4"><Notice kind="error">Couldn't load the flows: {(error as Error).message}</Notice></div>}
      {(!error || flows.length > 0) && <GroupedList listKey="flows" tagKind="flow" isLoading={isLoading}
        rows={(ofKind as any[]).map(f => ({ ...f, product: topicName(f.topicId), project: projectName, owner: f.createdBy?.email || f.createdBy?.name || null }))}
        emptyText={EMPTY[kind]}
        hrefFor={(f) => `/p/${projectId}/flows/${f.id}`}
        columns={[
          { header: 'Flow', minWidth: 240, value: (f: any) => f.name, cell: (f: any) => <><div className="font-semibold text-[#161616] whitespace-normal break-words">{f.name}</div><div className="text-[12px] text-[#525252] truncate" title={f.description || undefined}>{[`Version ${f.version}`, f.description].filter(Boolean).join(' · ')}</div></> },
          { header: 'Status', priority: 1, width: '150px', cell: (f: any) => <ItemState of={f} /> },
          ...(ranAsJobs ? [{ header: 'Last run', priority: 2, width: '210px', type: 'date' as const, value: (f: any) => lastRun(f)?.createdAt ?? null, cell: (f: any) => { const j = lastRun(f); if (!j) return <>—</>; const s = jobState(j.state); return <span className="inline-flex flex-wrap items-center gap-x-2" title={fmtTime(j.createdAt)}><span className={s.tone === 'fail' ? 'text-[#a2191f]' : undefined}>{s.word}</span><span className="text-[12px] text-[#525252]">{timeAgo(j.createdAt)}</span></span>; } }] : []),
          { header: 'Changed', priority: 3, width: '140px', cell: (f: any) => <span title={fmtTime(f.updatedAt)}>{timeAgo(f.updatedAt) || '—'}</span> },
          { header: 'Tags', priority: 4, cell: (f: any) => <span className="text-[13px] text-[#525252]">{(f.tags || []).join(', ') || '—'}</span> },
        ]}
      />}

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
    meta: { silent: true },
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

  return (
    <Modal title={!lockKind ? 'New flow' : kind === 'DECISION' ? 'New decision flow' : 'New integration flow'} onClose={onClose} onSubmit={() => mut.mutate()} submitLabel={mut.isPending ? 'Creating…' : 'Create flow'} submitDisabled={mut.isPending || !name.trim()} error={error}>
      {!lockKind && (
        <div className="tiles grid-cols-2">
          <KindOption active={kind === 'DECISION'} onClick={() => setKind('DECISION')} label="Decision flow" hint="Calls rules and answers at once" />
          <KindOption active={kind === 'INTEGRATION'} onClick={() => setKind('INTEGRATION')} label="Integration flow" hint="Fetches data and runs in the background" />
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
