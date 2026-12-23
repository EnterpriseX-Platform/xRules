'use client';
// Release units: each product, scorecard, model, shared rule, API rule and integration ships, goes live and rolls back on its own.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile } from '@/lib/api';
import { PageHead, Panel, Table, Td, Btn, Input, Modal, Notice, DropZone, SearchBox, fmtTime } from '@/components/pipeline/ui';
import { OverflowMenu, WorkArea } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { afterGoLive } from '@/lib/after-live';
import { useCan, usePerms } from '@/lib/perms';
import { KeptLive } from '@/components/pipeline/KeptLive';
import { DateTimeField } from '@/components/ui/DateTimeField';
import { ReleaseState, stateWord } from '@/components/ui/Pill';

const P = '/platform/units';
const act = 'text-[13px] text-[#0f62fe] hover:underline';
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
const liveFacts = (l: any): string => [l.canary && `${l.canary.percent}% of calls: ${l.canary.release}`, l.scheduled && `${l.scheduled.release} at ${fmtTime(l.scheduled.at)}`,
  l.smoke && (l.smoke.error ? 'Cases failed' : `${l.smoke.passed} of ${l.smoke.total} cases pass`), l.watch && !l.watch.ended && `watching until ${fmtTime(l.watch.until)}`].filter(Boolean).join(' · ');
const updateWords = (u: any): string => ((u.updates || []) as any[]).map(x => `${x.unit.slice(12)} v${x.version} available${x.current != null ? ` (runs v${x.current})` : ''}`).join(' · ');

export default function UnitsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const mayRelease = useCan({ projectId })('release', 'release');
  const mayExport = usePerms().capabilities?.export_data !== false;
  const [kept, setKept] = useState<any[]>([]);
  const [tab, setTab] = useState('Units');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const { data: ov } = useQuery({ queryKey: ['units', projectId], queryFn: () => api.get<any>(`${P}?project_id=${projectId}`), meta: { page: true } });
  const { data: rels = [] } = useQuery({ queryKey: ['unit-releases', projectId], queryFn: () => api.get<any[]>(`${P}/releases?project_id=${projectId}`) });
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
  const [liveOpen, setLiveOpen] = useState<any>(null); const [env, setEnv] = useState(''); const [at, setAt] = useState(''); const [canary, setCanary] = useState(''); const [auto, setAuto] = useState('no');
  const live = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`${P}/activate`, { releaseId: liveOpen.id, env, at: at || undefined, canaryPercent: canary ? Number(canary) : undefined, autoRollback: auto === 'yes' }),
    onSuccess: (r: any) => { setLiveOpen(null); done(`${r.release} → ${r.envName} is waiting for approval${r.check.warnings.length ? ` · ${r.check.warnings.join('; ')}` : ''}`); }, onError: fail });
  const rollback = useMutation({ meta: { silent: true }, mutationFn: (e: string) => api.post<any>(`${P}/rollback`, { projectId, env: e, unit: pick }), onSuccess: (r: any) => { setKept(r?.keptLive || r?.snapshot?.keptLive || []); done(`Rollback of ${unitWords(r.unit, units)} in ${r.env} to ${r.to} is waiting for approval`); }, onError: fail });
  const complete = useMutation({ meta: { silent: true }, mutationFn: (e: string) => api.post<any>(`${P}/canary/complete`, { projectId, env: e, unit: pick }), onSuccess: (r: any) => done(`${r.release} takes all calls in ${r.env}`), onError: fail });
  const sendAll = useMutation({ meta: { silent: true }, mutationFn: (id: string) => api.post<any>(`${P}/releases/${id}/send-to-all`, {}), onSuccess: (r: any) => done(`${r.shared} sent to ${r.products.map((p: any) => `${p.product} (${p.release || p.error})`).join(', ')}`), onError: fail });
  const adopt = useMutation({ meta: { silent: true }, mutationFn: (x: { product: string; releaseId: string }) => api.post<any>(`${P}/adopt`, { projectId, product: x.product, sharedReleaseId: x.releaseId }), onSuccess: (r: any) => done(`${r.name} made with the new shared rule · waiting for approval`), onError: fail });

  // import
  const [file, setFile] = useState<{ name: string; text: string } | null>(null); const [impEnv, setImpEnv] = useState(''); const [imp, setImp] = useState<any>(null);
  const doImport = useMutation({ meta: { silent: true }, mutationFn: (apply: boolean) => api.post<any>(`${P}/import`, { projectId, env: impEnv, file: file!.text, fileName: file!.name, apply }), onSuccess: (r: any) => { setImp(r); if (r.applied) done(r.waiting || `${r.releaseName} kept · going live in ${r.environment} is waiting for approval`); }, onError: fail });

  // environment values
  const [valEnv, setValEnv] = useState('');
  const { data: vals } = useQuery({ queryKey: ['env-values', projectId, valEnv], enabled: !!valEnv, queryFn: () => api.get<any>(`${P}/env-values?project_id=${projectId}&env=${encodeURIComponent(valEnv)}`) });
  const [vk, setVk] = useState(''); const [vv, setVv] = useState(''); const [vs, setVs] = useState('');
  const saveVal = useMutation({ meta: { silent: true }, mutationFn: (v: any) => api.put<any>(`${P}/env-values`, { projectId, env: valEnv, values: [v] }), onSuccess: () => { setVk(''); setVv(''); setVs(''); qc.invalidateQueries({ queryKey: ['env-values', projectId, valEnv] }); }, onError: fail });

  const { data: graph } = useQuery({ queryKey: ['unit-graph', projectId], enabled: tab === 'Dependencies', queryFn: () => api.get<any>(`${P}/graph?project_id=${projectId}`) });
  const envOpts = envs.map(e => ({ value: e.name, label: e.name }));
  const unitOpts = units.map(u => ({ value: u.id, label: `${u.label} · ${u.name}` }));
  const [relQ, setRelQ] = useState('');
  const unitRels = (rels as any[]).filter(r => (!pick || r.unit === pick) && `${r.name} ${unitWords(r.unit, units)}`.toLowerCase().includes(relQ.trim().toLowerCase()));
  // the unit is chosen in the form, or before it in the row's menu
  const startNew = (id?: string) => { if (id) setPick(id); setMkOpen(true); setNote(''); setEnvKeys(''); setOverr(''); mk.reset(); };
  const startLive = (r: any) => { setLiveOpen(r); setEnv(envOpts[0]?.value || ''); setAt(''); setCanary(''); setAuto('no'); };

  return (
    <div className="page-pad">
      <PageHead title="Release units" primary={mayRelease && <Btn onClick={() => startNew()}>New release</Btn>}
        tabs={['Units', 'Releases', 'Dependencies', 'Environment values', 'Import']} tab={tab} onTab={t => { setTab(t); setMsg(null); setKept([]); }} />
      {msg && <div className="mb-4"><Notice kind={msg.ok ? 'success' : 'error'}>{msg.text}</Notice></div>}
      {kept.length > 0 && <div className="mb-6"><KeptLive items={kept} /></div>}

      {tab === 'Units' && (<>
        <Table head={['Unit', 'Kind', ...envs.map(e => e.name), 'Latest release', '']}>
          {units.map(u => (
            <tr key={u.id} aria-selected={pick === u.id} className={`cursor-pointer ${pick === u.id ? 'bg-[#edf5ff]' : 'hover:bg-[#e8e8e8]'}`} onClick={() => setPick(p => (p === u.id ? null : u.id))}>
              <Td className="py-1.5"><div className="font-semibold">{u.name}</div>{u.updates?.length > 0 && <div className="max-w-[320px] truncate text-[12px] text-[#8a3800]" title={updateWords(u)}>{updateWords(u)}</div>}</Td>
              <Td>{u.label}</Td>
              {envs.map(e => { const l = u.live[e.name] || {}; const alert: string = l.watch?.alerts?.length > 0 ? l.watch.alerts[l.watch.alerts.length - 1].message : ''; const facts = liveFacts(l); return (
                <Td key={e.id} className="py-1.5"><div className="flex items-center gap-3">{l.release || <span className="text-[#8d8d8d]">nothing</span>}
                  {l.canary && mayRelease && pick === u.id && <button type="button" className={act} title={`${l.canary.release} takes all calls`} onClick={ev => { ev.stopPropagation(); complete.mutate(e.name); }}>All calls</button>}
                  {mayRelease && pick === u.id && l.history?.length > 1 && <button type="button" className={act} onClick={ev => { ev.stopPropagation(); rollback.mutate(e.name); }}>Roll back</button>}</div>
                  {(alert || facts) && <div className="max-w-[260px] truncate text-[12px] text-[#525252]" title={[alert, facts].filter(Boolean).join(' · ')}>{alert && <span className="text-[#da1e28]">{alert}{facts && ' · '}</span>}{facts}</div>}
                </Td>); })}
              <Td className="py-1.5">{u.latest ? <><div>{u.latest.name}</div><div className="text-[12px]"><ReleaseState status={u.latest.status} /></div></> : <span className="text-[#8d8d8d]">none</span>}</Td>
              <Td className="!px-2 w-12"><div onClick={e => e.stopPropagation()}><OverflowMenu small label={`More actions for ${u.name}`} items={[
                { label: 'New release', hidden: !mayRelease, onClick: () => startNew(u.id) },
                { label: 'Put live', hidden: !mayRelease || !u.latest, onClick: () => startLive(u.latest) },
                { label: 'Releases', onClick: () => { setPick(u.id); setTab('Releases'); } },
                ...((u.updates || []) as any[]).map(x => ({ label: `Adopt ${x.unit.slice(12)} v${x.version}`, hidden: !mayRelease, onClick: () => adopt.mutate({ product: u.name, releaseId: x.releaseId }) })),
              ]} /></div></Td>
            </tr>))}
        </Table>
        {(ov?.pending || []).length > 0 && <Panel title="Waiting for approval" className="mt-4"><div className="text-[14px] space-y-1">{ov.pending.map((r: any) => <div key={r.id}>{r.title} · {r.by} · {fmtTime(r.at)}</div>)}</div></Panel>}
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
            {relDetail.approvals.map((a: any, i: number) => <div key={i}>{a.title}: {stateWord(a.status)} · {a.requestedBy}{a.decidedBy ? ` → ${a.decidedBy}` : ''}</div>)}
            <div className="font-semibold mt-3">Environments</div>
            {relDetail.environments.map((w: any) => <div key={w.environment}>{w.environment}: {w.live ? 'live' : w.canary ? `${w.canary}% of calls` : 'not live'}{w.smoke ? ` · ${w.smoke.passed} of ${w.smoke.total} cases pass` : ''}</div>)}
          </div>); })()}>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <SearchBox value={relQ} onChange={setRelQ} className="flex-1 basis-[280px]" />
            <div className="w-[280px]"><Dropdown label="Unit" value={pick || ''} onChange={v => setPick(v || null)} options={[{ value: '', label: 'All units' }, ...unitOpts]} /></div>
          </div>
          <Table search={false} head={['Release', 'Status', 'Made']}>
            {unitRels.map(r => (
              <tr key={r.id} aria-current={relPick === r.id ? 'true' : undefined} className="cursor-pointer hover:bg-[#e8e8e8]" onClick={() => setRelPick(r.id)}>
                <Td className="py-1.5"><div className="font-semibold">{r.name}</div><div className="text-[12px] text-[#525252]">{unitWords(r.unit, units)}{r.imported ? ' · imported' : ''}{r.sharedFrom ? ` · adopts ${r.sharedFrom.name}` : ''}</div></Td>
                <Td><ReleaseState status={r.status} /></Td><Td>{fmtTime(r.createdAt)}</Td>
              </tr>))}
          </Table>
        </WorkArea>)}

      {tab === 'Dependencies' && (<Table head={['Unit', 'Uses', 'Why']}>
        {(graph?.edges || []).map((e: any, i: number) => <tr key={i}><Td>{unitWords(e.from, units)}</Td><Td>{unitWords(e.to, units)}</Td><Td>{e.why}</Td></tr>)}
      </Table>)}

      {tab === 'Environment values' && (<>
        <div className="mb-4 max-w-[260px]">{label('Environment')}<Dropdown value={valEnv} onChange={setValEnv} options={envOpts} /></div>
        {valEnv && <>
          <Table head={['Key', 'Value', 'Secret', 'Differs per environment', '']}>
            {(vals?.values || []).map((v: any) => <tr key={v.key}><Td mono>{v.key}</Td><Td mono>{v.secretRef ? '' : val(v.value)}</Td><Td>{v.secretRef ? `${v.secretRef} · ${v.secretSet === false ? 'not set here' : 'set'}` : ''}</Td><Td>{v.override ? 'yes' : ''}</Td>
              <Td>{mayRelease && <button type="button" className={act} onClick={() => saveVal.mutate({ key: v.key, remove: true })}>Remove</button>}</Td></tr>)}
          </Table>
          {mayRelease && <Panel className="mt-4">
            <div className="grid gap-4 sm:grid-cols-3 max-w-[900px] mb-4">
              <Input label="Key" value={vk} onChange={setVk} placeholder="bureau.url" />
              <Input label="Value" value={vv} onChange={setVv} />
              <Input label="Secret reference" value={vs} onChange={setVs} placeholder="k8s:xrules-secret/BUREAU_TOKEN" />
            </div>
            <Btn kind="tertiary" disabled={!vk} onClick={() => saveVal.mutate(vs ? { key: vk, secretRef: vs } : { key: vk, value: vv })}>Save</Btn>
          </Panel>}
        </>}
      </>)}

      {tab === 'Import' && (<>
        <Panel className="mb-4">
          <div className="max-w-[400px] mb-4">{label('Into environment')}<Dropdown value={impEnv} onChange={setImpEnv} options={envOpts} /></div>
          {!file ? <DropZone accept=".xrb,.json" label="Drop a release file (.xrb) here or click to choose" onFile={f => f.text().then(text => { setFile({ name: f.name, text }); setImp(null); })} />
            : <div className="flex flex-wrap items-center gap-2 text-[14px]"><span className="flex-1 min-w-[160px] truncate" title={file.name}>{file.name}</span><Btn kind="ghost" onClick={() => { setFile(null); setImp(null); }}>Another file</Btn>
              <Btn kind="tertiary" disabled={!impEnv} onClick={() => doImport.mutate(false)}>Dry run</Btn>
              {mayRelease && <Btn kind="tertiary" disabled={!impEnv || !imp?.ok || imp?.applied} onClick={() => doImport.mutate(true)}>Import and ask to go live</Btn>}</div>}
        </Panel>
        {imp && <Table head={[{ label: 'Step', width: '22%' }, { label: 'Result', width: '120px' }, '']}>
          {imp.steps.map((s: any, i: number) => <tr key={i} className="align-top"><Td>{s.step}</Td><Td>{s.ok ? 'passed' : 'blocked'}</Td>
            <Td className="!whitespace-normal break-words py-2 leading-5">{Array.isArray(s.detail) ? (s.detail.length ? s.detail.map(lineText).join(' · ') : 'no changes') : typeof s.detail === 'string' ? s.detail : detailWords(s.detail)}</Td></tr>)}
        </Table>}
      </>)}

      {mkOpen && <Modal title="New release" onClose={() => setMkOpen(false)} onSubmit={() => mk.mutate()} submitLabel="Make release" submitDisabled={!unit} error={mk.error ? (mk.error as any).message : null}>
        <div className="space-y-3">
          <div>{label('Unit')}<Dropdown value={pick || ''} onChange={setPick} options={unitOpts} /></div>
          <Input label="Environment keys it needs (comma separated)" value={envKeys} onChange={setEnvKeys} placeholder="bureau.url, db.results" />
          <Input label="Keys that may differ per environment" value={overr} onChange={setOverr} placeholder="split.verification" />
          <Input label="Note" value={note} onChange={setNote} />
        </div>
      </Modal>}
      {liveOpen && <Modal title={`Put ${liveOpen.name} live`} onClose={() => setLiveOpen(null)} onSubmit={() => live.mutate()} submitLabel="Ask for approval" submitDisabled={!env} error={live.error ? (live.error as any).message : null}>
        <div className="space-y-3">
          <div>{label('Environment')}<Dropdown value={env} onChange={setEnv} options={envOpts} /></div>
          <div><label htmlFor="unit-at" className="block text-[12px] text-[#525252] mb-1.5">Effective at</label><DateTimeField id="unit-at" value={at} onChange={setAt} /></div>
          <Input label="Share of calls in percent (empty = all calls)" value={canary} onChange={(v: string) => setCanary(v.replace(/[^0-9]/g, ''))} />
          <div>{label('Roll back by itself on an alert in the first 30 minutes')}<Dropdown value={auto} onChange={setAuto} options={[{ value: 'no', label: 'No, alert only' }, { value: 'yes', label: 'Yes' }]} /></div>
        </div>
      </Modal>}
    </div>
  );
}
