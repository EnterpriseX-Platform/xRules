'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { PageHead, Table, Td, Tag, Btn, Input, TextArea, DropZone, fileToBase64, fmtTime, pct, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty } from '@/components/ui/frame';
import { BULK_STATUS as STATUS } from '@/components/pipeline/status';
import { useCan, usePerms } from '@/lib/perms';

const KIND: Record<string, string> = { topic: 'Product', rule: 'Rule', decision_flow: 'Flow' };
const json = (what: string, text: string) => { try { return JSON.parse(text); } catch { throw new Error(`${what}: not valid JSON`); } };
/** What came out, or how far it is. */
const resultOf = (r: any): string => (['QUEUED', 'RUNNING', 'PAUSED'].includes(r.status) ? `${r.processed.toLocaleString()} of ${r.total.toLocaleString()} rows (${pct(r.processed, r.total)}%)`
  : `${r.passed.toLocaleString()} passed, ${r.failed.toLocaleString()} failed${r.errored ? `, ${r.errored.toLocaleString()} error${r.errored === 1 ? '' : 's'}` : ''}`);

export default function BulkPage() {
  const perms = usePerms();
  const { projectId } = useParams<{ projectId: string }>();
  const can = useCan({ projectId });
  const mayRun = perms.capabilities?.run_bulk !== false && (['products', 'shared_rules', 'models', 'data', 'integration'] as const).some(a => can(a));
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<any>({ name: '', targetType: 'topic', target: '', sourceKind: 'file', dataset: '', rowsJson: '', mapping: '', concurrency: '8', connection: '', sql: '', wbOn: 'no', wbConnection: '', wbTable: '', wbKey: '', wbColumns: '' });
  const [file, setFile] = useState<File | null>(null);
  const { data: runs = [], isSuccess } = useQuery({ queryKey: ['bulk', projectId], queryFn: () => api.get<any[]>(`/platform/bulk?project_id=${projectId}`), refetchInterval: 3000 });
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
  const create = useMutation({ meta: { silent: true },
    mutationFn: async () => {
      const source = f.sourceKind === 'file' ? { kind: 'file', name: file!.name, contentBase64: await fileToBase64(file!) }
        : f.sourceKind === 'dataset' ? { kind: 'dataset', dataset: f.dataset }
        : f.sourceKind === 'sql' ? { kind: 'sql', connection: f.connection, sql: f.sql } : { kind: 'rows', rows: json('Rows', f.rowsJson) };
      const writeBack = f.wbOn === 'yes' ? { connection: f.wbConnection, table: f.wbTable, key: f.wbKey ? f.wbKey.split(',').map((x: string) => x.trim()).filter(Boolean) : undefined, columns: json('Columns', f.wbColumns) } : undefined;
      return api.post<any>('/platform/bulk', { projectId, name: f.name || undefined, targetType: f.targetType, target: f.target, source, mapping: f.mapping ? json('Column mapping', f.mapping) : undefined, concurrency: Number(f.concurrency) || 8, writeBack });
    },
    onSuccess: r => router.push(`/p/${projectId}/bulk/${r.id}`),
  });
  const why = !f.target ? `Choose a ${KIND[f.targetType].toLowerCase()}` : f.sourceKind === 'file' && !file ? 'Choose a file' : f.sourceKind === 'dataset' && !f.dataset ? 'Choose a data set' : f.sourceKind === 'sql' && (!f.connection || !f.sql) ? 'Give the connection and the query'
    : f.sourceKind === 'rows' && !f.rowsJson.trim() ? 'Paste the rows' : f.wbOn === 'yes' && (!f.wbConnection || !f.wbTable || !f.wbColumns) ? 'Give the connection, the table and the columns the results go to' : '';
  const targetName = (r: any) => (r.targetType === 'topic' ? topics : r.targetType === 'rule' ? rules : flows).find(x => x.id === r.targetId)?.name;
  const word = 'text-[12px] text-[#525252] mb-1.5';
  return (
    <div className="page-pad">
      <PageHead title="Backtests" primary={mayRun ? <Btn onClick={() => setOpen(true)}>New backtest</Btn> : undefined} />
      {open && (
        <Modal title="New backtest" onClose={() => setOpen(false)} wide onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Starting' : 'Start backtest'} submitDisabled={!!why || create.isPending} error={create.error ? String((create.error as any).message) : null}>
          <div><div className={word}>Run against</div><Dropdown label="Run against" value={f.targetType} onChange={v => setF({ ...f, targetType: v, target: '' })} options={[{ value: 'topic', label: 'Product' }, { value: 'decision_flow', label: 'Flow' }, { value: 'rule', label: 'Rule' }]} /></div>
          <div><div className={word}>{KIND[f.targetType]} (latest published version)</div><Dropdown label={KIND[f.targetType]} value={f.target} onChange={v => setF({ ...f, target: v })} options={targets} /></div>
          <div><div className={word}>Input data</div><Dropdown label="Input data" value={f.sourceKind} onChange={v => setF({ ...f, sourceKind: v })} options={[{ value: 'file', label: 'Excel / CSV file' }, { value: 'dataset', label: 'Data set' }, { value: 'sql', label: 'Database query' }, { value: 'rows', label: 'Paste JSON' }]} /></div>
          {f.sourceKind === 'file' && <DropZone accept=".xlsx,.csv" onFile={setFile} label={file ? `${file.name} (${Math.round(file.size / 1024)} KB), drop another file to replace it` : 'Drop an Excel / CSV file here or click to choose'} />}
          {f.sourceKind === 'dataset' && <div><div className={word}>Data set</div><Dropdown label="Data set" value={f.dataset} onChange={v => setF({ ...f, dataset: v })} options={sets.map(d => ({ value: d.slug!, label: d.slug!, hint: d.rowCount == null ? undefined : `${d.rowCount} rows` }))} /></div>}
          {f.sourceKind === 'sql' && <div><div className={word}>Connection</div><Dropdown label="Connection" value={f.connection} onChange={v => setF({ ...f, connection: v })} options={sourceConns} /></div>}
          {f.sourceKind === 'sql' && <TextArea id="b-sql" label="SQL (SELECT only)" rows={5} value={f.sql} onChange={(v: string) => setF({ ...f, sql: v })} />}
          {f.sourceKind === 'rows' && <TextArea id="b-rows" label="Rows (JSON array)" rows={6} value={f.rowsJson} onChange={(v: string) => setF({ ...f, rowsJson: v })} />}
          <Input id="b-name" label="Name (optional)" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} placeholder="Last quarter on the new policy" />
          <details>
            <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
            <div className="pt-2 space-y-4">
              <TextArea id="b-map" label="Column to input mapping (JSON with {{column}}, empty when the columns already match the input)" rows={4} value={f.mapping} onChange={(v: string) => setF({ ...f, mapping: v })} />
              <div><div className={word}>Write results to a table</div><Dropdown label="Write results to a table" value={f.wbOn} onChange={v => setF({ ...f, wbOn: v })} options={[{ value: 'no', label: 'No' }, { value: 'yes', label: 'Yes' }]} /></div>
              {f.wbOn === 'yes' && <>
                <div><div className={word}>Results connection</div><Dropdown label="Results connection" value={f.wbConnection} onChange={v => setF({ ...f, wbConnection: v })} options={connOptions} /></div>
                <Input id="b-wbt" label="Table" mono value={f.wbTable} onChange={(v: string) => setF({ ...f, wbTable: v })} placeholder="demo.decision_results" />
                <Input id="b-wbk" label="Key columns" mono value={f.wbKey} onChange={(v: string) => setF({ ...f, wbKey: v })} placeholder="application_id" />
                <TextArea id="b-wbc" label="Columns (JSON: column → {{input.field}}, {{output.field}}, {{traceId}}, {{trace}}, {{runId}}, {{version}}, {{decidedAt}})" rows={5} value={f.wbColumns} onChange={(v: string) => setF({ ...f, wbColumns: v })} />
              </>}
              <Input id="b-conc" label="Rows at the same time" mono value={f.concurrency} onChange={(v: string) => setF({ ...f, concurrency: v })} />
            </div>
          </details>
          {why && <div className="text-[13px] text-[#525252]">{why}</div>}
        </Modal>
      )}
      <Table head={['Name', { label: 'Status', width: '140px' }, 'Result', { label: 'Started', width: '200px' }]} empty={isSuccess && !runs.length ? <Empty>No backtests yet</Empty> : null}>
        {runs.map((r: any) => { const version = r.targetType === 'topic' ? '' : r.targetVersion ? ` v${r.targetVersion}` : ', draft'; return (
          <tr key={r.id} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={() => router.push(`/p/${projectId}/bulk/${r.id}`)}>
            <Td className="!whitespace-normal py-1.5"><Link href={`/p/${projectId}/bulk/${r.id}`} onClick={e => e.stopPropagation()} className="text-[#0f62fe] hover:underline">{r.name || `Backtest ${r.id.slice(0, 8)}`}</Link>
              <div className="text-[12px] leading-4 text-[#6f6f6f]">{[KIND[r.targetType] || 'Flow', targetName(r)].filter(Boolean).join(' ')}{version}</div></Td>
            <Td><Tag tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Tag></Td>
            <Td className="!whitespace-normal">{resultOf(r)}</Td>
            <Td>{fmtTime(r.createdAt)}</Td>
          </tr>
        ); })}
      </Table>
    </div>
  );
}
