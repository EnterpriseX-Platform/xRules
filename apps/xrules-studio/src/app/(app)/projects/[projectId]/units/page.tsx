'use client';
// Release units: each product, scorecard, model, shared rule, API rule and integration ships, goes live and rolls back on its own.
// What waits for approval first, then a row per unit: its latest release, where which release is live, and Put live when the
// latest one can go further. What is rarer (roll back, end a canary, adopt a shared rule) is in the row's menu.
import { useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile } from '@/lib/api';
import { PageHead, Panel, Table, Td, Btn, Input, Modal, Notice, DropZone, SearchBox, fmtTime } from '@/components/pipeline/ui';
import { Empty, OverflowMenu, WorkArea } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { dayWord } from '@/lib/when-words';
import { afterGoLive } from '@/lib/after-live';
import { useCan, usePerms } from '@/lib/perms';
import { KeptLive } from '@/components/pipeline/KeptLive';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { ReleaseState, stateWord } from '@/components/ui/Pill';

const P = '/platform/units';
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[12.5px] leading-[18px] text-[#525252]';
const label = (t: string) => <div className="text-[12px] text-[#525252] mb-1.5">{t}</div>;
const lineText = (d: any) => `${d.object} ${d.name}${d.line ? `, line ${d.line}${d.label ? ` (${d.label})` : ''}` : d.label ? ` (${d.label})` : ''}: ${d.change}`;
// an import step's detail in words: dependencies, environment values, dry run on the target
function detailWords(d: any): string {
  if (!d || typeof d !== 'object') return d == null ? '' : String(d);
  const list = (a: any[]) => a.map((x: any) => (typeof x === 'string' ? x : x?.message || x?.key || x?.name || JSON.stringify(x))).join(', ');
  if ('blockers' in d || 'warnings' in d) return [d.blockers?.length ? `blocked by ${list(d.blockers)}` : 'nothing blocks it', d.warnings?.length ? `warnings: ${list(d.warnings)}` : ''].filter(Boolean).join(' · ');
  if ('required' in d || 'missing' in d) return d.missing?.length ? `missing in this environment: ${list(d.missing)}` : d.required?.length ? `all set: ${list(d.required)}` : 'none needed';
  if ('total' in d && 'passed' in d) return `${d.passed} of ${d.total} cases pass${d.failed?.length ? ` · failing: ${list(d.failed)}` : ''}`;
  return Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ');
}
const val = (v: any) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));

// "product:New Acquisition" / "shared_rule:dsr-policy-library" as people read it: the unit's name and kind
const KIND_WORD: Record<string, string> = { product: 'Product', shared_rule: 'Shared rule', api_rule: 'API rule', integration: 'Integration', model: 'Model', scorecard: 'Scorecard' };
function unitWords(ref: string, units: any[]): string {
  const [kind, ...rest] = String(ref || '').split(':'); const key = rest.join(':');
  const u = units.find(x => x.id === ref || x.key === ref || `${x.kind}:${x.key}` === ref || `${x.kind}:${x.name}` === ref || (x.kind === kind && (x.key === key || x.name === key)));
  const name = u?.name || key.replace(/-library$/, '').replace(/[-_]+/g, ' ');
  return `${name} · ${u?.label || KIND_WORD[kind] || kind.replace(/_/g, ' ')}`;
}

// what is under way in one environment, in one line
const liveFacts = (l: any): string => [l.canary && `${l.canary.percent}% of calls: ${l.canary.release}`, l.scheduled && `${l.scheduled.release} ${l.scheduled.waitsUntil ? `waits for the freeze that ends on ${dayWord(l.scheduled.waitsUntil)}` : `at ${fmtTime(l.scheduled.at)}`}`,
  l.smoke && (l.smoke.error ? 'Cases failed' : `${l.smoke.passed} of ${l.smoke.total} cases pass`), l.watch && !l.watch.ended && `watching until ${fmtTime(l.watch.until)}`].filter(Boolean).join(' · ');
/** What needs a look: first what is wrong with the release that is live, then a planned one that did not go live. */
const alertOf = (l: any): string => { const a = (l.watch?.alerts || []) as any[]; return [(a.find(x => x.kind === 'rollback') || a[a.length - 1])?.message, l.missed && `${l.missed.release} did not go live at ${fmtTime(l.missed.at)}: ${l.missed.message}`].filter(Boolean).join(' · '); };
const updateWords = (u: any): string => ((u.updates || []) as any[]).map(x => `${x.unit.slice(12)} v${x.version} available${x.current != null ? ` (runs v${x.current})` : ''}`).join(' · ');

/** Asked before it happens: a roll back, the end of a canary, a planned go-live taken back, a value taken out. */
type Ask = { kind: 'back' | 'all' | 'plan'; unit: any; env: string; to: string } | { kind: 'value'; key: string; env: string };
const More = ({ children }: { children: React.ReactNode }) => (
  <details className="group"><summary className="h-8 flex items-center gap-2 cursor-pointer text-[14px] text-[#0f62fe]"><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />More options</summary><div className="mt-2 space-y-3">{children}</div></details>);

export default function UnitsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const mayRelease = useCan({ projectId })('release', 'release');
  const mayExport = usePerms().capabilities?.export_data !== false;
  const [kept, setKept] = useState<any[]>([]);
  const [tab, setTab] = useState('Units');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { data: ov, error: ovErr } = useQuery({ queryKey: ['units', projectId], queryFn: () => api.get<any>(`${P}?project_id=${projectId}`), meta: { page: true } });
  const { data: rels = [], isFetched: relsRead } = useQuery({ queryKey: ['unit-releases', projectId], queryFn: () => api.get<any[]>(`${P}/releases?project_id=${projectId}`) });
  const inv = () => afterGoLive(qc, projectId);
  const done = (text: string) => { setMsg({ ok: true, text }); inv(); };
  const fail = (e: any) => setMsg({ ok: false, text: e?.message || String(e) });
  const envs: any[] = ov?.environments || [];
  const units: any[] = ov?.units || [];
  const [pick, setPick] = useState<string | null>(null);
  const unit = units.find(u => u.id === pick) || null;
  const [relPick, setRelPick] = useState<string | null>(null);
  const { data: relDetail } = useQuery({ queryKey: ['unit-report', relPick], enabled: !!relPick, queryFn: () => api.get<any>(`${P}/releases/${relPick}/report`) });

  // new release
  const [mkOpen, setMkOpen] = useState(false); const [envKeys, setEnvKeys] = useState(''); const [overr, setOverr] = useState(''); const [note, setNote] = useState('');
  const mk = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`${P}/releases`, { projectId, unit: pick, note, envKeys: envKeys.split(',').map(s => s.trim()).filter(Boolean), overridable: overr.split(',').map(s => s.trim()).filter(Boolean) }),
    onSuccess: (r: any) => { setMkOpen(false); setRelPick(r.id); setTab('Releases'); done(`${r.name} made · ${r.diff.length} changes · waiting for approval`); }, onError: fail });
  // put live
  const [liveOpen, setLiveOpen] = useState<any>(null); const [env, setEnv] = useState(''); const [at, setAt] = useState(''); const [noAt, setNoAt] = useState(false); const [canary, setCanary] = useState(''); const [auto, setAuto] = useState('no'); const [liveNote, setLiveNote] = useState('');
  const live = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`${P}/activate`, { releaseId: liveOpen.id, env, at: at ? new Date(at).toISOString() : undefined, canaryPercent: canary ? Number(canary) : undefined, autoRollback: auto === 'yes', note: liveNote.trim() || undefined }),
    onSuccess: (r: any) => { setLiveOpen(null); done(`${r.release} → ${r.envName} is waiting for approval${r.check.warnings.length ? ` · ${r.check.warnings.join('; ')}` : ''}`); }, onError: fail });
  const [asking, setAsking] = useState<Ask | null>(null); const [why, setWhy] = useState('');
  const ask = (a: Ask) => { rollback.reset(); complete.reset(); cancel.reset(); saveVal.reset(); setWhy(''); setAsking(a); };
  const rollback = useMutation({ meta: { silent: true }, mutationFn: (x: { env: string; unit: string }) => api.post<any>(`${P}/rollback`, { projectId, ...x, note: why || undefined }), onSuccess: (r: any) => { setAsking(null); setKept(r?.keptLive || r?.snapshot?.keptLive || []); done(`Rollback of ${unitWords(r.unit, units)} in ${r.env} to ${r.to} is waiting for approval`); } });
  const complete = useMutation({ meta: { silent: true }, mutationFn: (x: { env: string; unit: string }) => api.post<any>(`${P}/canary/complete`, { projectId, ...x }), onSuccess: (r: any) => { setAsking(null); done(`${r.release} takes all calls in ${r.env}`); } });
  const cancel = useMutation({ meta: { silent: true }, mutationFn: (x: { env: string; unit: string }) => api.post<any>(`${P}/plan/cancel`, { projectId, ...x, note: why.trim() || undefined }), onSuccess: (r: any) => { setAsking(null); done(`The planned go-live of ${unitWords(r.unit, units)} in ${r.env} is cancelled`); } });
  const sendAll = useMutation({ meta: { silent: true }, mutationFn: (id: string) => api.post<any>(`${P}/releases/${id}/send-to-all`, {}), onSuccess: (r: any) => done(`${r.shared} sent to ${r.products.map((p: any) => `${p.product} (${p.release || p.error})`).join(', ')}`), onError: fail });
  const adopt = useMutation({ meta: { silent: true }, mutationFn: (x: { product: string; releaseId: string }) => api.post<any>(`${P}/adopt`, { projectId, product: x.product, sharedReleaseId: x.releaseId }), onSuccess: (r: any) => done(`${r.name} made with the new shared rule · waiting for approval`), onError: fail });

  // import
  const [file, setFile] = useState<{ name: string; text: string } | null>(null); const [impEnv, setImpEnv] = useState(''); const [imp, setImp] = useState<any>(null);
  const doImport = useMutation({ meta: { silent: true }, mutationFn: (apply: boolean) => api.post<any>(`${P}/import`, { projectId, env: impEnv, file: file!.text, fileName: file!.name, apply }), onSuccess: (r: any) => { setImp(r); if (r.applied) done(r.waiting || `${r.releaseName} kept · going live in ${r.environment} is waiting for approval`); }, onError: fail });

  // environment values
  const [valEnv, setValEnv] = useState('');
  const valAt: string = valEnv || envs[0]?.name || '';
  const { data: vals } = useQuery({ queryKey: ['env-values', projectId, valAt], enabled: !!valAt && tab === 'Environment values', queryFn: () => api.get<any>(`${P}/env-values?project_id=${projectId}&env=${encodeURIComponent(valAt)}`) });
  const [vk, setVk] = useState(''); const [vv, setVv] = useState(''); const [vs, setVs] = useState('');
  const saveVal = useMutation({ meta: { silent: true }, mutationFn: (v: any) => api.put<any>(`${P}/env-values`, { projectId, env: valAt, values: [v] }), onSuccess: () => { setAsking(null); setVk(''); setVv(''); setVs(''); qc.invalidateQueries({ queryKey: ['env-values', projectId, valAt] }); }, onError: fail });

  const { data: graph } = useQuery({ queryKey: ['unit-graph', projectId], enabled: tab === 'Dependencies', queryFn: () => api.get<any>(`${P}/graph?project_id=${projectId}`) });
  const envOpts = envs.map(e => ({ value: e.name, label: e.name }));
  const unitOpts = units.map(u => ({ value: u.id, label: `${u.label} · ${u.name}` }));
  const [relQ, setRelQ] = useState('');
  const unitRels = (rels as any[]).filter(r => (!pick || r.unit === pick) && `${r.name} ${unitWords(r.unit, units)}`.toLowerCase().includes(relQ.trim().toLowerCase()));
  // the unit is chosen in the form, or before it in the row's menu
  const startNew = (id?: string) => { if (id) setPick(id); setMkOpen(true); setNote(''); setEnvKeys(''); setOverr(''); mk.reset(); };
  const startLive = (r: any) => { const runs = units.find(u => u.id === r.unit || u.latest?.id === r.id)?.live || {}; live.reset();
    setLiveOpen(r); setEnv(envs.find(e => runs[e.name]?.releaseId !== r.id)?.name || envOpts[0]?.value || ''); setAt(''); setCanary(''); setAuto('no'); setLiveNote(''); };

  return (
    <div className="page-pad">
      <PageHead title="Release units" primary={mayRelease && (tab === 'Units' || tab === 'Releases') && <Btn onClick={() => startNew()}>New release</Btn>}
        tabs={['Units', 'Releases', 'Dependencies', 'Environment values', 'Import']} tab={tab} onTab={t => { setTab(t); setMsg(null); setKept([]); }} />
      {ovErr && <div className="mb-4"><Notice kind="error">{(ovErr as Error).message}</Notice></div>}
      {msg && <div className="mb-4"><Notice kind={msg.ok ? 'success' : 'error'}>{msg.text}</Notice></div>}
      {kept.length > 0 && <div className="mb-6"><KeptLive items={kept} /></div>}

      {!ov && !ovErr && tab === 'Units' && <div className="h-64 bg-white" aria-busy="true" />}
      {tab === 'Units' && ov && (<>
        {(ov.pending || []).length > 0 && <div className="mb-6">
          <h2 className="text-[16px] mb-2">Waiting for approval</h2>
          <Table search={false} head={['Request', { label: 'Asked by', width: '26%' }, { label: 'When', width: '180px' }]}>
            {ov.pending.map((r: any) => <tr key={r.id}><Td className={cell}><Link href={`/p/${projectId}/approvals?review=${r.id}`} className="text-[#0f62fe] hover:underline">{r.title}</Link></Td><Td className={cell}>{r.by}</Td><Td>{fmtTime(r.at)}</Td></tr>)}
          </Table></div>}
        <h2 className={ov.pending?.length ? 'text-[16px] mb-2' : 'sr-only'}>Units</h2>
        <Table head={[{ label: 'Unit', width: '28%' }, { label: 'Latest release', width: '26%' }, 'Live', { label: '', width: '110px' }, { label: '', width: '48px' }]} empty={units.length ? null : <Empty>No product, scorecard, model or shared rule to release yet</Empty>}>
          {units.map(u => { const at = envs.map(e => ({ e, l: u.live[e.name] || {} })); const lives = at.filter(x => x.l.release || x.l.canary || x.l.scheduled || x.l.missed);
            const ready = mayRelease && u.latest?.status === 'approved' && at.some(x => x.l.releaseId !== u.latest.id); return (
            <tr key={u.id}>
              <Td className={cell}><button type="button" title={`Releases of ${u.name}`} className="text-left font-semibold text-[#0f62fe] hover:underline" onClick={() => { setPick(u.id); setTab('Releases'); }}>{u.name}</button>
                <div className={small}>{u.label}</div>{u.updates?.length > 0 && <div className="text-[12.5px] leading-[18px] text-[#8a3800]">{updateWords(u)}</div>}</Td>
              <Td className={cell}>{u.latest ? <><div>{u.latest.name}</div><div className="text-[12.5px]"><ReleaseState status={u.latest.status} /></div></> : 'None yet'}</Td>
              <Td className={cell}>{!lives.length ? 'Nowhere' : lives.map(({ e, l }) => { const alert = alertOf(l); const facts = liveFacts(l); return (
                <div key={e.id} className="mb-1 last:mb-0"><span className="text-[#525252]">{e.name}</span> {l.release || 'nothing'}{(alert || facts) && <div className={small}>{alert && <span className="text-[#da1e28]">{alert}{facts && ' · '}</span>}{facts}</div>}</div>); })}</Td>
              <Td className="!px-1">{ready && <Btn kind="tertiary" className="!h-8" aria-label={`Put ${u.latest.name} live`} onClick={() => startLive(u.latest)}>Put live</Btn>}</Td>
              <Td className="!px-2"><OverflowMenu small label={`More actions for ${u.name}`} items={[
                { label: 'New release', hidden: !mayRelease, onClick: () => startNew(u.id) },
                { label: 'Put live', hidden: !mayRelease || !u.latest || ready, onClick: () => startLive(u.latest) },
                { label: 'Releases', onClick: () => { setPick(u.id); setTab('Releases'); } },
                ...((u.updates || []) as any[]).map(x => ({ label: `Adopt ${x.unit.slice(12)} v${x.version}`, hidden: !mayRelease, onClick: () => adopt.mutate({ product: u.name, releaseId: x.releaseId }) })),
                ...at.map(({ e, l }) => ({ label: `Send all calls in ${e.name} to ${l.canary?.release}`, hidden: !mayRelease || !l.canary, onClick: () => ask({ kind: 'all', unit: u, env: e.name, to: l.canary.release }) })),
                ...at.map(({ e, l }) => ({ label: `Cancel the go-live of ${l.scheduled?.release} in ${e.name}`, hidden: !mayRelease || !l.scheduled, onClick: () => ask({ kind: 'plan', unit: u, env: e.name, to: l.scheduled.release }) })),
                ...at.map(({ e, l }) => ({ label: `Roll back in ${e.name}`, hidden: !mayRelease || !(l.history?.length > 1), onClick: () => ask({ kind: 'back', unit: u, env: e.name, to: [...l.history].reverse().find((h: any) => h.releaseId !== l.releaseId)?.name || 'the release before' }) })),
              ]} /></Td>
            </tr>); })}
        </Table>
      </>)}

      {tab === 'Releases' && (
        <WorkArea width={400} asideTitle={relDetail?.release.name || (rels as any[]).find(r => r.id === relPick)?.name || 'Release'} asideKey={relPick || undefined} onClose={() => setRelPick(null)} aside={!relPick ? null : !relDetail ? <div className="h-40" aria-busy="true" /> : (() => { const r = relDetail.release; return (<div className="text-[14px] break-words">
            <div className="flex flex-wrap gap-2 mb-3">
              {mayRelease && <Btn kind="tertiary" onClick={() => startLive(r)}>Put live</Btn>}
              {mayExport && <Btn kind="tertiary" onClick={() => downloadFile(`${P}/releases/${r.id}/export`, `${r.name}.xrb`).catch(fail)}>Export .xrb</Btn>}
              <Btn kind="tertiary" onClick={() => downloadFile(`${P}/releases/${r.id}/report?format=md`, `release-report-${r.name}.md`).catch(fail)}>Report</Btn>
              {mayRelease && r.kind === 'shared_rule' && <Btn kind="tertiary" disabled={r.status !== 'approved'} onClick={() => sendAll.mutate(r.id)}>Send to all products using it</Btn>}
            </div>
            <div className="text-[12px] text-[#525252] mb-3 font-mono truncate" title={r.checksum}>{r.checksum}</div>
            {r.pins.length > 0 && <div className="mb-3"><div className="font-semibold">Uses</div>{r.pins.map((p: any) => <div key={p.unit}>{unitWords(p.unit, units)}{p.version != null ? ` v${p.version}` : ''}{p.needs?.length ? ` · reads ${p.needs.join(', ')}` : ''}</div>)}</div>}
            {r.requiredEnv.length > 0 && <div className="mb-3"><div className="font-semibold">Environment keys</div>{r.requiredEnv.join(', ')}{r.overridable.length ? ` · may differ per environment: ${r.overridable.join(', ')}` : ''}</div>}
            <div className="font-semibold">What changed</div>
            {!r.diff.length ? <div className="text-[#525252] mb-3">Nothing against the previous release</div> : <div className="mb-3">{r.diff.map((d: any, i: number) => <div key={i} className="py-1 border-b border-[#e0e0e0]"><div>{lineText(d)}</div>{d.from !== undefined && <div className="font-mono text-[12px] text-[#525252] break-all">{val(d.from)} → {val(d.to)}</div>}</div>)}</div>}
            <div className="font-semibold">Cases</div>
            {Array.isArray(r.cases) ? r.cases.map((c: any, i: number) => <div key={i} className="mb-2">{c.topic || c.product}{c.total != null && `: ${c.passed} of ${c.total} pass · ${c.changed.length} changed result`}{(c.changed || []).map((x: any) => <div key={x.name} className="text-[12px] font-mono text-[#525252]">{x.name}: {val(x.was)} → {val(x.result)}</div>)}</div>) : <div className="text-[#525252]">{r.cases?.error || 'No product cases'}</div>}
            <div className="font-semibold mt-3">Approvals</div>
            {relDetail.approvals.map((a: any, i: number) => <div key={i}>{a.title}: {stateWord(a.status)} · {a.requestedBy}{a.decidedBy ? ` → ${a.decidedBy}` : ''}{a.why ? ` · ${a.why}` : ''}</div>)}
            <div className="font-semibold mt-3">Environments</div>
            {relDetail.environments.map((w: any) => <div key={w.environment}>{w.environment}: {w.live ? 'live' : w.canary ? `${w.canary}% of calls` : 'not live'}{w.smoke ? ` · ${w.smoke.passed} of ${w.smoke.total} cases pass` : ''}</div>)}
          </div>); })()}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <SearchBox value={relQ} onChange={setRelQ} className="flex-1 basis-[280px]" />
            <div className="w-[280px]"><Dropdown label="Unit" value={pick || ''} onChange={v => setPick(v || null)} options={[{ value: '', label: 'All units' }, ...unitOpts]} /></div>
          </div>
          <Table search={false} head={['Release', { label: 'State', width: '190px' }, { label: 'Made', width: '180px' }]} empty={!relsRead || unitRels.length ? null : <Empty>{(rels as any[]).length ? 'No release matches' : 'No release yet'}</Empty>}>
            {unitRels.map(r => (
              <tr key={r.id} aria-current={relPick === r.id ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={() => setRelPick(r.id)}>
                <Td className={cell}><button type="button" className="text-left font-semibold text-[#0f62fe] hover:underline">{r.name}</button><div className={small}>{unitWords(r.unit, units)}{r.imported ? ' · imported' : ''}{r.sharedFrom ? ` · adopts ${r.sharedFrom.name}` : ''}</div></Td>
                <Td><ReleaseState status={r.status} /></Td><Td>{fmtTime(r.createdAt)}</Td>
              </tr>))}
          </Table>
        </WorkArea>)}

      {tab === 'Dependencies' && (<Table head={['Unit', 'Uses', 'Why']} empty={!graph || graph.edges?.length ? null : <Empty>No unit uses another</Empty>}>
        {(graph?.edges || []).map((e: any, i: number) => <tr key={i}><Td className={cell}>{unitWords(e.from, units)}</Td><Td className={cell}>{unitWords(e.to, units)}</Td><Td className={cell}>{e.why}</Td></tr>)}
      </Table>)}

      {tab === 'Environment values' && (<>
        <div className="mb-4 max-w-[260px]">{label('Environment')}<Dropdown label="Environment" value={valAt} onChange={setValEnv} options={envOpts} /></div>
        {!valAt ? ov && <Empty boxed>No environment yet</Empty> : <>
          <Table head={['Key', { label: 'Value', width: '46%' }, { label: '', width: '100px' }]} empty={!vals || vals.values?.length ? null : <Empty>No values in {valAt} yet</Empty>}>
            {(vals?.values || []).map((v: any) => <tr key={v.key}><Td className={`${cell} font-mono text-[13px]`}>{v.key}{v.override && <div className="font-sans text-[12.5px] text-[#525252]">differs per environment</div>}</Td>
              <Td className={`${cell} font-mono text-[13px]`}>{v.secretRef ? <>{v.secretRef}<div className="font-sans text-[12.5px] text-[#525252]">secret, {v.secretSet === false ? 'not set here' : 'set'}</div></> : val(v.value) || '—'}</Td>
              <Td className="!px-1">{mayRelease && <Btn kind="ghost" className="!h-8" aria-label={`Remove ${v.key}`} onClick={() => ask({ kind: 'value', key: v.key, env: valAt })}>Remove</Btn>}</Td></tr>)}
          </Table>
          {mayRelease && <Panel title={<h2>Add or change a value</h2>} className="mt-4 max-w-[760px]">
            <div className="space-y-4">
              <Input id="uv-key" label="Key" value={vk} onChange={setVk} placeholder="bureau.url" />
              <Input id="uv-value" label="Value" value={vv} onChange={setVv} disabled={!!vs} />
              <Input id="uv-secret" label="Or a secret reference" value={vs} onChange={setVs} placeholder="k8s:xrules-secret/BUREAU_TOKEN" />
              <Btn kind="tertiary" disabled={!vk || saveVal.isPending} onClick={() => saveVal.mutate(vs ? { key: vk, secretRef: vs } : { key: vk, value: vv })}>Save value</Btn>
            </div>
          </Panel>}
        </>}
      </>)}

      {tab === 'Import' && (<>
        <Panel className="mb-4 max-w-[760px]">
          <div className="max-w-[400px] mb-4">{label('Into environment')}<Dropdown label="Into environment" value={impEnv} onChange={v => { setImpEnv(v); setImp(null); }} options={envOpts} /></div>
          {!file ? <DropZone accept=".xrb,.json" label="Drop a release file (.xrb) here or click to choose" onFile={f => f.text().then(text => { setFile({ name: f.name, text }); setImp(null); })} />
            : <div className="flex flex-wrap items-center gap-2 text-[14px]"><span className="flex-1 min-w-[160px] truncate" title={file.name}>{file.name}</span><Btn kind="ghost" onClick={() => { setFile(null); setImp(null); }}>Another file</Btn>
              {!impEnv && <span className="text-[13px] text-[#525252]">Choose the environment first</span>}
              <Btn kind={mayRelease && imp?.ok ? 'tertiary' : 'primary'} disabled={!impEnv || doImport.isPending} onClick={() => doImport.mutate(false)}>Dry run</Btn>
              {mayRelease && imp?.ok && <Btn disabled={!impEnv || imp?.applied || doImport.isPending} onClick={() => doImport.mutate(true)}>Import and ask to go live</Btn>}</div>}
        </Panel>
        {imp && <Table head={[{ label: 'Step', width: '22%' }, { label: 'Result', width: '120px' }, '']}>
          {imp.steps.map((s: any, i: number) => <tr key={i} className="align-top"><Td>{s.step}</Td><Td>{s.ok ? 'passed' : 'blocked'}</Td>
            <Td className="!whitespace-normal break-words py-2 leading-5">{Array.isArray(s.detail) ? (s.detail.length ? s.detail.map(lineText).join(' · ') : 'no changes') : typeof s.detail === 'string' ? s.detail : detailWords(s.detail)}</Td></tr>)}
        </Table>}
      </>)}

      {mkOpen && <Modal title="New release" onClose={() => setMkOpen(false)} onSubmit={() => mk.mutate()} submitLabel="Make release" submitDisabled={!unit} error={mk.error ? (mk.error as any).message : null}>
        <div className="space-y-3">
          <div>{label('Unit')}<Dropdown value={pick || ''} onChange={setPick} options={unitOpts} /></div>
          <Input id="mk-note" label="Note" value={note} onChange={setNote} />
          <More>
            <Input id="mk-keys" label="Environment keys it needs (comma separated)" value={envKeys} onChange={setEnvKeys} placeholder="bureau.url, db.results" />
            <Input id="mk-over" label="Keys that may differ per environment" value={overr} onChange={setOverr} placeholder="split.verification" />
          </More>
        </div>
      </Modal>}
      {liveOpen && <Modal title={`Put ${liveOpen.name} live`} onClose={() => setLiveOpen(null)} onSubmit={() => live.mutate()} submitLabel="Ask for approval" submitDisabled={!env || noAt} error={live.error ? (live.error as any).message : null}>
        <div className="space-y-3">
          <div>{label('Environment')}<Dropdown value={env} onChange={setEnv} options={envOpts} /></div>
          <Input id="unit-note" label="Note" value={liveNote} onChange={setLiveNote} />
          <More>
          <div><label htmlFor="unit-at" className="block text-[12px] text-[#525252] mb-1.5">Live from (empty: as soon as it is approved)</label><DateTimeField id="unit-at" value={at} onChange={setAt} onBad={setNoAt} /></div>
          <Input id="unit-share" label="Share of calls in percent (empty = all calls)" value={canary} onChange={(v: string) => setCanary(v.replace(/[^0-9]/g, ''))} />
          <div>{label('Roll back by itself on an alert in the first 30 minutes')}<Dropdown value={auto} onChange={setAuto} options={[{ value: 'no', label: 'No, alert only' }, { value: 'yes', label: 'Yes' }]} /></div>
          </More>
        </div>
      </Modal>}
      {asking?.kind === 'back' && <Modal title={`Roll back ${asking.unit.name} in ${asking.env}`} danger onClose={() => setAsking(null)} onSubmit={() => rollback.mutate({ env: asking.env, unit: asking.unit.id })} submitLabel={rollback.isPending ? 'Sending' : 'Send for approval'} submitDisabled={rollback.isPending} error={rollback.error ? (rollback.error as any).message : null}>
        <p>Once approved, {asking.unit.name} in {asking.env} goes back to {asking.to}. Other units stay as they are.</p>
        <Input id="rb-why" label="Why" value={why} onChange={setWhy} />
      </Modal>}
      {asking?.kind === 'all' && <Modal title={`Send all calls to ${asking.to}`} danger onClose={() => setAsking(null)} onSubmit={() => complete.mutate({ env: asking.env, unit: asking.unit.id })} submitLabel={complete.isPending ? 'Sending' : 'Send all calls'} submitDisabled={complete.isPending} error={complete.error ? (complete.error as any).message : null}>
        <p>{asking.to} answers every call for {asking.unit.name} in {asking.env} at once.</p>
      </Modal>}
      {asking?.kind === 'plan' && <Modal title={`Cancel the go-live of ${asking.to}`} danger onClose={() => setAsking(null)} onSubmit={() => cancel.mutate({ env: asking.env, unit: asking.unit.id })} submitLabel={cancel.isPending ? 'Cancelling' : 'Cancel the go-live'} submitDisabled={cancel.isPending} error={cancel.error ? (cancel.error as any).message : null}>
        <p>{asking.to} does not go live in {asking.env} at the planned time. What runs there now stays.</p>
        <Input id="plan-why" label="Why" value={why} onChange={setWhy} />
      </Modal>}
      {asking?.kind === 'value' && <Modal title={`Remove ${asking.key}`} danger onClose={() => setAsking(null)} onSubmit={() => saveVal.mutate({ key: asking.key, remove: true })} submitLabel={saveVal.isPending ? 'Removing' : 'Remove'} submitDisabled={saveVal.isPending} error={saveVal.error ? (saveVal.error as any).message : null}>
        <p>Releases that need this value do not find it in {asking.env} any more.</p>
      </Modal>}
    </div>
  );
}
