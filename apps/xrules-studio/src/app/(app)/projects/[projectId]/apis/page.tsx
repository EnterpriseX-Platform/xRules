'use client';
import { MidText, CopyButton } from '@/components/ui/frame';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { callUrl } from '@/components/pipeline/ApiAddress';
import { lastTopic } from '@/lib/carry';
import Link from 'next/link';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, Notice, Modal } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { AddressFields, addressErrors, slugOf, type ApiAddress } from '@/components/pipeline/ApiAddress';

export default function ApisPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayEdit = useCan({ projectId })('integration');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', basePath: '', version: '1', description: '' });
  const { data: specs = [], isFetched: specsFetched } = useQuery({ queryKey: ['specs', projectId], queryFn: () => api.get<any[]>(`/platform/specs?project_id=${projectId}`) });
  const { data: traffic } = useQuery({ queryKey: ['traffic', projectId, 24], queryFn: () => api.get<any>(`/platform/monitor/traffic?project_id=${projectId}&hours=24`) });
  const callsBySpec: Record<string, number> = {};
  for (const o of traffic?.operations || []) callsBySpec[`${o.basePath}/v${o.version}`] = (callsBySpec[`${o.basePath}/v${o.version}`] || 0) + o.calls;
  const apisCols = [{ header: 'API', serverKey: 'name' }, { header: 'Path', serverKey: 'basePath' }, { header: 'Status', serverKey: 'status' }];
  const apisParams = useListParams('apis', apisCols);
  const { data: apisPage } = useQuery({ queryKey: ['apis-page', projectId, apisParams], queryFn: () => api.get<any>(`/platform/specs?project_id=${projectId}&${apisParams}`), placeholderData: (p: any) => p });
  const [choose, setChoose] = useState(false);
  const [topicOpen, setTopicOpen] = useState(false); const [topicId, setTopicId] = useState(''); const [via, setVia] = useState<'gateway' | 'own'>('gateway');
  const [addr, setAddr] = useState<ApiAddress>({ name: '', basePath: '', version: '1', operationPath: 'decide' });
  const { data: topics = [] } = useQuery(namesOf('topic', projectId, topicOpen));
  const pickTopic = (id: string) => { setTopicId(id); const t = (topics as any[]).find(x => x.id === id); if (t) setAddr({ name: `${t.name} decision API`, basePath: slugOf(t.name), version: '1', operationPath: 'decide' }); };
  const tenant = (specs[0]?.url || '').split('/')[2] || '';
  const taken = specs.some((x: any) => x.basePath === addr.basePath && String(x.version) === addr.version) ? `/${addr.basePath}/v${addr.version} is already used` : null;
  const addrOk = !!topicId && (via === 'gateway' || (!Object.keys(addressErrors(addr)).length && !taken));
  const fromTopic = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/topics/${topicId}/api`, via === 'gateway' ? { mode: 'gateway' } : { mode: 'own', name: addr.name.trim(), basePath: addr.basePath, version: Number(addr.version), operationPath: addr.operationPath || 'decide' }), onSuccess: r => router.push(`/p/${projectId}/apis/${r.spec.id}${r.publishError ? `?not_live=${encodeURIComponent(String(r.publishError).slice(0, 200))}` : ''}`) });
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/specs', { projectId, name: f.name, basePath: f.basePath || undefined, version: Number(f.version) || 1, description: f.description }), onSuccess: s => router.push(`/p/${projectId}/apis/${s.id}`) });
  return (
    <div className="page-pad">
      <PageHead title="Decision APIs" sub={specsFetched ? `${specs.length} API${specs.length === 1 ? '' : 's'}` : undefined} primary={mayEdit && <Btn onClick={() => setChoose(true)}>New API</Btn>} />
      {choose && <Modal title="New API" onClose={() => setChoose(false)}>
        <div className="tiles">
          <button type="button" className="text-left bg-white px-4 py-3 hover:bg-[#e8e8e8]" onClick={() => { setChoose(false); setTopicOpen(true); const lt = lastTopic(projectId); if (lt && !topicId) setTopicId(lt); }}><div className="text-[14px] text-[#161616]">From a product</div><div className="text-[13px] text-[#525252]">Publishes a product's decision as an API</div></button>
          <button type="button" className="text-left bg-white px-4 py-3 hover:bg-[#e8e8e8]" onClick={() => { setChoose(false); setOpen(true); }}><div className="text-[14px] text-[#161616]">Blank</div><div className="text-[13px] text-[#525252]">An empty API you add operations to</div></button>
        </div>
      </Modal>}
      {topicOpen && (
        <Modal title="API from a product" onClose={() => setTopicOpen(false)} onSubmit={() => fromTopic.mutate()} submitLabel={via === 'gateway' ? 'Add and publish' : 'Create and publish'} wide submitDisabled={!addrOk || fromTopic.isPending} error={fromTopic.error ? String((fromTopic.error as any).message) : null}>
          <div className="grid gap-4">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div>{(topics as any[]).length ? <Dropdown value={topicId} onChange={pickTopic} options={(topics as any[]).map((t: any) => ({ value: t.id, label: t.name, hint: t.product || undefined }))} /> : <div className="text-[14px] text-[#525252]">No products in this project yet · <Link href={`/p/${projectId}/topics`}>Products</Link></div>}</div>
            {topicId && <div><div className="text-[12px] text-[#525252] mb-1.5">API</div><Dropdown value={via} onChange={v => setVia(v as any)} options={[{ value: 'gateway', label: 'Add to the Decision gateway', hint: 'one endpoint for every product' }, { value: 'own', label: 'An API of its own' }]} /></div>}
            {topicId && via === 'own' && <AddressFields value={addr} onChange={setAddr} tenant={tenant} taken={taken} />}
          </div>
        </Modal>
      )}
      {open && (
        <Modal title="New API" onClose={() => setOpen(false)} wide onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create'} submitDisabled={!f.name || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Input id="sp-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="NEB Pre-screening API" />
            <Input id="sp-base" label="Name in the address" mono value={f.basePath} onChange={(v: string) => setF({ ...f, basePath: v })} placeholder="loan-approval" />
            <Input id="sp-ver" label="Major version" mono value={f.version} onChange={(v: string) => setF({ ...f, version: v })} />
            <Input id="sp-desc" label="Summary" value={f.description} onChange={(v: string) => setF({ ...f, description: v })} />
          </div>
        </Modal>
      )}
      <GroupedList listKey="apis" tagKind="api" groupDefault="project" isLoading={!apisPage} server={{ total: apisPage?.total ?? 0, distinct: distinctFrom(`/platform/specs?project_id=${projectId}&${apisParams}`) }}
        rows={((apisPage?.items || []) as any[]).map(s => ({ ...s, product: s.topic?.name || null, project: s.project?.name || null, owner: s.createdBy?.email || null }))}
        emptyText="No APIs yet"
        hrefFor={(s) => `/p/${projectId}/apis/${s.id}`}
        columns={[
          { header: 'API', serverKey: 'name', minWidth: 230, value: (s: any) => s.name, cell: (s: any) => <><div className="font-semibold truncate" title={s.name}>{s.name}</div>{s.description && <div className="text-[12px] text-[#525252] truncate" title={s.description}>{s.description}</div>}</> },
          { header: 'Path', priority: 1, width: '272px', cell: (s: any) => { const u = callUrl(s.url); let path = u; try { path = new URL(u).pathname; } catch {} return <span className="inline-flex items-center max-w-full"><MidText text={path} max={24} className="font-mono text-[13px] truncate" /><CopyButton value={u} /></span>; } },
          { header: 'Version', priority: 5, width: '110px', cell: (s: any) => <span className="font-mono text-[13px]">v{s.version}{s.sunsetAt ? ' · deprecated' : ''}</span> },
          { header: 'Operations', priority: 4, width: '120px', cell: (s: any) => <span className="font-mono text-[13px]">{(s.operations || []).length}</span>, align: 'right' },
          { header: 'Owner team', priority: 6, width: '140px', cell: (s: any) => s.ownerTeam || '—' },
          { header: 'Status', priority: 2, serverKey: 'status', width: '170px', value: (s: any) => s.status, cell: (s: any) => <>{s.status === 'published' ? <Tag tone="green">Live · rev {s.revision - 1}</Tag> : <Tag>Draft</Tag>}{s.reviewState === 'PENDING' && <span className="ml-1"><Tag tone="orange">In review</Tag></span>}</> },
          { header: 'Calls today', priority: 3, width: '120px', cell: (s: any) => <span className="font-mono text-[13px]">{(callsBySpec[`${s.basePath}/v${s.version}`] || 0).toLocaleString()}</span>, align: 'right' },
        ]}
      />
    </div>
  );
}
