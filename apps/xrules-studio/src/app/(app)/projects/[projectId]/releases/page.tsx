'use client';
// Releases: immutable snapshots of the whole configuration. Compare any two, see what is live per environment,
// promote to the next environment, export one, or ask to roll back to one (an approver agrees; that makes a new release).
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile, releasesApi, environmentsApi } from '@/lib/api';
import { PageHead, Table, Td, Btn, Input, Modal, Tabs, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { usePerms, useEnvironment } from '@/lib/perms';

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
  const perms = usePerms();
  const env = useEnvironment();
  const { data: rows = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => releasesApi.list(projectId) });
  const { data: envs = [] } = useQuery({ queryKey: ['environments', projectId], queryFn: () => environmentsApi.list(projectId) });
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [rollback, setRollback] = useState<any>(null);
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
  const askRollback = useMutation({ meta: { silent: true }, mutationFn: () => api.post('/platform/ops/rollback', { releaseId: rollback.id, note }), onSuccess: () => { setMsg(`Rollback to ${rollback.name} is waiting for approval`); setRollback(null); setNote(''); } });
  const doPromote = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/promote', { releaseId: pRel, to }), onSuccess: (r: any) => { setMsg(`${r.release} is live in ${r.environment} · ${r.tests.passed} of ${r.tests.total} tests pass${r.tests.total > r.tests.passed ? ` · ${r.tests.total - r.tests.passed} failing` : ''}`); setMsgTone(r.tests.total > r.tests.passed ? 'attn' : 'pass'); setPStep(0); setTab('Releases'); inv(); } });
  const { data: diff, error: diffErr } = useQuery({ queryKey: ['release-compare', cmp.from, cmp.to], enabled: !!cmp.from && !!cmp.to && cmp.from !== cmp.to, queryFn: () => api.get<any>(`/platform/ops/compare?from=${cmp.from}&to=${cmp.to}`) });

  const liveIn = (id: string) => (envs as any[]).filter(e => e.releaseId === id).map(e => e.name).join(', ');
  const opts = (rows as any[]).map(r => ({ value: r.id, label: r.name }));
  const canRelease = !env.production && perms.admin;
  // only environments this project has, in lane order (QA, UAT, PROD, then the rest)
  const rank = (n: string) => { const i = ['QA', 'UAT', 'PROD', 'PRODUCTION'].indexOf(String(n).toUpperCase()); return i < 0 ? 9 : i; };
  const nextEnvs = [...(envs as any[])].sort((a, b) => rank(a.name) - rank(b.name)).map((e: any) => ({ value: String(e.name).toUpperCase() === 'PRODUCTION' ? 'PROD' : String(e.name).toUpperCase(), label: e.name }));

  const [tab, setTab] = useState('Releases');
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
    setTo(first ? (String(first.name).toUpperCase() === 'PRODUCTION' ? 'PROD' : String(first.name).toUpperCase()) : nextEnvs[0].value);
  }, [envs, pRel]);
  const pr = (rows as any[]).find(r => r.id === pRel);
  const testRun = useMutation({ meta: { silent: true }, mutationFn: async () => { try { return await api.post<any>('/platform/ops/test', { projectId, failOn: 'regressions' }); } catch (e: any) { return { ok: false, error: e.message }; } } });
  const prevEnv = ({ UAT: 'QA', PROD: 'UAT' } as Record<string, string>)[to];
  const prevOk = !prevEnv || !(envs as any[]).some(e => String(e.slug || e.name).toUpperCase() === prevEnv) || (envs as any[]).some(e => String(e.slug || e.name).toUpperCase() === prevEnv && e.releaseId === pRel);
  const tests: any = testRun.data;
  const STEPS = ['Release', 'Tests', 'Approval', 'Promote'];
  const doneTo = [!!pRel, !!tests && tests.ok !== false, prevOk && canRelease, false];
  const act = 'h-10 px-4 text-[14px] border border-[#8d8d8d] text-[#161616] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d] disabled:border-[#c6c6c6] disabled:hover:bg-transparent';
  const primary = 'h-10 px-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:bg-[#c6c6c6]';

  return (
    <div className="page-pad max-w-[1100px]">
      <PageHead title="Releases" actions={canRelease && tab === 'Releases' ? <Btn onClick={() => { setName(new Date().toLocaleDateString('en-CA')); setCreating(true); }}>New release</Btn> : undefined} />
      {msg && <div className={`mb-3 text-[14px] ${msgTone === 'attn' ? 'text-[#8a3800]' : 'text-[#198038]'}`}>{msg}</div>}
      {undo && <div className="mb-3 text-[14px] text-[#161616]">Revoked {undo.name} · {fmtTime(undo.at)} · <button type="button" className="underline" disabled={restore.isPending} onClick={() => restore.mutate(undo)}>Undo</button></div>}
      <Tabs tabs={['Releases', ...(canRelease ? ['Promote'] : []), ...((rows as any[]).length > 1 ? ['Compare'] : [])]} value={tab} onChange={t => { setTab(t); setMsg(null); }} />

      {tab === 'Releases' && (<>
        <div className="mb-4 text-[14px] text-[#161616]">
          {(envs as any[]).length === 0 ? <span className="text-[#525252]">No environments yet · <Link href={`/p/${projectId}/environments`}>Environments</Link></span>
            : (envs as any[]).map((e, i) => <span key={e.id}>{i > 0 && <span className="text-[#8d8d8d]"> · </span>}<span className="text-[#525252]">{e.name}</span> {e.release?.name || 'nothing released'}</span>)}
        </div>
        <div className="flex flex-wrap items-center gap-2 mb-2 min-h-10">
          <span className="flex-1 text-[14px] text-[#525252]">{sel ? sel.name : 'Pick a release'}</span>
          {canRelease && <button className={act} title={!sel ? 'Pick a release in the list first' : sel.status === 'revoked' ? 'This release is revoked' : undefined} disabled={!sel || sel.status === 'revoked'} onClick={() => { setPRel(sel.id); setPStep(1); testRun.reset(); doPromote.reset(); setTab('Promote'); }}>Promote</button>}
          <button className={act} title={!sel ? 'Pick a release in the list first' : !sel.manifest?.full ? 'This release was made before full bundles; make a new release to export' : undefined} disabled={!sel?.manifest?.full} onClick={() => downloadFile(`/platform/ops/export?release_id=${sel.id}&format=zip`, `${sel.name}.zip`).catch(e => setMsg(e.message))}>Export</button>
          {perms.write && <button className={act} title={!sel ? 'Pick a release in the list first' : !sel.manifest?.full ? 'This release has no full bundle to roll back to' : undefined} disabled={!sel?.manifest?.full} onClick={() => { setRollback(sel); askRollback.reset(); }}>Roll back to this</button>}
          {canRelease && <button className={act} disabled={!sel || sel.status === 'revoked' || !!liveIn(sel.id) || revoke.isPending} onClick={() => revoke.mutate(sel)}>Revoke</button>}
        </div>
        <Table head={['', 'Release', 'Made', 'Contents', 'Live in']} empty={!rows.length ? <div className="px-4 py-8 text-[14px] text-[#525252]">No releases yet</div> : null}>
          {(rows as any[]).map(r => (
            <tr key={r.id} aria-selected={pick === r.id} className={`cursor-pointer ${pick === r.id ? 'bg-[#edf5ff]' : 'hover:bg-[#e8e8e8]'}`} onClick={() => setPick(p => (p === r.id ? null : r.id))}>
              <Td className="w-10 !pr-0"><span role="radio" aria-checked={pick === r.id} aria-label={`Pick ${r.name}`} className={`block h-4 w-4 rounded-full border ${pick === r.id ? 'border-[5px] border-[#161616]' : 'border-[#161616]'}`} /></Td>
              <Td className="!whitespace-normal"><div className="font-semibold">{r.name}</div>{r.description && readable(r.description) && <div className="text-[12px] text-[#525252]">{readable(r.description)}</div>}{r.status === 'revoked' && <div className="text-[12px] text-[#da1e28]">Revoked</div>}</Td>
              <Td>{fmtTime(r.createdAt)}</Td>
              <Td className="!whitespace-normal">{contents(r)}</Td>
              <Td>{liveIn(r.id) || '—'}</Td>
            </tr>
          ))}
        </Table>
      </>)}

      {tab === 'Promote' && canRelease && (<>
        <ol className="flex m-0 p-0 list-none border-b border-[#e0e0e0] mb-6">
          {STEPS.map((t, i) => <li key={t}><button type="button" disabled={i > 0 && !doneTo.slice(0, i).every(Boolean)} onClick={() => setPStep(i)}
            className={`h-10 px-4 text-[14px] ${pStep === i ? 'border-b-2 border-[#0f62fe] text-[#161616] font-semibold' : 'text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6] disabled:hover:bg-transparent'}`}>{i + 1} {t}</button>{i < STEPS.length - 1 && <span className="text-[#8d8d8d]">›</span>}</li>)}
        </ol>
        <div className="bg-white border border-[#e0e0e0] p-6 max-w-[720px] space-y-4 text-[14px]">
          {pStep === 0 && (<>
            <div><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown value={pRel} onChange={v => { setPRel(v); testRun.reset(); }} options={opts} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">To</div><Dropdown value={to} onChange={setTo} options={nextEnvs} /></div>
            {pr && <div className="text-[#525252]">{contents(pr)}{liveIn(pr.id) ? ` · live in ${liveIn(pr.id)}` : ''}</div>}
          </>)}
          {pStep === 1 && (<>
            <div>{pr?.name} to {to}: the project&apos;s test cases run; cases that passed before must still pass.</div>
            {tests && (tests.error ? <div className="text-[#da1e28]">{tests.error}</div>
              : <div className={tests.ok && tests.passed === tests.total ? 'text-[#198038]' : tests.ok ? 'text-[#8a3800]' : 'text-[#da1e28]'}>{tests.passed ?? 0} of {tests.total ?? 0} cases pass{(tests.total ?? 0) > (tests.passed ?? 0) ? ` · ${(tests.total ?? 0) - (tests.passed ?? 0)} failing` : ''}{tests.regressions ? ` · ${tests.regressions} passed before and fail now` : ''}</div>)}
            <button className={act} disabled={testRun.isPending} onClick={() => testRun.mutate()}>{testRun.isPending ? 'Running…' : tests ? 'Run again' : 'Run tests'}</button>
          </>)}
          {pStep === 2 && (<>
            <div className={prevOk ? 'text-[#198038]' : 'text-[#da1e28]'}>{prevEnv ? (prevOk ? `${pr?.name} is live in ${prevEnv}` : `${pr?.name} is not live in ${prevEnv} yet: promote it there first`) : `${to} is the first environment`}</div>
            <div className="text-[#161616]">Promoted by an administrator of this project{perms.admin ? ' · you can promote' : ''}</div>
          </>)}
          {pStep === 3 && (<>
            <div>Put <b className="font-semibold">{pr?.name}</b> live in <b className="font-semibold">{to === 'PROD' ? 'PRODUCTION' : to}</b></div>
            {doPromote.error && <div className="text-[#da1e28]">{String((doPromote.error as any).message)}</div>}
            <button className={primary} disabled={doPromote.isPending || !pr} onClick={() => doPromote.mutate()}>{doPromote.isPending ? 'Promoting' : 'Promote'}</button>
          </>)}
          <div className="flex gap-2 pt-2 border-t border-[#e0e0e0]">
            <button className={act} disabled={pStep === 0} onClick={() => setPStep(s => s - 1)}>Back</button>
            {pStep < 3 && <button className={primary} disabled={!doneTo[pStep]} onClick={() => setPStep(s => s + 1)}>Next</button>}
          </div>
        </div>
      </>)}

      {tab === 'Compare' && (
        <div className="bg-white border border-[#e0e0e0] p-4">
          <div className="grid gap-4 sm:grid-cols-2 max-w-[640px] mb-3">
            <div><div className="text-[12px] text-[#525252] mb-1.5">From</div><Dropdown value={cmp.from} onChange={v => setCmp({ ...cmp, from: v })} options={opts} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">To</div><Dropdown value={cmp.to} onChange={v => setCmp({ ...cmp, to: v })} options={opts} /></div>
          </div>
          {diffErr && <div className="text-[14px] text-[#da1e28]">{String((diffErr as any).message)}</div>}
          {diff && (diff.changes.length === 0 ? <div className="text-[14px]">The same</div> : (
            <table className="w-full text-[14px] border-collapse">
              <thead><tr className="bg-[#e0e0e0] text-[12px] font-semibold text-[#525252] text-left"><th className="px-4 h-10">What</th><th className="px-4">Name</th><th className="px-4">Change</th></tr></thead>
              <tbody>{diff.changes.map((c: any) => (
                <tr key={`${c.kind}:${c.key}`} className="border-b border-[#e0e0e0]"><td className="px-4 h-10">{KIND_LABEL[c.kind] || c.kind}</td><td className="px-4">{c.name || c.key}</td>
                  <td className={`px-4 ${c.change === 'removed' ? 'text-[#da1e28]' : c.change === 'added' ? 'text-[#198038]' : ''}`}>{c.change === 'changed' ? `Changed: ${(c.fields || []).join(', ')}` : c.change === 'added' ? 'Added' : 'Removed'}</td></tr>
              ))}</tbody>
            </table>
          ))}
          {diff && !diff.full && <div className="mt-2 text-[13px] text-[#525252]">Versions only: one of these releases was made before releases held a full snapshot</div>}
        </div>
      )}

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
