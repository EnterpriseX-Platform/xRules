'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
// Releases: immutable snapshots of the whole configuration. Compare any two, see what is live per environment,
// promote to the next environment, export one, or ask to roll back to one (an approver agrees; that makes a new release).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile, releasesApi, environmentsApi, tenantApi } from '@/lib/api';
import { OverflowMenu, Status, PassCount } from '@/components/ui/frame';
import { PageHead, Table, Td, Btn, Input, Modal, Tabs, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { usePerms, useCan, useEnvironment } from '@/lib/perms';
import { KeptLive } from '@/components/pipeline/KeptLive';

const KIND_LABEL: Record<string, string> = { words: 'Words', valueSets: 'Value sets', reasonCodes: 'Reason codes', productSettings: 'Settings', topics: 'Topics', rules: 'Rules', flows: 'Flows', apis: 'APIs', testCases: 'Test cases', connections: 'Connections' };
const ONE: Record<string, string> = { topics: 'topic', rules: 'rule', flows: 'flow', apis: 'API', testCases: 'test case' };
const many = (n: number, k: string) => `${n} ${n === 1 ? ONE[k] : k === 'apis' ? 'APIs' : KIND_LABEL[k].toLowerCase()}`;
const contents = (r: any) => r.manifest?.counts
  ? ['topics', 'rules', 'flows', 'apis', 'testCases'].filter(k => r.manifest.counts[k]).map(k => many(r.manifest.counts[k], k)).join(' · ')
  : `${many(r.manifest?.rules?.length ?? 0, 'rules')} · ${many(r.manifest?.flows?.length ?? 0, 'flows')} · versions only`;
// ids in a description mean nothing to a reader: drop them
const readable = (t: string) => t.replace(/\s*\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '').replace(/\s*\bc[a-z0-9]{24}\b/g, '').trim();

export default function ReleasesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const perms = usePerms(); const can = useCan({ projectId });
  const env = useEnvironment();
  const { data: rows = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => releasesApi.list(projectId) });
  const { data: envs = [] } = useQuery({ queryKey: ['environments', projectId], queryFn: () => environmentsApi.list(projectId) });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [rollback, setRollback] = useState<any>(null);
  const [kept, setKept] = useState<any[]>([]);
  const [to, setTo] = useState('');
  const [cmp, setCmp] = useState<{ from?: string; to?: string }>({});
  const [msg, setMsg] = useState<string | null>(null); const [msgTone, setMsgTone] = useState<'pass' | 'attn'>('pass');
  const [undo, setUndo] = useState<{ id: string; name: string; from?: string; at: string } | null>(null);
  const revoke = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post<any>(`/releases/${r.id}/revoke`, {}),
    onSuccess: (out: any, r: any) => { setUndo({ id: r.id, name: r.name, from: out?.revokedFrom, at: new Date().toISOString() }); setMsg(null); inv(); },
    onError: (e: any) => setMsg(e.message) });
  const restore = useMutation({ meta: { silent: true }, mutationFn: (u: { id: string; from?: string }) => api.post<any>(`/releases/${u.id}/restore`, { to: u.from }),
    onSuccess: () => { setUndo(null); inv(); }, onError: (e: any) => setMsg(e.message) });
  const inv = () => { qc.invalidateQueries({ queryKey: ['releases', projectId] }); qc.invalidateQueries({ queryKey: ['environments', projectId] }); };

  const create = useMutation({ meta: { silent: true }, mutationFn: () => releasesApi.create({ projectId, name: name.trim() }), onSuccess: () => { setCreating(false); setName(''); inv(); } });
  const askRollback = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/ops/rollback', { releaseId: rollback.id, note }), onSuccess: (r: any) => { setKept(r?.keptLive || r?.snapshot?.keptLive || []); setMsg(`Rollback to ${rollback.name} is waiting for approval`); setRollback(null); setNote(''); qc.invalidateQueries({ queryKey: ['reviews'] }); } });
  const doPromote = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/promote', { releaseId: pRel, to }), onSuccess: (r: any) => { setMsg(`${r.release} is live in ${r.environment} · ${r.tests.passed} of ${r.tests.total} tests pass${r.tests.total > r.tests.passed ? ` · ${r.tests.total - r.tests.passed} failing` : ''}`); setMsgTone(r.tests.total > r.tests.passed ? 'attn' : 'pass'); setPStep(0); inv(); } });
  const { data: diff, error: diffErr } = useQuery({ queryKey: ['release-compare', cmp.from, cmp.to], enabled: !!cmp.from && !!cmp.to && cmp.from !== cmp.to, queryFn: () => api.get<any>(`/platform/ops/compare?from=${cmp.from}&to=${cmp.to}`) });

  const liveIn = (id: string) => (envs as any[]).filter(e => e.releaseId === id).map(e => e.name).join(', ');
  const opts = (rows as any[]).map(r => ({ value: r.id, label: r.name }));
  // release, promote and roll back follow the release right (people in no team: organization administrators)
  const mayRelease = can('release', 'release'); const canRelease = !env.production && mayRelease;
  // only environments this project has, in lane order (QA, UAT, PROD, then the rest)
  const { data: tenant } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  const LANES_ALL: string[] = (((tenant as any)?.promotionPathByProject?.[projectId] || (tenant as any)?.promotionPath || []) as any[]).map((x: any) => String(x.name).toUpperCase());
  const rank = (n: string) => { const i = LANES_ALL.indexOf(String(n).toUpperCase()); return i < 0 ? 99 : i; };
  // promotion path editor (admins): stages in order with their rules; for the organization or just this project
  const [pathEdit, setPathEdit] = useState<null | { scope: 'tenant' | 'project'; stages: any[] }>(null);
  const openPath = () => { const cur = ((tenant as any)?.promotionPathByProject?.[projectId] || (tenant as any)?.promotionPath || []) as any[];
    setPathEdit({ scope: (tenant as any)?.promotionPathByProject?.[projectId] ? 'project' : 'tenant', stages: cur.length ? cur.map(x => ({ ...x })) : [{ name: 'QA', gateTests: true }, { name: 'UAT', gateTests: true, approval: true }, { name: 'PROD', gateTests: true, approval: true }] }); };
  const savePath = useMutation({ meta: { silent: true }, mutationFn: () => api.put('/tenant/promotion-path', { stages: pathEdit!.stages, ...(pathEdit!.scope === 'project' ? { projectId } : {}) }), onSuccess: () => { setPathEdit(null); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  const nextEnvs = [...(envs as any[])].sort((a, b) => rank(a.name) - rank(b.name)).map((e: any) => ({ value: String(e.name).toUpperCase(), label: e.name }));

  const [promoting, setPromoting] = useState(false);
  const relCols = [{ header: 'Release', serverKey: 'name' }, { header: 'Made', serverKey: 'createdAt', type: 'date' }];
  const relParams = useListParams('releases', relCols);
  const { data: relPage } = useQuery({ queryKey: ['releases-page', projectId, relParams], queryFn: () => api.get<any>(`/releases?project_id=${projectId}&${relParams}`), placeholderData: (p: any) => p });
  const { data: projRules = [] } = useQuery({ queryKey: ['rules', projectId], queryFn: () => api.get<any[]>(`/rules?project_id=${projectId}`) });
  const { data: projFlows = [] } = useQuery({ queryKey: ['flows', projectId], queryFn: () => api.get<any[]>(`/flows?project_id=${projectId}`) });
  const { data: projCases = [] } = useQuery({ queryKey: ['project-cases', projectId], queryFn: () => api.get<any[]>(`/platform/tests?project_id=${projectId}`) });
  const { data: reviews = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`) });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const [pick, setPick] = useState<string | null>(null);
  const sel = (rows as any[]).find(r => r.id === pick) || null;
  // promote in order: 1 release → 2 tests → 3 approval → 4 promote
  const [pStep, setPStep] = useState(0);
  const [pRel, setPRel] = useState<string | undefined>();
  // default: the first environment that does not run the picked release yet
  useEffect(() => {
    if (!nextEnvs.length) return;
    if (nextEnvs.some(o => o.value === to) && !(envs as any[]).some((e: any) => String(e.name).toUpperCase() === to && e.release?.id === pRel)) return;
    const first = [...(envs as any[])].sort((a, b) => rank(a.name) - rank(b.name)).find((e: any) => e.release?.id !== pRel);
    setTo(first ? String(first.name).toUpperCase() : nextEnvs[0].value);
  }, [envs, pRel]);
  const pr = (rows as any[]).find(r => r.id === pRel);
  const testRun = useMutation({ meta: { silent: true }, mutationFn: async () => { try { return await api.post<any>('/platform/ops/test', { projectId, failOn: 'regressions' }); } catch (e: any) { return { ok: false, error: e.message }; } } });
  const prevEnv = LANES_ALL[LANES_ALL.indexOf(to) - 1];
  const prevOk = !prevEnv || !(envs as any[]).some(e => String(e.slug || e.name).toUpperCase() === prevEnv) || (envs as any[]).some(e => String(e.slug || e.name).toUpperCase() === prevEnv && e.releaseId === pRel);
  const tests: any = testRun.data;
  const STEPS = ['Release', 'Tests', 'Approval', 'Promote'];
  const doneTo = [!!pRel, !!tests && tests.ok !== false, prevOk && canRelease, false];
  const act = 'h-10 px-4 text-[14px] border border-[#8d8d8d] text-[#161616] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d] disabled:border-[#c6c6c6] disabled:hover:bg-transparent';
  const primary = 'h-10 px-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:bg-[#c6c6c6]';

  // ---- Release Center: pipeline (QA → UAT → PROD), what is ready to release, history
  // the promotion path is configuration (this project's own, else the organization's); nothing is assumed
  const stages: any[] = (tenant as any)?.promotionPathByProject?.[projectId] || (tenant as any)?.promotionPath || [];
  const LANES = stages.map(s => String(s.name).toUpperCase());
  const stageName = (lane: string) => stages.find(s => String(s.name).toUpperCase() === lane)?.name || lane;
  const envOf = (lane: string) => (envs as any[]).find(e => String(e.slug || e.name).toUpperCase() === lane || String(e.name).toUpperCase() === lane);
  const relName = (id?: string | null) => (rows as any[]).find(r => r.id === id)?.name;
  const byId = (members as any[]).reduce((m: any, x: any) => (m[x.userId] = x.email, m), {} as Record<string, string>);
  const latest = (rows as any[]).find(r => r.status !== 'revoked');
  const inLatest = new Map<string, number>(((latest?.manifest?.rules || []) as any[]).map((x: any) => [x.ruleId, x.version]));
  const flowInLatest = new Map<string, number>(((latest?.manifest?.flows || []) as any[]).map((x: any) => [x.flowId, x.version]));
  const caseBy = (id: string) => (projCases as any[]).filter(c => c.targetId === id || c.ruleId === id);
  const items = [
    ...(projRules as any[]).map(r => ({ id: r.id, kind: 'Rule', name: r.name, href: `/p/${projectId}/rules/${r.id}`, changed: !latest || inLatest.get(r.id) !== r.version, approved: r.status === 'published' || r.reviewState === 'APPROVED', waiting: r.reviewState === 'PENDING', cases: caseBy(r.id) })),
    ...(projFlows as any[]).filter(f => String(f.kind || '').toUpperCase() !== 'INTEGRATION').map(f => ({ id: f.id, kind: 'Flow', name: f.name, href: `/p/${projectId}/flows/${f.id}`, changed: !latest || flowInLatest.get(f.id) !== f.version, approved: String(f.status).toLowerCase() === 'published' || f.reviewState === 'APPROVED', waiting: f.reviewState === 'PENDING', cases: caseBy(f.id) })),
  ];
  const changedItems = items.filter(i => i.changed);
  const readyN = changedItems.filter(i => i.approved).length;
  // the newest request of the item, waiting or already approved, says whether Validation signed it off
  const signedOff = (id: string) => !!(reviews as any[]).filter(r => r.targetId === id && ['PENDING', 'APPROVED'].includes(r.status)).sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))[0]?.signedOffAt;
  const openPromote = (rel: string | undefined, lane: string) => { setPRel(rel); setTo(lane); setPStep(0); testRun.reset(); doPromote.reset(); setPromoting(true); };
  const box = 'bg-white border border-[#e0e0e0]';

  return (
    <div className="page-pad max-w-[1280px]">
      <PageHead title="Releases" primary={canRelease ? <Btn onClick={() => { setName(new Date().toLocaleDateString('en-CA')); setCreating(true); }}>{readyN ? `Create release from ${readyN} approved change${readyN === 1 ? '' : 's'}` : 'New release'}</Btn> : undefined} />
      {msg && <div className={`mb-3 text-[14px] ${msgTone === 'attn' ? 'text-[#8a3800]' : 'text-[#198038]'}`}>{msg}</div>}
      {kept.length > 0 && <div className="mb-6"><KeptLive items={kept} /></div>}
      {undo && <div className="mb-3 text-[14px] text-[#161616]">Revoked {undo.name} · {fmtTime(undo.at)} · <button type="button" className="underline" disabled={restore.isPending} onClick={() => restore.mutate(undo)}>Undo</button></div>}

      <div className="flex items-baseline gap-3 mb-2"><h2 className="text-[16px] text-[#161616] flex-1">Where each release is</h2>{perms.admin && stages.length > 0 && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => openPath()}>Edit promotion path</button>}</div>
      {!stages.length ? <div className={`${box} mb-8 px-4 py-6 flex flex-wrap items-center gap-4`}><span className="flex-1 text-[14px] text-[#161616]">Set up your promotion path: the stages a release goes through, in order.</span>{perms.admin ? <Btn kind="tertiary" onClick={() => openPath()}>Set up promotion path</Btn> : <span className="text-[13px] text-[#525252]">An admin sets it up</span>}</div> : (
      <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] mb-8" style={{ gridTemplateColumns: `repeat(${Math.min(LANES.length, 4)}, minmax(0, 1fr))` }}>
        {LANES.map((lane, i) => { const e = envOf(lane); const next = LANES[i + 1]; const nextEnv = next ? envOf(next) : null;
          const older = e?.releaseId ? (rows as any[]).filter(r => r.status !== 'revoked' && new Date(r.createdAt) < new Date((rows as any[]).find(x => x.id === e.releaseId)?.createdAt || 0))[0] : null;
          return (
          <div key={lane} className="bg-white p-4 min-h-[150px] flex flex-col">
            <div className="text-[12px] text-[#525252]">{i + 1} · {stageName(lane)}{stages[i]?.approval ? ' · approval' : ''}{stages[i]?.gateTests === false ? '' : ' · tests gate'}</div>
            {!e ? <>
              <div className="mt-2 text-[14px] text-[#525252] flex-1">Nothing released here yet</div>
              {canRelease && <button type="button" className="self-start h-8 px-3 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white" onClick={() => environmentsApi.create({ projectId, name: stageName(lane) }).then(inv)}>Add {stageName(lane)} environment</button>}
            </> : <>
              <div className="mt-2 text-[16px] text-[#161616]">{relName(e.releaseId) || 'Nothing released'}</div>
              {e.releaseId && <div className="text-[13px] text-[#525252]">live since {fmtTime(e.updatedAt)}</div>}
              <div className="flex-1" />
              <div className="flex flex-wrap gap-2 mt-3">
                {canRelease && i === 0 && latest && e.releaseId !== latest.id && <button type="button" className="h-8 px-3 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white text-left" onClick={() => openPromote(latest.id, lane)}>Promote {latest.name} here</button>}
                {canRelease && nextEnv && e.releaseId && nextEnv.releaseId !== e.releaseId && <button type="button" className="h-8 px-3 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white text-left" onClick={() => openPromote(e.releaseId, next!)}>Promote to {stageName(next!)}</button>}
                {mayRelease && older?.manifest?.full && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setRollback(older); askRollback.reset(); }}>Roll back to {older.name}</button>}
              </div>
            </>}
          </div>); })}
      </div>)}

      <div className="flex items-baseline gap-3 mb-2"><h2 className="text-[16px] text-[#161616]">Ready to release</h2><span className="text-[13px] text-[#525252]">{latest ? `changes since ${latest.name}` : 'nothing released yet'}</span></div>
      <div className={`${box} mb-8`}>
        {!changedItems.length ? <div className="px-4 py-5 text-[14px] text-[#525252]">{items.length ? `Nothing has changed since ${latest?.name || 'the last release'}` : 'No rules or flows in this project yet'}</div> : (
          <table className="w-full text-[14px] table-fixed">
            <thead><tr className="bg-[#e0e0e0] text-left"><th className="h-10 px-4 font-semibold">Item</th><th className="px-4 font-semibold w-[120px]">Approved</th><th className="px-4 font-semibold w-[200px]">Tests</th><th className="px-4 font-semibold w-[140px]">Signed off</th></tr></thead>
            <tbody>{changedItems.filter(it => it.approved).map(it => { const pass = it.cases.filter((c: any) => c.lastStatus === 'PASS').length; return (
              <tr key={it.id} className="border-t border-[#e0e0e0]">
                <td className="h-11 px-4 truncate"><Link href={it.href}>{it.name}</Link> <span className="text-[12px] text-[#6f6f6f]">{it.kind}</span></td>
                <td className="px-4">{it.approved ? <Status tone="pass">Approved</Status> : it.waiting ? <Status tone="attn">Waiting</Status> : <Status tone="draft">Draft</Status>}</td>
                <td className="px-4">{it.cases.length ? <PassCount pass={pass} total={it.cases.length} /> : <span className="text-[#6f6f6f]">No cases</span>}</td>
                <td className="px-4">{signedOff(it.id) ? <Status tone="pass">Signed off</Status> : <span className="text-[#6f6f6f]">—</span>}</td>
              </tr>); })}</tbody>
          </table>)}
        {changedItems.some(it => !it.approved) && <details className="border-t border-[#e0e0e0]"><summary className="h-10 px-4 flex items-center cursor-pointer text-[14px]">Not ready · {changedItems.filter(it => !it.approved).length}</summary>
          <ul className="m-0 px-4 pb-3 list-none space-y-1 text-[14px]">{changedItems.filter(it => !it.approved).map(it => <li key={it.id} className="flex gap-3"><Link href={it.href} className="truncate">{it.name}</Link><span className="text-[#525252]">{it.waiting ? 'waiting for approval' : 'draft, not submitted'}</span></li>)}</ul></details>}
      </div>

      <h2 className="text-[16px] text-[#161616] mb-2">History</h2>
      <GroupedList listKey="releases" groupDefault="none" server={{ total: relPage?.total ?? 0, distinct: distinctFrom(`/releases?project_id=${projectId}&${relParams}`) }} isLoading={!relPage}
        rows={((relPage?.items || []) as any[]).map((r: any) => ({ ...r, owner: byId[r.createdById] || null, updatedAt: r.createdAt, status: r.status === 'revoked' ? 'Revoked' : liveIn(r.id) ? 'Live' : 'Made' }))}
        emptyText="No release yet. A release is a frozen copy of everything approved in this project."
        emptyCta={canRelease ? <Btn kind="tertiary" onClick={() => { setName(new Date().toLocaleDateString('en-CA')); setCreating(true); }}>Make the first release</Btn> : undefined}
        columns={[
          { header: 'Release', serverKey: 'name', value: (r: any) => r.name, cell: (r: any) => <><span className="font-semibold">{r.name}</span>{r.status === 'revoked' && <span className="ml-2"><Status tone="draft">Revoked</Status></span>}</> },
          { header: 'Contents', cell: (r: any) => { const idx = (rows as any[]).findIndex(x => x.id === r.id); const prev = (rows as any[])[idx + 1]; return <span title={contents(r)}>{contents(r)}{prev && <> · <button type="button" className="text-[#0f62fe] hover:underline" onClick={e => { e.stopPropagation(); setCmp({ from: prev.id, to: r.id }); }}>what changed</button></>}</span>; } },
          { header: 'Made', width: '24%', serverKey: 'createdAt', type: 'date', value: (r: any) => r.createdAt, cell: (r: any) => `${fmtTime(r.createdAt)}${r.owner ? ` · ${r.owner}` : ''}` },
          { header: 'Live in', width: '14%', cell: (r: any) => liveIn(r.id) || '—' },
        ]}
        rowActions={(r: any) => [
          { label: 'Promote…', hidden: !canRelease || r.status === 'revoked' || !(envs as any[]).length, onClick: () => openPromote(r.id, nextEnvs[0]?.value || '') },
          { label: 'Export', hidden: !r.manifest?.full, onClick: () => { downloadFile(`/platform/ops/export?release_id=${r.id}&format=zip`, `${r.name}.zip`).catch(e => setMsg(e.message)); } },
          { label: 'Roll back to this', hidden: !mayRelease || !r.manifest?.full, onClick: () => { setRollback(r); askRollback.reset(); } },
          { label: 'Revoke', danger: true, hidden: !canRelease || r.status === 'revoked' || !!liveIn(r.id), onClick: () => revoke.mutate(r) },
        ]} />

      {cmp.from && cmp.to && (
        <div className={`${box} p-4 mt-4`}>
          <div className="flex items-center mb-2"><h3 className="m-0 flex-1 text-[14px] font-semibold">{relName(cmp.from)} → {relName(cmp.to)}</h3><button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setCmp({})}>Close</button></div>
          {diffErr && <div className="text-[14px] text-[#da1e28]">{String((diffErr as any).message)}</div>}
          {diff && (diff.changes.length === 0 ? <div className="text-[14px]">The same</div> : (
            <table className="w-full text-[14px] border-collapse">
              <thead><tr className="bg-[#e0e0e0] text-[12px] font-semibold text-[#525252] text-left"><th className="px-4 h-10">What</th><th className="px-4">Name</th><th className="px-4">Change</th></tr></thead>
              <tbody>{diff.changes.map((c: any) => (
                <tr key={`${c.kind}:${c.key}`} className="border-b border-[#e0e0e0]"><td className="px-4 h-10">{KIND_LABEL[c.kind] || c.kind}</td><td className="px-4">{c.name || c.key}</td>
                  <td className="px-4">{c.change === 'changed' ? `Changed: ${(c.fields || []).join(', ')}` : c.change === 'added' ? 'Added' : 'Removed'}</td></tr>
              ))}</tbody>
            </table>
          ))}
        </div>
      )}

      {promoting && (
        <Modal title={`Promote ${pr?.name || ''} to ${stageName(to)}`} wide onClose={() => setPromoting(false)}>
          <ol className="flex m-0 p-0 list-none border-b border-[#e0e0e0] mb-4">
            {STEPS.map((t, i) => <li key={t}><button type="button" disabled={i > 0 && !doneTo.slice(0, i).every(Boolean)} onClick={() => setPStep(i)}
              className={`h-10 px-4 text-[14px] ${pStep === i ? 'border-b-2 border-[#0f62fe] text-[#161616] font-semibold' : 'text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6]'}`}>{i + 1} {t}</button></li>)}
          </ol>
          <div className="space-y-4 text-[14px]">
            {pStep === 0 && (<>
              <div><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown value={pRel} onChange={v => { setPRel(v); testRun.reset(); }} options={opts} /></div>
              <div><div className="text-[12px] text-[#525252] mb-1.5">To</div><Dropdown value={to} onChange={setTo} options={nextEnvs} /></div>
              {pr && <div className="text-[#525252]">{contents(pr)}{liveIn(pr.id) ? ` · live in ${liveIn(pr.id)}` : ''}</div>}
            </>)}
            {pStep === 1 && (<>
              <div>The project&apos;s test cases run; cases that passed before must still pass.</div>
              {tests && (tests.error ? <div className="text-[#da1e28]">{tests.error}</div> : <PassCount pass={tests.passed ?? 0} total={tests.total ?? 0} suffix="cases pass" />)}
              <button className={act} disabled={testRun.isPending} onClick={() => testRun.mutate()}>{testRun.isPending ? 'Running…' : tests ? 'Run again' : 'Run tests'}</button>
            </>)}
            {pStep === 2 && <div className={prevOk ? 'text-[#198038]' : 'text-[#da1e28]'}>{prevEnv ? (prevOk ? `${pr?.name} is live in ${prevEnv}` : `${pr?.name} is not live in ${prevEnv} yet: promote it there first`) : `${to} is the first environment`}</div>}
            {pStep === 3 && (<>
              <div>Put <b className="font-semibold">{pr?.name}</b> live in <b className="font-semibold">{stageName(to)}</b></div>
              {doPromote.error && <div className="text-[#da1e28]">{String((doPromote.error as any).message)}</div>}
              <button className={primary} disabled={doPromote.isPending || !pr} onClick={() => doPromote.mutate(undefined, { onSuccess: () => setPromoting(false) })}>{doPromote.isPending ? 'Promoting' : 'Promote'}</button>
            </>)}
            <div className="flex gap-2 pt-2 border-t border-[#e0e0e0]">
              <button className={act} disabled={pStep === 0} onClick={() => setPStep(s => s - 1)}>Back</button>
              {pStep < 3 && <button className={primary} disabled={!doneTo[pStep]} onClick={() => setPStep(s => s + 1)}>Next</button>}
            </div>
          </div>
        </Modal>
      )}
      {pathEdit && <Modal title="Promotion path" wide onClose={() => setPathEdit(null)} onSubmit={() => savePath.mutate()} submitLabel={savePath.isPending ? 'Saving' : 'Save path'} submitDisabled={savePath.isPending || !pathEdit.stages.some(x => String(x.name || '').trim())} error={savePath.error ? String((savePath.error as any).message) : null}>
        <div className="mb-3 w-[260px]"><div className="text-[12px] text-[#525252] mb-1.5">Applies to</div><Dropdown value={pathEdit.scope} onChange={v => setPathEdit({ ...pathEdit, scope: v as any })} options={[{ value: 'tenant', label: 'Every project' }, { value: 'project', label: 'This project only' }]} /></div>
        <table className="w-full text-[14px] table-fixed">
          <thead><tr className="bg-[#e0e0e0] text-left"><th className="w-10 px-2">#</th><th className="h-10 px-2 font-semibold">Stage</th><th className="px-2 font-semibold w-[110px]">Tests gate</th><th className="px-2 font-semibold w-[100px]">Approval</th><th className="px-2 font-semibold">Who may promote</th><th className="px-2 font-semibold">Freeze dates</th><th className="w-[120px]" /></tr></thead>
          <tbody>{pathEdit.stages.map((st, i) => { const set = (p: any) => setPathEdit({ ...pathEdit, stages: pathEdit.stages.map((x, j) => j === i ? { ...x, ...p } : x) });
            const move = (d: number) => { const a = [...pathEdit.stages]; const [x] = a.splice(i, 1); a.splice(i + d, 0, x); setPathEdit({ ...pathEdit, stages: a }); };
            const inp = 'w-full h-8 px-2 bg-[#f4f4f4] border-b border-[#8d8d8d] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]';
            return <tr key={i} className="border-t border-[#e0e0e0]">
              <td className="px-2 tabular-nums">{i + 1}</td>
              <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} name`} className={inp} value={st.name || ''} onChange={e => set({ name: e.target.value })} /></td>
              <td className="px-2"><input type="checkbox" aria-label={`Stage ${i + 1} tests gate`} checked={st.gateTests !== false} onChange={e => set({ gateTests: e.target.checked })} /></td>
              <td className="px-2"><input type="checkbox" aria-label={`Stage ${i + 1} approval`} checked={!!st.approval} onChange={e => set({ approval: e.target.checked })} /></td>
              <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} promoters`} placeholder="Ops / Release" className={inp} value={st.promoters || ''} onChange={e => set({ promoters: e.target.value })} /></td>
              <td className="px-2 py-1"><input aria-label={`Stage ${i + 1} freeze`} placeholder="2026-12-24, 2026-12-31" className={inp} value={st.freeze || ''} onChange={e => set({ freeze: e.target.value })} /></td>
              <td className="px-1 whitespace-nowrap"><button type="button" aria-label="Move up" disabled={!i} className="h-8 px-2 disabled:opacity-30 hover:bg-[#e8e8e8]" onClick={() => move(-1)}>↑</button><button type="button" aria-label="Move down" disabled={i === pathEdit.stages.length - 1} className="h-8 px-2 disabled:opacity-30 hover:bg-[#e8e8e8]" onClick={() => move(1)}>↓</button><button type="button" className="h-8 px-2 text-[#da1e28] hover:bg-[#fff1f1]" onClick={() => setPathEdit({ ...pathEdit, stages: pathEdit.stages.filter((_, j) => j !== i) })}>Remove</button></td>
            </tr>; })}</tbody>
        </table>
        <button type="button" className="mt-2 h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setPathEdit({ ...pathEdit, stages: [...pathEdit.stages, { name: '', gateTests: true }] })}>Add stage</button>
      </Modal>}
      {creating && (
        <Modal title="New release" onClose={() => setCreating(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Making' : 'Make release'} submitDisabled={!name.trim() || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <Input id="rel-name" label="Name" value={name} onChange={setName} />
        </Modal>
      )}
      {rollback && (
        <Modal title={`Roll back to ${rollback.name}`} onClose={() => setRollback(null)} onSubmit={() => askRollback.mutate()} submitLabel={askRollback.isPending ? 'Sending' : 'Submit for approval'} submitDisabled={askRollback.isPending} danger error={askRollback.error ? String((askRollback.error as any).message) : null}>
          <div className="text-[14px] mb-3">Once approved, everything goes back to {rollback.name} and a new release equal to it is made.</div>
          <Input id="rb-note" label="Why" value={note} onChange={setNote} />
        </Modal>
      )}
    </div>
  );
}
