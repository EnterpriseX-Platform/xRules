'use client';
import { LifecycleBar, stageOf } from '@/components/ui/Lifecycle';
import Link from 'next/link';
import { useListRemove } from '@/lib/listRemove';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api , downloadFile, tenantApi } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, Input, TextArea, Panel, Notice, Tabs, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { TraceView } from '@/components/pipeline/TraceView';
import { usePerms } from '@/lib/perms';
import { useRouter } from 'next/navigation';
import { AddressFields, addressErrors, callUrl, UrlCopy, type ApiAddress } from '@/components/pipeline/ApiAddress';

const METHOD_TONE: Record<string, any> = { GET: 'blue', POST: 'green', PUT: 'orange', PATCH: 'orange', DELETE: 'red' };

export default function SpecPage() {
  const perms = usePerms();
  const { projectId, specId } = useParams<{ projectId: string; specId: string }>();
  const qc = useQueryClient();
  const [tab, setTab] = useState('Operations');
  // "API from a topic" could not publish (e.g. approval needed): say why it is still a draft
  const notLive = useSearchParams().get('not_live');
  const { data: s } = useQuery({ queryKey: ['spec', specId], queryFn: () => api.get<any>(`/platform/specs/${specId}`) });
  const { data: tenant } = useQuery<any>({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const refresh = () => qc.invalidateQueries({ queryKey: ['spec', specId] });
  const publish = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/specs/${specId}/publish`, {}), onSuccess: refresh });
  const submit = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/reviews', { targetType: 'api_spec', targetId: specId }), onSuccess: refresh });
  const router = useRouter();
  const [addrOpen, setAddrOpen] = useState(false);
  const [addr, setAddr] = useState<ApiAddress>({ name: '', basePath: '', version: '1', operationPath: '' });
  const [moved, setMoved] = useState<string | null>(null);
  const oneOp = s?.operations?.length === 1 ? s.operations[0] : null;
  const openAddr = () => { setAddr({ name: s.name, basePath: s.basePath, version: String(s.version), operationPath: oneOp ? oneOp.path.replace(/^\//, '') : '' }); setAddrOpen(true); };
  const live = s && (s.status === 'published' || s.revision > 1);
  const addrChanged = s && (addr.basePath !== s.basePath || addr.version !== String(s.version) || (oneOp && '/' + addr.operationPath.replace(/^\/+/, '') !== oneOp.path));
  const saveAddr = useMutation({ meta: { silent: true },
    mutationFn: () => api.put<any>(`/platform/specs/${specId}`, { name: addr.name.trim(), basePath: addr.basePath, version: Number(addr.version), ...(oneOp ? { operationPath: addr.operationPath, operationId: oneOp.id } : {}) }),
    onSuccess: (r: any) => { setAddrOpen(false); if (r.newVersionOf) { setMoved(`v${s.version} at ${s.url} keeps working until it is retired.`); router.push(`/p/${projectId}/apis/${r.id}`); } else refresh(); } });
  if (!s) return <div className="page-pad" />;
  return (
    <div className="page-pad">
      <PageHead title={s.name} lifecycle={<LifecycleBar stage={stageOf({ status: s.status, pendingReview: s.reviewState === 'PENDING', approved: s.reviewState === 'APPROVED' })} waitingOn={s.reviewState === 'PENDING' ? 'approver' : undefined} />} sub={<><span className="font-mono">{callUrl(s.url)}</span> · {s.status === 'published' ? `live rev ${s.revision - 1}` : 'draft'}{s.reviewState !== 'NONE' && ` · review: ${s.reviewState.toLowerCase()}`}</>}
        actions={<>
          {perms.integrate && <Btn kind="ghost" onClick={openAddr}>Rename or move</Btn>}
          {s.reviewState === 'PENDING' ? null : s.reviewState === 'APPROVED' || tenant?.requireApproval === false
            ? <Btn onClick={() => publish.mutate()} disabled={publish.isPending}>Publish</Btn>
            : <Btn onClick={() => submit.mutate()} disabled={submit.isPending}>Submit for review</Btn>}
        </>} />
      {(publish.error || submit.error) && <div className="mb-4"><Notice kind="error">{String(((publish.error || submit.error) as any).message)}</Notice></div>}
      {notLive && s.status !== 'published' && !publish.isSuccess && <div className="mb-4"><Notice kind="info">Saved as a draft, not live yet: {notLive}</Notice></div>}
      {publish.isSuccess && <div className="mb-4"><Notice kind="success">Live at {callUrl(s.url)}</Notice></div>}
      <div className="mb-6"><UrlCopy url={callUrl(s.url)} /></div>
      {moved && <div className="mb-4"><Notice kind="success">New version created as a draft. Submit it for review to publish it. {moved}</Notice></div>}
      {addrOpen && (
        <Modal title="Rename or move" onClose={() => setAddrOpen(false)} wide onSubmit={() => saveAddr.mutate()}
          submitLabel={saveAddr.isPending ? 'Saving…' : live && addrChanged ? 'Create new version' : 'Save'}
          submitDisabled={saveAddr.isPending || !!Object.keys(addressErrors(addr, !!oneOp)).length} error={saveAddr.error ? String((saveAddr.error as any).message) : null}>
          <AddressFields value={addr} onChange={setAddr} tenant={s.url.split('/')[1]} withOp={!!oneOp} />
          {live && addrChanged && <div className="mt-4 text-[14px]">This API is live. A changed address becomes version {addr.version} as a draft, published after approval; {s.url} keeps working.</div>}
        </Modal>
      )}
      <Tabs tabs={['Operations', 'Test', 'Docs']} value={tab} onChange={setTab} />
      {tab === 'Operations' && <Operations spec={s} projectId={projectId} onChange={refresh} />}
      {tab === 'Test' && <TryIt spec={s} />}
      {tab === 'Docs' && <Docs specId={specId} />}
    </div>
  );
}

function Operations({ spec, projectId, onChange }: any) {
  const [addOpen, setAddOpen] = useState(false);
  const [f, setF] = useState({ method: 'POST', path: '', summary: '', schema: '' });
  const add = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/specs/${spec.id}/operations`, { method: f.method, path: f.path, summary: f.summary, requestSchema: f.schema ? JSON.parse(f.schema) : undefined }), onSuccess: () => { setAddOpen(false); setF({ method: 'POST', path: '', summary: '', schema: '' }); onChange(); } });
  const del = useListRemove<any>({ queryKey: ['spec', spec.id], noun: 'operation', name: o => `${o.method} ${o.path}`, remove: o => api.del(`/platform/operations/${o.id}`) });
  return (
    <div className="space-y-4">
      <Table head={['Method', 'Path', 'Summary', 'Flow', '']} empty={!spec.operations?.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No operations yet</div> : null}>
        {(spec.operations || []).map((o: any) => (
          <tr key={o.id}>
            <Td><Tag tone={METHOD_TONE[o.method]}>{o.method}</Tag></Td>
            <Td mono>{o.path}</Td>
            <Td>{o.summary}</Td>
            <Td><Link className="text-[#0f62fe] hover:underline" href={projectId.startsWith('_') ? `/apis/${spec.id}/ops/${o.id}` : `/p/${projectId}/apis/${spec.id}/ops/${o.id}`}>Open flow</Link></Td>
            <Td><button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => del.request(o)}>Remove</button></Td>
          </tr>
        ))}
      </Table>
      {del.confirm}
      <div><Btn onClick={() => setAddOpen(true)}>Add operation</Btn></div>
      {addOpen && <Modal title="Add operation" onClose={() => setAddOpen(false)} wide onSubmit={() => add.mutate()} submitLabel="Add" submitDisabled={!f.path || add.isPending} error={add.error ? String((add.error as any).message) : null}>
        <div className="grid gap-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Method</div><Dropdown value={f.method} onChange={v => setF({ ...f, method: v })} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(m => ({ value: m, label: m }))} /></div>
          <Input id="op-path" label="Path (parameters like {productCode})" mono value={f.path} onChange={(v: string) => setF({ ...f, path: v })} placeholder="/list-price/{productCode}" />
          <Input id="op-sum" label="Summary" value={f.summary} onChange={(v: string) => setF({ ...f, summary: v })} />
        </div>
        <div className="mt-4"><TextArea id="op-schema" label="Body JSON Schema (optional)" rows={4} value={f.schema} onChange={(v: string) => setF({ ...f, schema: v })} /></div>
      </Modal>}
    </div>
  );
}

// a request body to start from, built from the operation's request schema (example, enum, default, type)
function exampleFrom(sc: any, depth = 0): any {
  if (!sc || depth > 6) return undefined;
  if (sc.example !== undefined) return sc.example;
  if (sc.default !== undefined) return sc.default;
  if (Array.isArray(sc.enum) && sc.enum.length) return sc.enum[0];
  const first = (sc.oneOf || sc.anyOf || [])[0]; if (first) return exampleFrom(first, depth + 1); // a gateway: the first product's request
  const t = Array.isArray(sc.type) ? sc.type[0] : sc.type;
  if (t === 'object' || sc.properties) return Object.fromEntries(Object.entries(sc.properties || {}).map(([k, v]) => [k, exampleFrom(v, depth + 1)]));
  if (t === 'array') { const i = exampleFrom(sc.items, depth + 1); return i === undefined ? [] : [i]; }
  if (t === 'number' || t === 'integer') return 0;
  if (t === 'boolean') return false;
  if (t === 'string') return '';
  return undefined;
}
const bodyFor = (op: any) => { const ex = exampleFrom(op?.requestSchema); return ex && typeof ex === 'object' ? JSON.stringify(ex, null, 2) : '{\n  \n}'; };

function TryIt({ spec }: any) {
  const ops = spec.operations || [];
  const [opId, setOpId] = useState<string>(ops[0]?.id || '');
  const op = ops.find((o: any) => o.id === opId);
  const params = op ? [...op.path.matchAll(/\{(\w+)\}/g)].map((m: any) => m[1]) : [];
  const [pv, setPv] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [body, setBody] = useState(() => bodyFor(ops[0]));
  useEffect(() => { setBody(bodyFor(ops.find((o: any) => o.id === opId))); }, [opId]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useMutation({ mutationFn: () => api.post<any>(`/platform/operations/${opId}/try`, { params: pv, query: Object.fromEntries(new URLSearchParams(query)), body: body.trim() ? JSON.parse(body) : {} }), meta: { silent: true } });
  return (
    <div className="grid gap-4 items-start lg:grid-cols-2">
      <Panel title="Request (runs against the latest draft)">
        <div className="space-y-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Operation</div><Dropdown value={opId} onChange={setOpId} options={ops.map((o: any) => ({ value: o.id, label: `${o.method} ${o.path}` }))} /></div>
          {params.map((p: string) => <Input key={p} id={`pp-${p}`} label={`{${p}}`} mono value={pv[p]} onChange={(v: string) => setPv({ ...pv, [p]: v })} />)}
          <Input id="try-q" label="Query string" mono value={query} onChange={setQuery} placeholder="year=2026" />
          {op?.method !== 'GET' && <TextArea id="try-body" label="Body (JSON)" rows={10} value={body} onChange={setBody} />}
          <Btn onClick={() => run.mutate()} disabled={!opId || run.isPending}>Send</Btn>
        </div>
      </Panel>
      <Panel title={run.data ? <span className="flex items-center gap-2"><Tag tone={run.data.status < 300 ? 'green' : 'red'}>{run.data.status}</Tag><span className="text-[14px] text-[#525252]">{run.data.ms} ms</span></span> : 'Response'}>
        {run.error && <Notice kind="error">{String((run.error as any).message)}</Notice>}
        {run.data && <>
          <pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-auto max-h-[320px]">{JSON.stringify(run.data.body, null, 2)}</pre>
          <div className="mt-4 text-[14px] font-semibold mb-2">Rule Trace</div>
          <TraceView steps={run.data.trace || []} />
        </>}
      </Panel>
    </div>
  );
}

function Docs({ specId }: { specId: string }) {
  const { data } = useQuery({ queryKey: ['openapi', specId], queryFn: () => fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'}/platform/specs/${specId}/openapi.json`, { headers: { Authorization: `Bearer ${localStorage.getItem('xrules_token') || ''}` } }).then(r => r.json()) });
  if (!data) return null;
  return (
    <div className="space-y-3">
      <div><button className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e0e0e0]" onClick={() => downloadFile(`/platform/specs/${specId}/openapi.json`, `openapi-${specId}.json`)}>Download OpenAPI 3</button></div>
      {Object.entries(data.paths || {}).flatMap(([p, ms]: any) => Object.entries(ms).map(([m, op]: any) => (
        <Panel key={`${m}${p}`} title={<span className="font-mono text-[14px]"><Tag tone={METHOD_TONE[m.toUpperCase()]}>{m.toUpperCase()}</Tag> {data.servers?.[0]?.url}{p}</span>}>
          <div className="text-[14px] mb-2">{op.summary}</div>
          {op.requestBody && <pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-auto">{JSON.stringify(op.requestBody.content['application/json'].schema, null, 2)}</pre>}
          <div className="text-[12px] text-[#525252] mt-2">Send header <span className="font-mono">X-API-Key</span> · Returns 400 if the body does not match the schema · 403 if the key has no access · 429 if the rate limit is exceeded</div>
        </Panel>
      )))}
      <pre className="bg-white p-4 text-[12px] font-mono overflow-auto max-h-[400px]">{JSON.stringify(data, null, 2)}</pre>
    </div>
  );
}
