'use client';
// Connections (Data Layer): encrypted, per-environment settings; test + read-only verification.
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, connectionsApi } from '@/lib/api';
import { useListRemove } from '@/lib/listRemove';
import { PageHead, Table, Td, Btn, Notice, fmtTime, Modal } from '@/components/pipeline/ui';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Empty, OverflowMenu, Status, TabRow } from '@/components/ui/frame';
import { timeAgo } from '@/lib/when-words';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';
import { ConnectionTls } from '@/components/integration/ConnectionTls';

// the kinds the server has a connector for (data/connectors); `later` = what most systems of that kind do not need
type Field = readonly [key: string, label: string, secret?: 1];
const TYPES: { value: string; label: string; fields: Field[]; later?: Field[] }[] = [
  { value: 'oracle', label: 'Oracle', fields: [['host', 'Host'], ['port', 'Port'], ['serviceName', 'Service name'], ['user', 'User'], ['password', 'Password', 1]] },
  { value: 'postgres', label: 'PostgreSQL', fields: [['host', 'Host'], ['port', 'Port'], ['database', 'Database'], ['user', 'User'], ['password', 'Password', 1]] },
  { value: 'http', label: 'REST API', fields: [['baseUrl', 'Base URL'], ['token', 'Bearer token', 1]], later: [['healthPath', 'Health check path']] },
  { value: 'kafka', label: 'Kafka / Redpanda', fields: [['brokers', 'Brokers (host:port, comma separated)'], ['username', 'User'], ['password', 'Password', 1]],
    later: [['saslMechanism', 'SASL mechanism (plain, scram-sha-256, scram-sha-512)'], ['ssl', 'TLS (true or false)']] },
];
const ENVS = ['UAT', 'PROD'];
const typeLabel = (t?: string) => TYPES.find(x => x.value === t)?.label || t || '';
/** What does not answer comes first, then what nobody tested, then an account that may write, then the rest. */
const place = (c: any) => { const t = c.meta?.lastTest; return !t ? 1 : !t.ok ? 0 : t.readOnly && !t.readOnly.verified ? 2 : 3; };
const inOrder = (rows: any[]) => [...rows].sort((a, b) => place(a) - place(b) || String(a.name).localeCompare(String(b.name)));

export default function ConnectionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const mayEdit = useCan({ projectId })('integration');
  const qc = useQueryClient();
  const [open, setOpen] = useState<any>(null);   // 'new', or the connection being edited
  const { data: rows = [], isSuccess, error } = useQuery({ queryKey: ['connections', projectId], queryFn: () => api.get<any[]>(`/connections?project_id=${projectId}`) });
  const test = useMutation({ meta: { failLabel: 'Connection test failed' }, mutationFn: (id: string) => api.post<any>(`/data/connections/${id}/test`), onSettled: () => qc.invalidateQueries({ queryKey: ['connections', projectId] }) });
  const remove = useListRemove<any>({ queryKey: ['connections', projectId], noun: 'connection', name: r => `"${r.name}"`, remove: r => api.del(`/connections/${r.id}`) });

  const down = rows.filter((c: any) => c.meta?.lastTest && !c.meta.lastTest.ok).length;
  return (
    <div className="page-pad">
      <PageHead title="Connections" status={down > 0 && <Status tone="fail">{down} {down === 1 ? 'does' : 'do'} not answer</Status>} primary={mayEdit ? <Btn onClick={() => setOpen('new')}>New connection</Btn> : undefined} />
      {error && <div className="mb-4"><Notice kind="error">Couldn't load the connections: {(error as Error).message}</Notice></div>}
      <Table head={['Connection', 'Last test', 'Account', '']}
        empty={isSuccess && !rows.length ? <Empty>No connections yet</Empty> : null}>
        {inOrder(rows).map((c: any) => {
          const t = c.meta?.lastTest;
          return (
            <tr key={c.id}>
              <Td className="py-1.5 !whitespace-normal min-w-[200px]"><div className="font-semibold break-words">{c.name}</div><div className="text-[12px] text-[#525252]">{typeLabel(c.type)} · <span className="font-mono">{c.slug}</span></div>
                {c.uncheckedTls?.length > 0 && <Status tone="attn">Server certificate not checked{c.uncheckedTls.some(Boolean) ? `: ${c.uncheckedTls.filter(Boolean).join(', ')}` : ''}</Status>}</Td>
              <Td className="py-1.5 !whitespace-normal max-w-[380px]">{t ? <>
                <Status tone={t.ok ? 'pass' : 'fail'}>{t.ok ? 'Answers' : 'Does not answer'}</Status>
                {!t.ok && t.error && <div className="text-[12px] text-[#a2191f] line-clamp-2 break-words" title={t.error}>{t.error}</div>}
                <div className="text-[12px] text-[#525252]" title={fmtTime(t.at)}>{[t.env, t.ok && t.ms != null ? `${t.ms} ms` : '', timeAgo(t.at)].filter(Boolean).join(' · ')}</div>
              </> : <span className="text-[#525252]">Not tested yet</span>}</Td>
              <Td>{t?.readOnly ? (t.readOnly.verified ? 'Can only read' : <span className="text-[#a2191f]" title={t.readOnly.problems.join('\n')}>Can write: {t.readOnly.problems.length} permission{t.readOnly.problems.length === 1 ? '' : 's'}</span>) : '—'}</Td>
              <Td className="w-[1%]">{mayEdit && <div className="flex items-center justify-end gap-1">
                <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={test.isPending} onClick={() => test.mutate(c.id)}>{test.isPending && test.variables === c.id ? 'Testing' : 'Test connection'}</button>
                <OverflowMenu small label={`More for ${c.name}`} items={[{ label: 'Edit', onClick: () => setOpen(c) }, { label: 'Delete', danger: true, onClick: () => remove.request(c) }]} />
              </div>}</Td>
            </tr>
          );
        })}
      </Table>
      {remove.confirm}
      {open && <ConnectionForm projectId={projectId} connection={open === 'new' ? undefined : open} onClose={() => setOpen(null)} />}
    </div>
  );
}

const portOf = (v: Record<string, any>) => ({ ...v, ...(v.port ? { port: Number(v.port) } : {}) });
const cantRead = (r: any) => `This account can write data (${r.readOnly.problems.slice(0, 3).join(', ')}). Use a read-only account.`;

/** New and edit are one form. A secret is never sent to the browser: "Stored" says there is one, and a blank box keeps it. */
function ConnectionForm({ projectId, connection, onClose }: { projectId: string; connection?: any; onClose: () => void }) {
  const qc = useQueryClient();
  const edit = !!connection;
  const { data: full, isFetched } = useQuery({ queryKey: ['connection', connection?.id], enabled: edit, queryFn: () => connectionsApi.get(connection.id) });
  // settings as the API gives them, every secret as a mask (sent back, the mask keeps what is stored); without settings only the name can be changed
  const saved = full?.settings as any;
  const envs = Array.from(new Set([...ENVS, ...Object.keys(saved?.envs || {})]));
  const [name, setName] = useState(connection?.name || '');
  const [type, setType] = useState<string>(connection?.type || 'oracle');
  const [env, setEnv] = useState('UAT');
  const [vals, setVals] = useState<Record<string, Record<string, any>>>({});
  const [allowed, setAllowed] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const t = TYPES.find(x => x.value === type);
  // this server cannot read what is stored (another key): all of it is entered again, or only the name is changed
  const lost = edit && isFetched && full?.settings === null; const typed = Object.values(vals).some(v => Object.values(v).some(Boolean));
  const settings = !!t && (!edit || !!saved?.envs || lost);
  const val = (e: string, k: string) => vals[e]?.[k] ?? (saved?.envs?.[e]?.[k] == null ? '' : String(saved.envs[e][k]));
  const allowedText = allowed ?? (saved?.allowedObjects || []).join(', ');
  const isStored = (e: string, k: string) => (full?.secretsSet || []).includes(`${e}.${k}`);
  const save = useMutation({
    meta: { silent: true },
    mutationFn: async () => {
      if (edit && (!settings || (lost && !typed))) { await connectionsApi.update(connection.id, { name: name.trim() }); return; }
      const out: any = {};
      for (const e of envs) {
        const v = { ...(saved?.envs?.[e] || {}), ...(vals[e] || {}) };
        if (saved?.envs?.[e] || Object.values(v).some(Boolean)) out[e] = portOf(v);
      }
      if (!Object.keys(out).length) throw new Error('Fill in at least one environment');
      const config = { ...(saved || {}), envs: out, allowedObjects: allowedText.split(',').map((s: string) => s.trim()).filter(Boolean) };
      const c = edit ? await connectionsApi.update(connection.id, { name: name.trim(), config }) : await connectionsApi.create({ name, projectId, type, config });
      const r = await connectionsApi.test(c.id, out[env] ? env : Object.keys(out)[0]);
      if (r.ok && r.readOnly && !r.readOnly.verified) {
        if (!edit) await api.del(`/connections/${c.id}`);
        throw new Error(edit ? `Saved. ${cantRead(r)}` : cantRead(r));
      }
      if (edit && !r.ok) throw new Error(`Saved, but it cannot connect: ${r.error || 'no answer'}`);
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: ['connections', projectId] }); if (edit) qc.invalidateQueries({ queryKey: ['connection', connection.id] }); },
    onSuccess: onClose,
    onError: (e: any) => setErr(e.message),
  });
  const field = ([k, label, secret]: Field) => (
    <div key={`${env}-${k}`}><label htmlFor={`cn-${k}`} className="block text-[12px] text-[#525252] mb-1.5">{label}</label>
      <input id={`cn-${k}`} type={secret ? 'password' : 'text'} autoComplete={secret ? 'new-password' : 'off'} className="input w-full font-mono" placeholder={secret && isStored(env, k) ? 'Stored' : undefined}
        value={secret ? vals[env]?.[k] || '' : val(env, k)} onChange={e => { const x = e.target.value; setVals(v => ({ ...v, [env]: { ...v[env], [k]: x } })); }} /></div>
  );
  // TLS and certificates; a stored key is not shown, only what is typed now
  const was = saved?.envs?.[env] || {}; const now: Record<string, any> = { ...was, ...vals[env], privateKey: vals[env]?.privateKey, privateKeyPassphrase: vals[env]?.privateKeyPassphrase };
  const tls = (type === 'postgres' || type === 'http') && <ConnectionTls type={type} values={now} wasOn={!!(was.ssl || was.ca || was.clientCert)} keyStored={isStored(env, 'privateKey')} passStored={isStored(env, 'privateKeyPassphrase')} set={o => setVals(v => ({ ...v, [env]: { ...v[env], ...o } }))} />;
  const waiting = edit && !isFetched; const tests = settings && (!lost || typed);
  return (
    <Modal title={edit ? `Edit ${connection.name}` : 'New connection'} onClose={onClose} onSubmit={() => { setErr(null); save.mutate(); }}
      submitLabel={save.isPending ? (tests ? 'Testing connection' : 'Saving') : tests ? 'Test and save' : 'Save'} submitDisabled={!name.trim() || save.isPending || waiting} error={err}>
          <div><label htmlFor="cn-name" className="block text-[12px] text-[#525252] mb-1.5">Name</label><input id="cn-name" className="input w-full" value={name} onChange={e => setName(e.target.value)} placeholder="oracle-ro" /></div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Type</div>{edit ? <div className="h-10 flex items-center">{t?.label || connection.type}</div> : <Dropdown value={type} onChange={setType} options={TYPES.map(x => ({ value: x.value, label: x.label }))} />}</div>
          {!waiting && !settings && <Notice>{t ? 'The API does not give the settings of this connection, so only its name can be changed here.' : 'XRules cannot read from this type of connection. Only its name can be changed.'}</Notice>}
          {lost && t && <Notice kind="warning">The stored settings cannot be read on this server: enter all of them again, with the passwords</Notice>}
          {settings && t && <>
          <TabRow tabs={envs} tab={env} onTab={setEnv} />
          {t.fields.map(field)}
          {(t.later || tls) && <MoreOptions key={`${type}-${env}`} open={!!(t.later || []).some(([k]) => !!val(env, k)) || !!(now.ssl || now.ca || now.clientCert)}>{(t.later || []).map(field)}{tls}</MoreOptions>}
          {type !== 'http' && type !== 'kafka' && <div><label htmlFor="cn-allow" className="block text-[12px] text-[#525252] mb-1.5">Readable tables / views (comma separated)</label>
            <input id="cn-allow" className="input w-full font-mono" value={allowedText} onChange={e => setAllowed(e.target.value)} placeholder="APP.PRICE_V, APP.REQUEST_V" /></div>}
          </>}
    </Modal>
  );
}
