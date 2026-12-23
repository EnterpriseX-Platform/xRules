'use client';
import { appLocale } from '@/lib/locale';
import { LifecycleBar, stageOf } from '@/components/ui/Lifecycle';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';
import { PageHead, Tag, Btn, Input, TextArea, Panel, Notice, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { TraceView } from '@/components/pipeline/TraceView';
import { useCan } from '@/lib/perms';
import { ReadOnly } from '@/components/rule/ReadOnly';
import { NoView, notYours } from '@/components/layout/NoView';
import { useRouter } from 'next/navigation';
import { OperationsTab, SpecTab, DocsTab, VersionsTab } from '@/components/api/ApiSpec';
import { AddressFields, addressErrors, callUrl, UrlCopy, type ApiAddress } from '@/components/pipeline/ApiAddress';

/** What the stage bar cannot say: which revision answers, and where a request for approval stands. */
const REVIEW: Record<string, string> = { PENDING: 'waiting for approval', APPROVED: 'approved, ready to publish', REJECTED: 'sent back' };

export default function SpecPage() {
  const { projectId, specId } = useParams<{ projectId: string; specId: string }>();
  const qc = useQueryClient();
  const [tab, setTab] = useState('Operations');
  // "API from a topic" could not publish (e.g. approval needed): say why it is still a draft
  const notLive = useSearchParams().get('not_live');
  const { data: s, error } = useQuery({ queryKey: ['spec', specId], queryFn: () => api.get<any>(`/platform/specs/${specId}`) });
  const can = useCan({ projectId: s?.projectId || projectId });
  const mayEdit = !!s && can('integration') && s.reviewState !== 'PENDING', maySubmit = !!s && can('integration', 'submit');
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
  const closed = notYours(error); if (closed) return <NoView says={closed} />;
  if (!s) return <div className="page-pad">{error && <Notice kind="error">Couldn't load the API: {(error as Error).message}</Notice>}</div>;
  return (
    <div className="page-pad">
      <PageHead title={s.name} lifecycle={<LifecycleBar stage={stageOf({ status: s.status, pendingReview: s.reviewState === 'PENDING', approved: s.reviewState === 'APPROVED' })} waitingOn={s.reviewState === 'PENDING' ? 'approver' : undefined} />}
        sub={[`Version ${s.version}`, s.status === 'published' ? `revision ${s.revision - 1} answers` : 'not live yet', REVIEW[String(s.reviewState)]].filter(Boolean).join(' · ')}
        more={[{ label: 'Rename or move', hidden: !mayEdit, onClick: openAddr }]}
        primary={s.reviewState === 'PENDING' || !maySubmit ? null : s.reviewState === 'APPROVED' || tenant?.requireApproval === false
          ? <Btn onClick={() => publish.mutate()} disabled={publish.isPending}>Publish</Btn>
          : <Btn onClick={() => submit.mutate()} disabled={submit.isPending}>Send for approval</Btn>}
        tabs={['Operations', 'Spec', 'Docs', 'Versions', 'Test']} tab={tab} onTab={setTab} />
      {(publish.error || submit.error) && <div className="mb-4"><Notice kind="error">{String(((publish.error || submit.error) as any).message)}</Notice></div>}
      {notLive && s.status !== 'published' && !publish.isSuccess && <div className="mb-4"><Notice kind="info">Saved as a draft, not live yet: {notLive}</Notice></div>}
      {publish.isSuccess && <div className="mb-4"><Notice kind="success">Live at {callUrl(s.url)}</Notice></div>}
      <div className="mb-6"><UrlCopy url={callUrl(s.url)} /></div>
      {moved && <div className="mb-4"><Notice kind="success">New version created as a draft. Submit it for approval to publish it. {moved}</Notice></div>}
      {addrOpen && (
        <Modal title="Rename or move" onClose={() => setAddrOpen(false)} onSubmit={() => saveAddr.mutate()}
          submitLabel={saveAddr.isPending ? 'Saving…' : live && addrChanged ? 'Create new version' : 'Save'}
          submitDisabled={saveAddr.isPending || !!Object.keys(addressErrors(addr, !!oneOp)).length} error={saveAddr.error ? String((saveAddr.error as any).message) : null}>
          <AddressFields value={addr} onChange={setAddr} tenant={s.url.split('/')[1]} withOp={!!oneOp} />
          {live && addrChanged && <div className="mt-4 text-[14px]">This API is live. A changed address becomes version {addr.version} as a draft, published after approval; {s.url} keeps working.</div>}
        </Modal>
      )}
      {s.sunsetAt && <div className="mb-4"><Notice kind="warning">This version is being retired. It answers until {new Date(s.sunsetAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}; callers should move to the newer version</Notice></div>}
      {tab === 'Operations' && <ReadOnly when={!mayEdit}><OperationsTab specId={specId} projectId={projectId} /></ReadOnly>}
      {tab === 'Spec' && <SpecTab specId={specId} />}
      {tab === 'Docs' && <DocsTab specId={specId} />}
      {tab === 'Versions' && <VersionsTab specId={specId} projectId={projectId} />}
      {tab === 'Test' && <TryIt spec={s} />}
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
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Request">
        <div className="space-y-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Operation</div><Dropdown value={opId} onChange={setOpId} options={ops.map((o: any) => ({ value: o.id, label: `${o.method} ${o.path}` }))} /></div>
          {params.map((p: string) => <Input key={p} id={`pp-${p}`} label={`{${p}}`} mono value={pv[p]} onChange={(v: string) => setPv({ ...pv, [p]: v })} />)}
          <Input id="try-q" label="Query string" mono value={query} onChange={setQuery} placeholder="year=2026" />
          {op?.method !== 'GET' && <TextArea id="try-body" label="Body (JSON)" rows={10} value={body} onChange={setBody} />}
          <Btn kind="tertiary" onClick={() => run.mutate()} disabled={!opId || run.isPending}>Send</Btn>
        </div>
      </Panel>
      <Panel title={run.data ? <span className="flex items-center gap-2"><Tag tone={run.data.status < 300 ? 'green' : 'red'}>{run.data.status}</Tag><span className="text-[14px] text-[#525252]">{run.data.ms} ms</span></span> : 'Response'}>
        {run.error && <Notice kind="error">{String((run.error as any).message)}</Notice>}
        {run.data && <>
          <div className="mb-3"><Notice kind="info">{run.data.published ? 'The published version answered, not the draft.' : 'The latest draft answered.'}</Notice></div>
          <pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-auto max-h-[320px]">{JSON.stringify(run.data.body, null, 2)}</pre>
          {run.data.trace && <>
            <div className="mt-4 text-[14px] font-semibold mb-2">What each step did</div>
            <TraceView steps={run.data.trace} />
          </>}
        </>}
      </Panel>
    </div>
  );
}
