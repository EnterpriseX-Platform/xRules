'use client';
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/lib/perms';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { PageHead, Table, Td, Btn, Input, TextArea, Notice, DropZone, fmtTime, Modal } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Empty, Status } from '@/components/ui/frame';
import { freshOf } from './fresh';

/** Sets whose last fill did not count come first. */
const inOrder = (sets: any[]) => [...sets].sort((a, b) => Number(!!freshOf(b).failed) - Number(!!freshOf(a).failed) || String(a.name || a.slug).localeCompare(String(b.name || b.slug)));

export default function DataSetsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter(); const sp = useSearchParams();
  const mayEdit = useCan({ projectId })('data'); const qc = useQueryClient();
  const [open, setOpen] = useState<'' | 'file' | 'sql'>(''); const [name, setName] = useState(''); const [keys, setKeys] = useState(''); const [file, setFile] = useState<File | null>(null);
  const upload = useMutation({ meta: { silent: true },
    mutationFn: async () => {
      const b64 = await new Promise<string>((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = bad; r.readAsDataURL(file!); });
      return api.post<any>('/data/datasets/upload', { projectId, name, fileName: file!.name, contentBase64: b64, keyFields: keys.split(',').map(k => k.trim()).filter(Boolean) });
    },
    onSuccess: (d: any) => { qc.invalidateQueries({ queryKey: ['data-sets', projectId] }); router.push(`/p/${projectId}/data-sets/${d.id}`); },
  });
  const { data: sets, error } = useQuery({ queryKey: ['data-sets', projectId], queryFn: () => api.get<any[]>(`/data/datasets?project_id=${projectId}${projectId.startsWith('_') ? '&all=1' : ''}`) });
  useEffect(() => { const s = sp.get('slug'); const hit = s && sets?.find(x => x.slug === s); if (hit) router.replace(`/p/${projectId}/data-sets/${hit.id}`); }, [sp, sets, projectId, router]);
  return (
    <div className="page-pad">
      <PageHead title="Data sets" actions={mayEdit ? <Btn kind="tertiary" onClick={() => setOpen('sql')}>New from a query</Btn> : undefined} primary={mayEdit ? <Btn onClick={() => setOpen('file')}>Upload file</Btn> : undefined} />
      {open === 'sql' && mayEdit && <SqlSourceForm projectId={projectId} onCancel={() => setOpen('')} onCreated={(id) => { qc.invalidateQueries({ queryKey: ['data-sets', projectId] }); router.push(`/p/${projectId}/data-sets/${id}`); }} />}
      {open === 'file' && <Modal title="Upload Excel or CSV" onClose={() => setOpen('')} onSubmit={() => upload.mutate()} submitLabel={upload.isPending ? 'Uploading' : 'Upload'} submitDisabled={!name.trim() || !file || upload.isPending} error={upload.error ? String((upload.error as any).message) : null}>
        <DropZone accept=".xlsx,.csv" onFile={setFile} label={file ? `${file.name} (${Math.round(file.size / 1024)} KB) · drop another file to replace` : 'Drop an Excel or CSV file here or click to choose'} />
        <Input id="ds-name" label="Data set name" value={name} onChange={setName} placeholder="past applications" />
        <Input id="ds-keys" label="Key columns (comma separated, optional)" mono value={keys} onChange={setKeys} placeholder="requestNo" />
      </Modal>}
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the data sets: {(error as Error).message}</Notice></div>}
      <Table head={['Data set', { label: 'Rows', right: true }, 'How fresh']}
        empty={sets && !sets.length ? <Empty>No data sets yet</Empty> : null}>
        {inOrder(sets || []).map(d => { const fresh = freshOf(d); const from = d.shared ? 'Shared' : d.projectName; const key = d.keyFields.join(' + '); return (
          <tr key={d.id} className="hover:bg-[#e8e8e8] cursor-pointer" onClick={() => router.push(`/p/${d.project ? d.projectId : projectId}/data-sets/${d.id}`)}>
            <Td className="py-1.5 !whitespace-normal min-w-[220px]"><div className="font-semibold break-words">{d.name || d.slug}</div><div className="text-[12px] text-[#525252] break-words">{[from, key ? `key ${key}` : 'no key'].filter(Boolean).join(' · ')}</div></Td>
            <Td className="text-right">{d.rowCount.toLocaleString()}</Td>
            <Td className="py-1.5 !whitespace-normal max-w-[380px]"><div title={d.active ? fmtTime(d.active.at) : undefined}>{fresh.failed ? <Status tone="fail">{fresh.word}</Status> : fresh.word}</div>{fresh.note && <div className="text-[12px] text-[#525252]">{fresh.note}</div>}</Td>
          </tr>); })}
      </Table>
    </div>
  );
}

/** A data set from a read-only SQL query on an Oracle / PostgreSQL connection. The API allows one SELECT / WITH statement and caps rows and time. */
function SqlSourceForm({ projectId, onCancel, onCreated }: { projectId: string; onCancel: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState(''); const [keys, setKeys] = useState(''); const [conn, setConn] = useState('');
  const [sql, setSql] = useState('SELECT *\nFROM ');
  const [limit, setLimit] = useState(''); const [timeoutSec, setTimeoutSec] = useState('');
  const { data: conns = [] } = useQuery(namesOf('connection', projectId));
  const sqlConns = (conns as any[]).filter(c => ['ORACLE', 'POSTGRES'].includes(String(c.type).toUpperCase()));
  const body = () => ({ projectId, name, connectionId: conn, sql, limit: Number(limit) || 50000, timeoutSec: Number(timeoutSec) || 60, keyFields: keys.split(',').map(k => k.trim()).filter(Boolean) });
  const preview = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/data/datasets/query', { ...body(), preview: true }) });
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/data/datasets/query', body()), onSuccess: (d: any) => onCreated(d.id) });
  const rows: any[] = preview.data?.rows || []; const cols: string[] = preview.data?.columns || [];
  const err = (create.error || preview.error) as any;
  return (
    <Modal title="New data set from a query" wide onClose={onCancel} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create data set'} submitDisabled={!name.trim() || !conn || !sql.trim() || create.isPending} error={err ? String(err.message) : null}>
      <Input id="sq-name" label="Data set name" value={name} onChange={setName} placeholder="requests by year" />
      <div>
        <label htmlFor="sq-conn" className="block text-[12px] text-[#525252] mb-1.5">Connection (Oracle / PostgreSQL)</label>
        <Select id="sq-conn" className="w-full" value={conn} onChange={e => setConn(e.target.value)}>
          <option value="">{sqlConns.length ? 'Choose a connection' : 'No Oracle / PostgreSQL connection yet'}</option>
          {sqlConns.map(c => <option key={c.id} value={c.id}>{c.name} · {String(c.type).toLowerCase()}</option>)}
        </Select>
      </div>
      <TextArea id="sq-sql" label="Query (one SELECT or WITH statement, read-only)" rows={8} value={sql} onChange={setSql} />
      <Btn type="button" kind="secondary" onClick={() => preview.mutate()} disabled={!conn || !sql.trim() || preview.isPending}>{preview.isPending ? 'Reading rows…' : 'Preview rows'}</Btn>
      {preview.data && <div>
        <div className="text-[13px] text-[#525252] mb-2">{rows.length ? `First ${rows.length} rows, read in ${preview.data.ms} ms` : 'The query gives no rows'}</div>
        {rows.length > 0 && <div className="max-h-[320px] overflow-auto"><Table search={false} head={cols}>{rows.map((r, i) => <tr key={i}>{cols.map(c => <Td key={c} mono>{String(r[c] ?? '')}</Td>)}</tr>)}</Table></div>}
      </div>}
      <MoreOptions>
        <Input id="sq-keys" label="Key columns (comma separated)" mono value={keys} onChange={setKeys} />
        <Input id="sq-limit" label="Most rows to read" mono placeholder="50000" value={limit} onChange={setLimit} />
        <Input id="sq-timeout" label="Time limit (seconds)" mono placeholder="60" value={timeoutSec} onChange={setTimeoutSec} />
      </MoreOptions>
    </Modal>
  );
}
