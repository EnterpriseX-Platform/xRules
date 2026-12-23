'use client';
// Export / Import: the project's configuration as one versioned bundle (a zip of readable YAML, folder per kind,
// file per object — fits a Git repository — or one JSON file). Import shows what would change before it writes.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile, releasesApi } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { PageHead, Panel, Btn, DropZone, Input, fileToBase64, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan, useEnvironment, usePerms } from '@/lib/perms';
import { leavable, rowKey, toImport, whyNot, type ImportRow } from '@/lib/bundle-import';

const KIND_LABEL: Record<string, string> = { words: 'Data', valueSets: 'Lists of values', reasonCodes: 'Reason codes', productSettings: 'Product settings', topics: 'Products', rules: 'Rules', flows: 'Flows', apis: 'REST APIs', testCases: 'Test cases', connections: 'Connections' };
const PARTS = [
  { value: '', label: 'Everything' }, { value: 'decisions', label: 'Products and rules' }, { value: 'data', label: 'Data' },
  { value: 'integration', label: 'Integration' }, { value: 'testing', label: 'Test cases' },
];
const CHANGE: Record<string, string> = { added: 'New', changed: 'Changed', conflict: 'Conflict', unchanged: 'Same', 'not imported': 'Not imported' };

/** What an import leaves as it is here: live settings, and APIs that answer callers. Said before it and after it. */
function Stays({ of }: { of: any }) {
  const rows = [
    ...((of?.keptLive || []) as any[]).map(k => `Live setting ${k.name} for ${k.product} stays ${k.value === null || k.value === undefined ? 'empty' : typeof k.value === 'object' ? JSON.stringify(k.value) : k.value}`),
    ...((of?.keptTunable || []) as string[]).map(n => `${n} stays a live setting`),
    ...((of?.keptApis || []) as any[]).map(a => `API ${a.key}: ${(a.kept || []).join(', ')}`),
  ];
  if (!rows.length) return null;
  return <div className="mt-2 text-[#161616]"><div className="font-semibold">Stays as it is</div><ul className="m-0 p-0 list-none text-[13px]">{rows.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul></div>;
}

export default function BundlesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms(); const can = useCan({ projectId }); const env = useEnvironment(); const qc = useQueryClient();
  const [scope, setScope] = useState('project');
  const [product, setProduct] = useState('');
  const [release, setRelease] = useState('');
  const [parts, setParts] = useState('');
  const [format, setFormat] = useState('zip');
  const [err, setErr] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ name: string; body: any } | null>(null);
  // the rows this import leaves out
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<{ text: string; of: any } | null>(null);

  const { data: live } = useQuery({ queryKey: ['live-params', projectId], queryFn: () => api.get<any>(`/platform/live-params?project_id=${projectId}`) });
  const { data: releases = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => releasesApi.list(projectId) });

  const { data: conns = [] } = useQuery(namesOf('connection', projectId));
  const [pubConn, setPubConn] = useState('');
  const [pubTable, setPubTable] = useState('');
  const publish = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/publish', {
    projectId, connection: pubConn, table: pubTable, releaseId: scope === 'release' ? release : undefined, product: scope === 'product' ? product : undefined, parts: parts || undefined }) });

  const exportNow = () => {
    setErr(null);
    const q = new URLSearchParams({ format });
    if (scope === 'release') q.set('release_id', release); else q.set('project_id', projectId);
    if (scope === 'product') q.set('product', product);
    if (parts) q.set('parts', parts);
    downloadFile(`/platform/ops/export?${q}`, `bundle.${format}`).catch(e => setErr(e.message));
  };

  const preview = useMutation({ meta: { silent: true }, mutationFn: (body: any) => api.post<any>('/platform/ops/preview', { projectId, ...body }), onSuccess: (p: any) => setKeep(new Set(p.rows.filter((r: any) => r.change === 'conflict' && leavable(r)).map(rowKey))) });
  const apply = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/import', { projectId, ...upload!.body, skip: Array.from(keep) }),
    onSuccess: (r: any) => { setDone({ text: `Imported ${r.applied.length} object${r.applied.length === 1 ? '' : 's'} as drafts`, of: r }); setUpload(null); preview.reset(); qc.invalidateQueries(); } });

  const onFile = async (f: File) => {
    setDone(null); setErr(null);
    try {
      const body = /\.zip$/i.test(f.name) ? { zip: await fileToBase64(f) } : /\.ya?ml$/i.test(f.name) ? { bundle: await f.text() } : { bundle: JSON.parse(await f.text()) };
      setUpload({ name: f.name, body }); preview.mutate(body);
    } catch (e: any) { setErr(`${f.name}: ${e.message}`); }
  };

  const p = preview.data;
  const shown = (p?.rows || []).filter((r: any) => r.change !== 'unchanged' || r.note);
  const canExport = perms.capabilities?.export_data !== false;
  const refused = (p?.notAllowed || []) as { kind: string; keys: string[]; why: string }[];
  const canImport = (perms.admin || can('release', 'release') || (['products', 'shared_rules', 'data', 'integration'] as const).some(a => can(a))) && !env.production;

  return (
    <div className="page-pad max-w-[1300px]">
      <PageHead title="Export / Import" />
      {err && <div className="mb-3 text-[14px] text-[#da1e28]">{err}</div>}
      {done && <div className="mb-3 text-[14px]"><div className="text-[#198038]">{done.text}</div><Stays of={done.of} /></div>}

      {canExport && <Panel title="Export" className="mb-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">What</div><Dropdown value={scope} onChange={setScope} options={[{ value: 'project', label: 'This project' }, { value: 'product', label: 'One product' }, { value: 'release', label: 'A release' }]} /></div>
          {scope === 'product' && <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div><Dropdown value={product} onChange={setProduct} options={(live?.products || []).map((x: string) => ({ value: x, label: x }))} /></div>}
          {scope === 'release' && <div><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown value={release} onChange={setRelease} options={(releases as any[]).filter(r => r.manifest?.full).map(r => ({ value: r.id, label: `${r.name} · ${fmtTime(r.createdAt)}` }))} /></div>}
          <div><div className="text-[12px] text-[#525252] mb-1.5">Parts</div><Dropdown value={parts} onChange={setParts} options={PARTS} /></div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Format</div><Dropdown value={format} onChange={setFormat} options={[{ value: 'zip', label: 'YAML files (zip)' }, { value: 'json', label: 'One JSON file' }]} /></div>
        </div>
        <Btn onClick={exportNow} disabled={(scope === 'product' && !product) || (scope === 'release' && !release)}>Export</Btn>
      </Panel>}

      {(perms.admin || can('integration') || can('release', 'release')) && (
        <Panel title="Publish to a database" className="mb-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 mb-4">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Connection</div><Dropdown value={pubConn} onChange={setPubConn} options={(conns as any[]).map((c: any) => ({ value: c.slug, label: c.name, hint: c.type }))} /></div>
            <Input id="pub-table" label="Table" mono value={pubTable} onChange={setPubTable} placeholder="demo.rule_bundles" />
          </div>
          {publish.error && <div className="mb-3 text-[14px] text-[#da1e28]">{String((publish.error as any).message)}</div>}
          {publish.data && <div className="mb-3 text-[14px]">Published version <span className="font-semibold">{publish.data.version}</span> to {publish.data.table} · checksum <span className="font-mono text-[13px]">{String(publish.data.checksum).slice(0, 16)}</span> · {Object.entries(publish.data.objectCounts || {}).map(([k, n]) => `${n} ${(KIND_LABEL[k] || k).toLowerCase()}`).join(', ')}</div>}
          <Btn onClick={() => publish.mutate()} disabled={!pubConn || !pubTable || publish.isPending || (scope === 'product' && !product) || (scope === 'release' && !release)}>{publish.isPending ? 'Publishing' : 'Publish'}</Btn>
        </Panel>
      )}

      {canImport && (
        <Panel title="Import">
          {!upload && <DropZone onFile={onFile} accept=".zip,.json,.yaml,.yml" label="Drop a bundle (.zip, .json or .yaml) here or click to choose" />}
          {preview.error && <div className="mt-3 text-[14px] text-[#da1e28]">{String((preview.error as any).message)}</div>}
          {upload && p && (
            <>
              <div className="text-[14px] mb-3">
                <span className="font-semibold">{upload.name}</span> · from {p.source?.project || 'unknown'}{p.source?.environment ? ` (${p.source.environment})` : ''}{p.source?.release ? ` · release ${p.source.release}` : ''} · exported {fmtTime(p.exportedAt)}
                <div className="mt-1 text-[#525252]">{p.summary.added} new · {p.summary.changed} changed · {p.summary.conflict} conflicts · {p.summary.unchanged} the same{p.summary.notImported ? ` · ${p.summary.notImported} not imported` : ''}</div>
                {p.leftOut > 0 && <div className="mt-2 text-[#da1e28]">This file is not complete: {p.leftOut} shared rule{p.leftOut === 1 ? '' : 's'} left out, as the person who exported it cannot view {p.leftOut === 1 ? 'it' : 'them'}</div>}
                <Stays of={p} />
                {(p.envValues || []).length > 0 && <div className="mt-3">
                  <div className="text-[14px] font-semibold mb-1">Values per environment</div>
                  <table className="w-full text-[13px] table-fixed"><thead><tr className="bg-[#e0e0e0] text-left"><th className="h-8 px-3">Environment</th><th className="px-3">Value</th><th className="px-3">In the package</th><th className="px-3">Here now</th></tr></thead>
                    <tbody>{(p.envValues as any[]).flatMap((e: any) => e.values.map((v: any) => <tr key={e.environment + v.key} className="border-t border-[#e0e0e0]"><td className="h-8 px-3">{e.environment}{e.existsHere ? '' : ' (not here)'}</td><td className="px-3 truncate">{v.key}</td><td className="px-3 truncate">{JSON.stringify(v.incoming)}</td><td className={`px-3 truncate ${JSON.stringify(v.here) !== JSON.stringify(v.incoming) ? 'text-[#8a3800]' : ''}`}>{v.here === null ? '—' : JSON.stringify(v.here)}</td></tr>))}</tbody></table>
                </div>}
              </div>
              {shown.length > 0 && (
                <table className="w-full text-[14px] border-collapse mb-4">
                  <thead><tr className="bg-[#f4f4f4] text-[12px] font-semibold text-[#525252] text-left"><th className="px-4 h-10">What</th><th className="px-4">Name</th><th className="px-4">Change</th><th className="px-4 w-[110px]">Leave out</th></tr></thead>
                  <tbody>{shown.map((r: any) => { const k = rowKey(r as ImportRow); const can = leavable(r); const why = whyNot(r); return (
                    <tr key={k} className="border-b border-[#e0e0e0]">
                      <td className="px-4 h-10">{KIND_LABEL[r.kind] || r.kind}</td>
                      <td className="px-4 font-mono text-[13px]">{r.key}</td>
                      <td className={`px-4 ${r.change === 'conflict' ? 'text-[#da1e28]' : r.change === 'added' ? 'text-[#198038]' : ''}`}>{CHANGE[r.change]}{r.fields?.length ? `: ${r.fields.join(', ')}` : ''}{why ? <div className="text-[13px] text-[#da1e28] break-words">{why}</div> : r.note ? <div className="text-[12px] text-[#525252]">{r.note}</div> : null}</td>
                      <td className="px-4">{can && <input type="checkbox" className="h-4 w-4 accent-[#161616]" aria-label={`Leave out ${r.key}`} checked={keep.has(k)} onChange={e => { const n = new Set(keep); e.target.checked ? n.add(k) : n.delete(k); setKeep(n); }} />}</td>
                    </tr>); })}</tbody>
                </table>
              )}
              {apply.error && <div className="mb-3 text-[14px] text-[#da1e28]">{String((apply.error as any).message)}</div>}
              <div className="flex gap-2">
                <Btn onClick={() => apply.mutate()} disabled={apply.isPending || !toImport(shown, keep).length}>{apply.isPending ? 'Importing' : 'Import as drafts'}</Btn>
                <Btn kind="secondary" onClick={() => { setUpload(null); preview.reset(); }}>Cancel</Btn>
              </div>
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
