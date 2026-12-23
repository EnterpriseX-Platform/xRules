'use client';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { PageHead, Table, Td, Tag, Btn, Input, TextArea, Panel, Notice, DropZone, fileToBase64, fmtTime, pct, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { BULK_STATUS as STATUS } from '@/components/pipeline/status';
import { useCan, usePerms } from '@/lib/perms';


export default function BulkPage() {
  const perms = usePerms();
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId });
  const mayRun = perms.capabilities?.run_bulk !== false && (['products', 'shared_rules', 'models', 'data', 'integration'] as const).some(a => can(a));
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({ name: '', targetType: 'decision_flow', target: '', sourceKind: 'file', dataset: '', rowsJson: '', mapping: '', concurrency: '8', connection: '', sql: '', wbOn: 'no', wbConnection: '', wbTable: '', wbKey: '', wbColumns: '' });
  const [file, setFile] = useState<File | null>(null);
  const { data: runs = [] } = useQuery({ queryKey: ['bulk', projectId], queryFn: () => api.get<any[]>(`/platform/bulk?project_id=${projectId}`), refetchInterval: 3000 });
  const { data: flows = [] } = useQuery(namesOf('flow', projectId));
  const { data: rules = [] } = useQuery(namesOf('rule', projectId));
  const { data: setNames } = useQuery({ queryKey: ['data-sets', projectId, 'names'], queryFn: () => api.get<any[]>(`/data/datasets?project_id=${projectId}&names=1`) });
  const { data: setsFull } = useQuery({ queryKey: ['data-sets', projectId], queryFn: () => api.get<any[]>(`/data/datasets?project_id=${projectId}`) });
  const sets = withDetails<any>(setNames, setsFull).filter(d => d.canView);   // a run gives the rows back: only what the person may view
  const { data: topics = [] } = useQuery(namesOf('topic', projectId));
  const { data: conns = [] } = useQuery(namesOf('connection', projectId));
  const connOptions = (conns as any[]).map((c: any) => ({ value: c.slug, label: c.name, hint: c.type }));
  const sourceConns = connOptions.filter((_, i) => (conns as any[])[i].canView !== false);   // the rows of a query come back too
  const targets = f.targetType === 'topic' ? (topics as any[]).map((t: any) => ({ value: t.id, label: t.name, hint: t.product || undefined })) : f.targetType === 'rule' ? rules.map(r => ({ value: r.slug || r.id, label: r.name })) : (flows as any[]).filter(x => x.kind === 'decision').map(x => ({ value: x.slug, label: x.name }));
  const create = useMutation({
    mutationFn: async () => {
      const source = f.sourceKind === 'file' ? { kind: 'file', name: file!.name, contentBase64: await fileToBase64(file!) }
        : f.sourceKind === 'dataset' ? { kind: 'dataset', dataset: f.dataset }
        : f.sourceKind === 'sql' ? { kind: 'sql', connection: f.connection, sql: f.sql } : { kind: 'rows', rows: JSON.parse(f.rowsJson) };
      const writeBack = f.wbOn === 'yes' ? { connection: f.wbConnection, table: f.wbTable, key: f.wbKey ? f.wbKey.split(',').map((x: string) => x.trim()).filter(Boolean) : undefined, columns: JSON.parse(f.wbColumns) } : undefined;
      return api.post<any>('/platform/bulk', { projectId, name: f.name || undefined, targetType: f.targetType, target: f.target, source, mapping: f.mapping ? JSON.parse(f.mapping) : undefined, concurrency: Number(f.concurrency) || 8, writeBack });
    },
    onSuccess: r => router.push(`/p/${projectId}/bulk/${r.id}`),
  });
  return (
    <div className="page-pad">
      <PageHead title="Backtests" actions={mayRun ? (<Btn onClick={() => setOpen(true)}>New backtest</Btn>) : undefined} />
      {open && (
        <Modal title="New backtest" onClose={() => setOpen(false)} wide onSubmit={() => create.mutate()} submitLabel="Start run" submitDisabled={!f.target || create.isPending || (f.sourceKind === 'file' && !file) || (f.sourceKind === 'sql' && (!f.connection || !f.sql)) || (f.wbOn === 'yes' && (!f.wbConnection || !f.wbTable || !f.wbColumns))} error={create.error ? String((create.error as any).message) : null}>
          <div className="grid gap-4 md:grid-cols-3">
            <Input id="b-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="Check all FY2571 requests" />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Run against</div><Dropdown value={f.targetType} onChange={v => setF({ ...f, targetType: v, target: '' })} options={[{ value: 'topic', label: 'Product' }, { value: 'decision_flow', label: 'Flow' }, { value: 'rule', label: 'Rule' }]} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">Target (latest published version)</div><Dropdown value={f.target} onChange={v => setF({ ...f, target: v })} options={targets} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">Input data</div><Dropdown value={f.sourceKind} onChange={v => setF({ ...f, sourceKind: v })} options={[{ value: 'file', label: 'Excel / CSV file' }, { value: 'dataset', label: 'Data set' }, { value: 'sql', label: 'Database query' }, { value: 'rows', label: 'Paste JSON' }]} /></div>
            {f.sourceKind === 'sql' && <div><div className="text-[12px] text-[#525252] mb-1.5">Connection</div><Dropdown value={f.connection} onChange={v => setF({ ...f, connection: v })} options={sourceConns} /></div>}
            {f.sourceKind === 'dataset' && <div><div className="text-[12px] text-[#525252] mb-1.5">Data set</div><Dropdown value={f.dataset} onChange={v => setF({ ...f, dataset: v })} options={sets.map(d => ({ value: d.slug!, label: d.slug!, hint: d.rowCount == null ? undefined : `${d.rowCount} rows` }))} /></div>}
            <Input id="b-conc" label="Concurrency (rows)" mono value={f.concurrency} onChange={(v: string) => setF({ ...f, concurrency: v })} />
          </div>
          <div className="mt-4">
            {f.sourceKind === 'file' && <DropZone accept=".xlsx,.csv" onFile={setFile} label={file ? `${file.name} (${Math.round(file.size / 1024)} KB) — drop another file to replace` : 'Drop an Excel / CSV file here or click to choose'} />}
            {f.sourceKind === 'sql' && <TextArea id="b-sql" label="SQL (SELECT only)" rows={5} value={f.sql} onChange={(v: string) => setF({ ...f, sql: v })} />}
            {f.sourceKind === 'rows' && <TextArea id="b-rows" label="Rows (JSON array)" rows={6} value={f.rowsJson} onChange={(v: string) => setF({ ...f, rowsJson: v })} />}
          </div>
          <div className="mt-4 grid gap-4 md:grid-cols-3">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Write results to a table</div><Dropdown value={f.wbOn} onChange={v => setF({ ...f, wbOn: v })} options={[{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }]} /></div>
            {f.wbOn === 'yes' && <div><div className="text-[12px] text-[#525252] mb-1.5">Results connection</div><Dropdown value={f.wbConnection} onChange={v => setF({ ...f, wbConnection: v })} options={connOptions} /></div>}
            {f.wbOn === 'yes' && <Input id="b-wbt" label="Table" mono value={f.wbTable} onChange={(v: string) => setF({ ...f, wbTable: v })} placeholder="demo.decision_results" />}
            {f.wbOn === 'yes' && <Input id="b-wbk" label="Key columns" mono value={f.wbKey} onChange={(v: string) => setF({ ...f, wbKey: v })} placeholder="application_id" />}
          </div>
          {f.wbOn === 'yes' && <div className="mt-4"><TextArea id="b-wbc" label="Columns (JSON: column → {{input.field}}, {{output.field}}, {{traceId}}, {{trace}}, {{runId}}, {{version}}, {{decidedAt}})" rows={5} value={f.wbColumns} onChange={(v: string) => setF({ ...f, wbColumns: v })} /></div>}
          <div className="mt-4"><TextArea id="b-map" label="Column → input mapping (JSON with {{column}} · leave empty if columns already match the input)" rows={5} value={f.mapping} onChange={(v: string) => setF({ ...f, mapping: v })} /></div>
        </Modal>
      )}
      <Table head={['Name', 'Target', 'Status', 'Progress', 'Passed / failed / errors', 'Started']} empty={!runs.length ? <div className="px-4 py-8 text-[14px] text-[#525252]">No backtests yet{mayRun && <div className="mt-3"><Btn kind="tertiary" onClick={() => setOpen(true)}>New backtest</Btn></div>}</div> : null}>
        {runs.map((r: any) => (
          <tr key={r.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(`/p/${projectId}/bulk/${r.id}`)}>
            <Td><span className="font-semibold">{r.name || r.id.slice(0, 8)}</span></Td>
            <Td>{r.targetType === 'topic' ? 'Product' : r.targetType === 'rule' ? 'Rule' : 'Flow'}{r.targetType === 'topic' ? '' : r.targetVersion ? ` v${r.targetVersion}` : ' (draft)'}</Td>
            <Td><Tag tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Tag></Td>
            <Td><div className="w-40 h-2 bg-[#e0e0e0]"><div className="h-2 bg-[#0f62fe]" style={{ width: `${pct(r.processed, r.total)}%` }} /></div><div className="text-[12px] text-[#525252] mt-1 tabular-nums">{r.processed.toLocaleString()} / {r.total.toLocaleString()}</div></Td>
            <Td mono>{r.passed.toLocaleString()} / {r.failed.toLocaleString()} / {r.errored.toLocaleString()}</Td>
            <Td>{fmtTime(r.createdAt)}</Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
