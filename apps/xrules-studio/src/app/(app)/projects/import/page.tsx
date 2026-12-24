'use client';
// Import rules: an Excel workbook of decision tables, a DMN file or the export of another engine. The file is read as soon as it
// is dropped; what was read is checked, the project is made, and the old test cases are run against it. Also exports a product as DMN 1.3.
// ?project= opens what was imported into a project, ?product= the product to show first; another file is then added beside its products.
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Btn, Notice, Tag, Table, Td, Input, Panel, DropZone, fileToBase64, pct } from '@/components/pipeline/ui';
import { api, downloadFile } from '@/lib/api';
import { Empty, TabRow } from '@/components/ui/frame';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Pairing, type LegacyField } from './Pairing';
import { SignOff, type Signed } from './SignOff';
import { TablesFound, type TableRead, type Told } from './TablesFound';

type Row = { source: string; kind: string; target: string; status: 'mapped' | 'partial' | 'unmapped' | 'not run'; note?: string };
type Preview = { importer: { key: string; name: string }; name: string; summary: any; report: Row[]; topics: { name: string; steps: { name: string; rules: { name: string; type: string }[] }[] }[]; reference: { name: string; rows: number }[]; tables?: TableRead[]; fields?: LegacyField[]; fieldsLeft?: number; cases?: number };
type Imported = { projectId: string; topics: { topicId: string; name: string; rules: number }[]; summary: any };
type ByRule = { ruleId: string | null; name: string; kind: 'rule' | 'flow' | null; cases: number; checks: number; pass: number; failed: number; lines: { line: number; differences: number }[] };
type ByReason = { code: string; both: number; onlyOld: number; onlyNew: number; rule: string | null };
type Done = { projectId: string; topics: { id: string; name: string; migration: any; compare: Compare | null; signoff?: Signed | null; canSign?: boolean }[] };
// what a comparison made before these were counted does not have is optional
type Compare = { left?: number; kept?: boolean; byRule?: ByRule[]; byReason?: ByReason[]; skipped?: { what: string; cases: number; times: number }[]; cases: number; casesAllPass: number; checks: number; pass: number; ms: number; byField: Record<string, { pass: number; total: number }>; groups: Record<string, { cases: number; allPass: number; checks: number; pass: number }>; rows: { name: string; checks: number; pass: number; error?: string | null; diffs: { field: string; got: any; want: any }[] }[] };

const readText = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = rej; r.readAsText(f); });
const show = (v: any) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.join(':') : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function ImportPage() {
  const qc = useQueryClient(); const router = useRouter();
  const { data: importers = [] } = useQuery({ queryKey: ['migrate-importers'], queryFn: () => api.get<any[]>('/migrate/importers') });
  const { data: ai } = useQuery({ queryKey: ['migrate-ai'], queryFn: () => api.get<{ connected: boolean; message?: string; model?: string }>('/migrate/ai') });
  const [file, setFile] = useState<{ name: string; base64: string; size: number } | null>(null);
  const [fieldMap, setFieldMap] = useState<{ name: string; map: any } | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState(''); const [told, setTold] = useState<Told>({});
  const [projectId, setProjectId] = useState<string | null>(null); const [product, setProduct] = useState<string | null>(null);
  useEffect(() => { const q = new URLSearchParams(window.location.search); const p = q.get('project'); if (p) { setProjectId(p); setProduct(q.get('product')); } }, []);
  const { data: done, error: notRead } = useQuery({ queryKey: ['migrate-project', projectId], enabled: !!projectId, queryFn: () => api.get<Done>(`/migrate/projects/${projectId}`) });
  // a project shows what was imported into it; the file has its place when it is asked for, or when nothing was imported yet
  const [adding, setAdding] = useState<boolean | null>(null);
  const open = !projectId || (adding ?? (!!done && !done.topics.some(t => t.migration || t.compare)));

  type Sent = { file: { name: string; base64: string }; map?: any; told: Told };
  const now = (o: Partial<Sent> = {}): Sent => ({ file: file!, map: fieldMap?.map, told, ...o });
  const body = (x: Sent) => ({ ...(projectId && { projectId }), base64: x.file.base64, fileName: x.file.name, name: name.trim() || undefined, fieldMap: x.map || Object.keys(x.told).length ? { ...x.map, ...(Object.keys(x.told).length && { tables: x.told }) } : undefined });
  const preview = useMutation({ mutationFn: (x: Sent) => api.post<Preview>('/migrate/preview', body(x)), meta: { silent: true } });
  // What is on the page is what will be made: a change counts once the file was read with it. Only the last reading is listened to.
  const look = (x: Sent, then?: () => void) => { setErr(null); preview.mutate(x, { onSuccess: then }); };
  const wrong = err || (open && preview.error ? preview.error.message || 'Could not read the file' : notRead ? notRead.message || 'Could not read what was imported' : null);
  const dropped = useRef<File | null>(null);
  const takeFile = async (f: File) => {
    dropped.current = f; const x = { name: f.name, size: f.size, base64: await fileToBase64(f) }; if (dropped.current !== f) return;
    setP(undefined); setTold({}); setFilter(''); setFile(x); look(now({ file: x, told: {} }));
  };
  const takeMap = async (f: File) => {
    let map: any; try { map = JSON.parse(await readText(f)); } catch { setErr(`${f.name} is not a JSON field map`); return; }
    const keep = () => setFieldMap({ name: f.name, map }); if (file) look(now({ map }), keep); else { setErr(null); keep(); }
  };
  const create = useMutation({ mutationFn: () => api.post<Imported>('/migrate/import', body(now())), onSuccess: r => {
    const made = r.topics[0]?.topicId || null; setErr(null); setProjectId(r.projectId); setProduct(made); setAdding(false); setFilter('');
    router.replace(`/projects/import?project=${r.projectId}${made ? `&product=${made}` : ''}`, { scroll: false });
    for (const queryKey of [['projects'], ['topics'], ['migrate-project']]) qc.invalidateQueries({ queryKey });
  }, onError: (e: any) => setErr(e?.message || 'Import failed') });

  // the last thing read stays on the page while the same file is read again
  const [p, setP] = useState<Preview | undefined>(); useEffect(() => { if (preview.data) setP(preview.data); }, [preview.data]);
  const another = () => { dropped.current = null; preview.reset(); setP(undefined); setFile(null); setFieldMap(null); setTold({}); setName(''); setErr(null); setFilter(''); setAdding(true); };
  // the report of the product that was asked for, else of the last one imported
  const from = useMemo(() => {
    const asked = done?.topics.find(t => t.id === product); if (asked?.migration || asked?.compare) return asked;
    return (done?.topics || []).filter(t => t.migration).sort((a, b) => String(b.migration.at).localeCompare(String(a.migration.at)))[0];
  }, [done, product]);
  // what the old cases met and the import does not run is part of the report
  const skipped = useMemo(() => (open ? [] : (from?.compare?.skipped || []).map((x): Row => ({ source: x.what, kind: 'met by the cases', target: '-', status: 'not run', note: `${x.cases} ${x.cases === 1 ? 'case' : 'cases'}, ${x.times} times` }))), [open, from]);
  const rows = useMemo(() => [...skipped, ...((p?.report || (!open && from?.migration?.report) || []) as Row[])], [p, open, from, skipped]);
  const sum = p?.summary || (!open && from?.migration?.summary) || null;
  // what does not run comes first, then what was not read; when everything was, there is nothing to look for
  const on = filter || (skipped.length ? 'Not run' : sum?.unmapped ? 'Unmapped' : sum?.partial ? 'Partial' : 'All');
  const shown = rows.filter(r => on === 'All' || r.status === on.toLowerCase());

  return (
    <PageContent>
      <PageHead title="Import rules" sub={!projectId && !file ? 'Drop a file to start' : undefined} primary={open && <Btn disabled={!p || !p.topics.length || preview.isPending || create.isPending} onClick={() => create.mutate()}>{projectId ? (create.isPending ? 'Adding to project' : 'Add to project') : create.isPending ? 'Creating project' : 'Create project'}</Btn>}
        actions={projectId ? !open && <Btn kind="ghost" onClick={another}>Import another file</Btn> : <Link href="/projects/templates" className="h-9 px-3.5 rounded inline-flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Start from a template</Link>} />
      {wrong && <div className="mb-4"><Notice kind="error">{wrong}</Notice></div>}

      {open && (
        <div className="max-w-[760px] mb-8">
          <Panel title="File">
            <div className="space-y-4">
              <DropZone accept=".xlsx,.xlsm,.csv,.xml,.dmn,.srl,.zip" onFile={takeFile}
                label={file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)${preview.isPending ? ', reading' : ''}. Drop another file to replace it` : 'Drop an Excel workbook, a DMN file or a strategy design export here, or click to choose'} />
              <Input label={projectId ? 'Product name' : 'Project name'} id="imp-name" value={name} onChange={setName} placeholder={p?.name || 'Imported rules'} />
              <MoreOptions open={!!fieldMap}>
                {!p?.tables && <DropZone accept=".json" onFile={takeMap}
                  label={fieldMap ? `Field map: ${fieldMap.name} (${(fieldMap.map?.inputs || []).length} inputs, ${(fieldMap.map?.outputs || []).length} outputs)` : 'Field map: drop a JSON file that pairs your data with the legacy data names'} />}
                <div className="text-[13px] text-[#525252]">{ai?.connected ? `An AI model helps to pair the fields: ${ai.model}` : 'Fields are paired without an AI model: none is connected'}</div>
              </MoreOptions>
            </div>
          </Panel>
        </div>
      )}

      {projectId && done && !(open && file) && <Results done={done} first={product} />}

      {open && p?.tables && p.tables.length > 0 && (
        <section className="mb-8">
          <h2 className="text-[20px] leading-7 mb-3">Tables{p.cases ? ` · ${p.cases} test cases` : ''}</h2>
          <TablesFound tables={p.tables} told={told} busy={preview.isPending} onTell={t => look(now({ told: t }), () => setTold(t))} />
        </section>
      )}

      {open && projectId && file && p?.fields && p.fields.length > 0 && !p.tables && (
        // what was chosen belongs to one file and one map
        <Pairing key={`${file.name}:${file.size}:${JSON.stringify(fieldMap?.map)}`} projectId={projectId} fields={p.fields} left={p.fieldsLeft} map={fieldMap?.map} busy={preview.isPending}
          onUse={map => look(now({ map }), () => setFieldMap(map && { name: fieldMap?.name || 'paired below', map }))} />
      )}

      {(p || sum) && (
        <section className="mb-8">
          <h2 className="text-[20px] leading-7 mb-3">Mapping report{p ? ` · ${p.importer.name}` : ''}</h2>
          {p && (
            <div className="mb-4 text-[14px]">
              {p.topics.map(t => <div key={t.name}><span className="text-[#161616]">{t.name}</span>: {t.steps.map(s => s.name).join(', then ')}</div>)}
              {sum.tables > 0 && <div className="text-[#525252]">{sum.tables} tables to read</div>}
            </div>
          )}
          <TabRow tab={on} onTab={setFilter} tabs={[{ key: 'Not run', label: 'Not run', count: skipped.length, hidden: !skipped.length }, { key: 'Unmapped', label: 'Unmapped', count: sum.unmapped }, { key: 'Partial', label: 'Partial', count: sum.partial }, { key: 'Mapped', label: 'Mapped', count: sum.mapped }, { key: 'All', label: 'All', count: rows.length }]} />
          <div className="mt-4" />
          <Table head={['Source element', 'Kind', 'Becomes', 'Status', 'Note']} empty={shown.length ? null : <Empty>{on === 'All' ? 'Nothing was read from the file' : `Nothing ${on.toLowerCase()}`}</Empty>}>
            {shown.slice(0, 400).map((r, i) => <tr key={i}><Td className="max-w-[320px]"><div className="truncate" title={r.source}>{r.source}</div></Td><Td>{r.kind}</Td><Td className="max-w-[260px]"><div className="truncate" title={r.target}>{r.target}</div></Td><Td><Tag tone={r.status === 'mapped' ? 'green' : r.status === 'partial' ? 'orange' : 'red'}>{r.status}</Tag></Td><Td className="max-w-[280px]"><div className="truncate" title={r.note}>{r.note || ''}</div></Td></tr>)}
          </Table>
          {shown.length > 400 && <div className="text-[13px] text-[#6f6f6f] mt-2">First 400 of {shown.length} rows</div>}
          <details className="mt-4"><summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">Counts by kind</summary>
            <Table head={['Kind', ...['Mapped', 'Partial', 'Unmapped'].map(label => ({ label, right: true }))]}>
              {Object.entries(sum.kinds as Record<string, any>).map(([k, v]) => <tr key={k}><Td>{k}</Td><Td className="text-right">{v.mapped}</Td><Td className="text-right">{v.partial}</Td><Td className="text-right">{v.unmapped}</Td></tr>)}
            </Table>
          </details>
        </section>
      )}

      {importers.length > 0 && <details id="formats" className="mb-8">
        <summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">What can be read, and how</summary>
        <div className="max-w-[760px] pt-2">{importers.map((i: any) => (
          <div key={i.key} className="mb-4">
            <h2 className="text-[14px] font-semibold text-[#161616] mb-1">{i.name}<span className="font-normal text-[#525252]"> {i.formats.join(' ')}{i.ready ? '' : ' · planned'}</span></h2>
            <ul className="list-disc pl-5 text-[14px] text-[#393939] space-y-1">{i.assumptions.map((a: string, k: number) => <li key={k}>{a}</li>)}</ul>
          </div>
        ))}</div>
      </details>}
    </PageContent>
  );
}

function Results({ done, first }: { done: Done; first: string | null }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const [only, setOnly] = useState('Differences'); const [keep, setKeep] = useState(false);
  const topics = [...done.topics].sort((a, b) => Number(b.id === first) - Number(a.id === first));
  const run = useMutation({
    mutationFn: ({ topicId, ...b }: { topicId: string; cases?: any[]; base64?: string; fileName?: string; keep: boolean }) => api.post<Compare>(`/migrate/topics/${topicId}/compare`, b),
    onSuccess: (_r, x) => { setErr(null); qc.invalidateQueries({ queryKey: ['migrate-project'] }); if (x.keep) qc.invalidateQueries({ queryKey: ['topic-tests', x.topicId] }); }, onError: (e: any) => setErr(e?.message || 'Compare failed'),
  });
  return (
    <section className="mb-8 space-y-6">
      {err && <Notice kind="error">{err}</Notice>}
      {topics.map(t => {
        const c = run.data && run.variables?.topicId === t.id ? run.data : t.compare;
        // a comparison made before rules and reasons were counted has no such tabs
        const tabs = [{ key: 'Differences', label: 'Differences' }, { key: 'All', label: 'All' }, { key: 'By rule', label: 'By rule', hidden: !c?.byRule }, { key: 'By reason', label: 'By reason', hidden: !c?.byReason }, { key: 'By field', label: 'By field' }, { key: 'By case group', label: 'By case group' }];
        const tab = tabs.some(x => x.key === only && !x.hidden) ? only : 'Differences';
        const rows = (c?.rows || []).filter(r => tab === 'All' || r.diffs.length || r.error);
        return (
          <Panel key={t.id} title={t.name} actions={<span className="flex gap-4 text-[14px]">
            <Link href={`/p/${done.projectId}/topics/${t.id}`} className="text-[#0f62fe] hover:underline">Open product</Link>
            {t.migration && <button type="button" onClick={() => downloadFile(`/migrate/topics/${t.id}/report.xlsx`, `${t.name} conversion.xlsx`).catch((e: any) => setErr(e?.message || 'Could not make the report'))} className="text-[#0f62fe] hover:underline">Download report</button>}
            <button type="button" onClick={async () => { const x = await fetchDmn(t.id); if (x) download(`${t.name}.dmn`, x); else setErr('Could not export DMN'); }} className="text-[#0f62fe] hover:underline">Export DMN</button>
          </span>}>
            <div className="space-y-4">
              {t.migration && <div className="text-[14px] text-[#525252]">From {t.migration.file || t.migration.importerName} · {t.migration.summary?.mapped} mapped · {t.migration.summary?.partial} partial · {t.migration.summary?.unmapped} unmapped</div>}
              {t.migration && <SignOff topicId={t.id} last={t.signoff} can={t.canSign} />}
              <DropZone accept=".xlsx,.csv,.json" onFile={async f => { if (/\.(xlsx|csv)$/i.test(f.name)) { run.mutate({ topicId: t.id, keep, base64: await fileToBase64(f), fileName: f.name }); return; } try { const cases = JSON.parse(await readText(f)); run.mutate({ topicId: t.id, keep, cases: Array.isArray(cases) ? cases : cases.cases || [] }); } catch { setErr(`${f.name} is not a JSON list of cases`); } }}
                label={run.isPending && run.variables?.topicId === t.id ? 'Running the cases' : 'Run the old test cases: drop an Excel or CSV file whose answers stand under "Expected …", or a JSON list (name, input, expected)'} />
              <label className="h-10 flex items-center gap-2 text-[14px] cursor-pointer"><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} />Keep as test cases</label>
              {c && (
                <>
                  <div className="text-[14px] text-[#161616] tabular-nums">{c.casesAllPass} of {c.cases} cases match in full <span className="text-[#525252]">· {c.pass} of {c.checks} checks ({pct(c.pass, c.checks)}%) · ran in {(c.ms / 1000).toFixed(1)} s</span></div>
                  {!!c.left && <div className="text-[14px] text-[#161616] tabular-nums">{c.left.toLocaleString()} more {c.left === 1 ? 'case' : 'cases'} in the file {c.left === 1 ? 'was' : 'were'} not run</div>}
                  <TabRow tabs={tabs} tab={tab} onTab={setOnly} />
                  {(tab === 'Differences' || tab === 'All') && <><Table head={['Case', 'Checks', 'Field', 'Import', 'Expected']} empty={rows.length ? null : <Empty>No differences</Empty>}>
                    {rows.slice(0, 300).flatMap(r => (r.error ? [{ field: 'error', got: r.error, want: '' }] : r.diffs.length ? r.diffs : [{ field: '', got: '', want: '' }]).map((d, i) => (
                      <tr key={r.name + i}><Td className={`max-w-[240px] !whitespace-normal break-words ${i ? 'text-[#6f6f6f]' : ''}`}>{r.name}</Td><Td>{i ? '' : `${r.pass} / ${r.checks}`}</Td><Td>{d.field}</Td><Td className="max-w-[280px] truncate">{show(d.got)}</Td><Td className="max-w-[280px] truncate">{show(d.want)}</Td></tr>
                    )))}
                  </Table>
                  {rows.length > 300 && <div className="text-[13px] text-[#6f6f6f]">First 300 of {rows.length} cases</div>}</>}
                  {tab === 'By rule' && <Table head={['Rule', ...['Cases', 'Checks', 'Match', 'Differences'].map(label => ({ label, right: true })), ...(c.byRule!.some(r => r.lines.length) ? ['Lines that differ'] : [])]} empty={c.byRule!.length ? null : <Empty>No checks</Empty>}>
                    {c.byRule!.map(r => <tr key={r.ruleId || r.name}><Td className="max-w-[320px] !whitespace-normal break-words">{r.ruleId && r.kind ? <Link href={`/p/${done.projectId}/${r.kind === 'flow' ? 'flows' : 'rules'}/${r.ruleId}`} className="text-[#0f62fe] hover:underline">{r.name}</Link> : r.name}{r.failed > 0 && <span className="ml-2"><Tag tone="red">failed in {r.failed} {r.failed === 1 ? 'case' : 'cases'}</Tag></span>}</Td>
                      <Td className="text-right">{r.cases}</Td><Td className="text-right">{r.pass} / {r.checks}</Td><Td className="text-right">{pct(r.pass, r.checks)}%</Td><Td className="text-right">{r.checks - r.pass}</Td>{c.byRule!.some(x => x.lines.length) && <Td className="max-w-[280px] !whitespace-normal">{r.lines.slice(0, 8).map(l => `${l.line} (${l.differences})`).join(', ')}{r.lines.length > 8 ? ` and ${r.lines.length - 8} more` : ''}</Td>}</tr>)}
                  </Table>}
                  {tab === 'By reason' && <Table head={['Reason', ...['Both', 'Expected only', 'Import only'].map(label => ({ label, right: true })), 'Rule']} empty={c.byReason!.length ? null : <Empty>No reasons to compare</Empty>}>
                    {c.byReason!.map(r => <tr key={r.code}><Td>{r.code}</Td><Td className="text-right">{r.both}</Td><Td className="text-right">{r.onlyOld}</Td><Td className="text-right">{r.onlyNew}</Td><Td className="max-w-[320px] !whitespace-normal break-words">{r.rule || ''}</Td></tr>)}
                  </Table>}
                  {tab === 'By field' && <Table head={['Field', ...['Match', 'Of', '%'].map(label => ({ label, right: true }))]}>
                    {Object.entries(c.byField).sort((a, b) => a[1].pass / a[1].total - b[1].pass / b[1].total).map(([f, v]) => <tr key={f}><Td>{f}</Td><Td className="text-right">{v.pass}</Td><Td className="text-right">{v.total}</Td><Td className="text-right">{pct(v.pass, v.total)}%</Td></tr>)}
                  </Table>}
                  {tab === 'By case group' && <Table head={['Case group', ...['Cases', 'Cases in full', 'Checks', 'Match'].map(label => ({ label, right: true }))]}>
                    {Object.entries(c.groups).map(([g, v]) => <tr key={g}><Td>{g}</Td><Td className="text-right">{v.cases}</Td><Td className="text-right">{v.allPass}</Td><Td className="text-right">{v.pass} / {v.checks}</Td><Td className="text-right">{pct(v.pass, v.checks)}%</Td></tr>)}
                  </Table>}
                </>
              )}
            </div>
          </Panel>
        );
      })}
    </section>
  );
}

async function fetchDmn(topicId: string): Promise<string | null> {
  try { return (await api.get<{ xml: string }>(`/migrate/topics/${topicId}/dmn-text`)).xml; } catch { return null; }
}
function download(name: string, text: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/xml' })); a.download = name.replace(/[^\w.-]+/g, '_'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
