'use client';
// Admin > AI models: the model servers (OpenAI-compatible / vLLM, Anthropic, Azure OpenAI) and which one each AI use calls.
// API keys are write-only: the server keeps them encrypted and shows only "set · last 4". Each change is saved with the whole
// list, because the server takes the list as it is sent.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Modal, Notice, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Empty, OverflowMenu } from '@/components/ui/frame';
import { Select } from '@/components/ui/Select';
import { LeaveGuard } from '@/components/layout/LeaveGuard';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api } from '@/lib/api';

const PROVIDER_LABEL: Record<string, string> = { openai_compatible: 'OpenAI-compatible (vLLM)', anthropic: 'Anthropic', azure_openai: 'Azure OpenAI' };
const USE_LABEL: Record<string, string> = { assistant: 'Assistant chat', explain_case: 'Explain case', draft_rule: 'Draft rule from policy', summarise_failures: 'Summarise failing tests', ai_rules: 'AI rules' };
const ADDRESS: Record<string, string> = { anthropic: 'https://api.anthropic.com/v1', azure_openai: 'https://<resource>.openai.azure.com', openai_compatible: 'http://model-server/v1' };

type Conn = { id?: string; name: string; provider: string; baseUrl: string; model: string; apiVersion?: string; timeoutMs: number; maxTokens: number; key?: string; apiKey?: string; clearKey?: boolean; updatedAt?: string | null; updatedBy?: string | null };
type Defaults = Record<string, string>;
type Tested = { pending?: boolean; ok?: boolean; ms?: number; reply?: string; error?: string };
const NEW: Conn = { name: 'Model server', provider: 'openai_compatible', baseUrl: '', model: '', timeoutMs: 60000, maxTokens: 1500 };

export default function AiModelsWrapper() { return <Suspense><AiModelsPage /></Suspense>; }

function AiModelsPage() {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['ai-models'], queryFn: () => api.get<any>('/tenant/ai-models'), retry: false });
  const [defaults, setDefaults] = useState<Defaults | null>(null);           // what is chosen here and not saved yet
  const [editing, setEditing] = useState<Conn | null>(null); const [removing, setRemoving] = useState<Conn | null>(null);
  const [tests, setTests] = useState<Record<string, Tested>>({});
  const save = useMutation({ meta: { silent: true },
    mutationFn: (b: { connections: Conn[]; defaults: Defaults; uses?: boolean }) => api.put<any>('/tenant/ai-models', { connections: b.connections, defaults: b.defaults }),
    onSuccess: (d, b) => { qc.setQueryData(['ai-models'], d); setEditing(null); setRemoving(null); if (b.uses) setDefaults(null); } });
  const run = async (c: Conn) => { const id = c.id!; setTests(s => ({ ...s, [id]: { pending: true } })); const r = await testOf(c); setTests(s => ({ ...s, [id]: r })); };

  if (error) return <PageContent><OrgTabs><Notice kind="error">{(error as any)?.message || 'Organization admin or System Administrator only'}</Notice></OrgTabs></PageContent>;
  if (!data) return <PageContent><OrgTabs /></PageContent>;
  const conns: Conn[] = data.connections || []; const saved: Defaults = data.defaults || {}; const picked = defaults || saved;
  const dirty = (data.uses as string[]).some(u => (picked[u] || '') !== (saved[u] || ''));
  const failed = save.isError ? String((save.error as any)?.message || 'Not saved') : null;
  // the server calls the only connection for everything nothing was chosen for
  const usesOf = (c: Conn) => (data.uses as string[]).filter(u => (saved[u] || saved.assistant || (conns.length === 1 ? conns[0].id : '')) === c.id).map(u => USE_LABEL[u] || u);
  const open = (c: Conn) => { save.reset(); setEditing(c); };

  return (
    <PageContent>
      <LeaveGuard when={dirty} />
      <OrgTabs primary={<Btn onClick={() => open(NEW)}>Add connection</Btn>}>
      <Table head={['Connection', 'Address', 'Used for', 'Answers', '']} empty={conns.length ? undefined : <Empty>{data.fallback ? `No connections. AI uses the server's own: ${data.fallback.name}, ${data.fallback.model}.` : 'No connections. AI features are off until one is added.'}</Empty>}>
        {conns.map(c => { const r = tests[c.id || '']; const uses = usesOf(c).join(', '); return (
          <tr key={c.id}>
            <Td className="max-w-[260px]"><button type="button" className="block max-w-full whitespace-normal break-words text-left text-[#0f62fe] hover:underline" onClick={() => open(c)}>{c.name}</button>
              <div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={c.model}>{c.model} · {PROVIDER_LABEL[c.provider] || c.provider}</div></Td>
            <Td mono className="max-w-[240px]"><div className="truncate" title={c.baseUrl}>{c.baseUrl}</div></Td>
            <Td className="max-w-[200px]"><div className="whitespace-normal break-words">{uses || '—'}</div></Td>
            <Td className="max-w-[240px]"><div className="flex items-center gap-1"><TestSays r={r} /><button type="button" disabled={r?.pending} className="h-8 px-2 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" aria-label={`Test ${c.name}`} onClick={() => run(c)}>{r?.pending ? 'Testing' : r ? 'Again' : 'Test'}</button></div></Td>
            <Td className="w-12"><OverflowMenu small label={`More for ${c.name}`} items={[{ label: 'Edit', onClick: () => open(c) }, { label: 'Remove', danger: true, onClick: () => { save.reset(); setRemoving(c); } }]} /></Td>
          </tr>); })}
      </Table>

      {/* with nothing to choose from there is nothing to set */}
      {conns.length > 0 && <form className="mt-6 max-w-[760px]" onSubmit={e => { e.preventDefault(); if (dirty && !save.isPending) save.mutate({ connections: conns, defaults: picked, uses: true }); }}>
        <Panel title="Model per use" actions={dirty && <><Btn type="button" kind="ghost" disabled={save.isPending} onClick={() => setDefaults(null)}>Undo changes</Btn><Btn type="submit" kind="tertiary" disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save choices'}</Btn></>}>
          {failed && !editing && !removing && <div className="mb-4"><Notice kind="error">{failed}</Notice></div>}
          <div className="space-y-4">
            {(data.uses as string[]).map(u => (
              <div key={u}>
                <div className="text-[12px] text-[#525252] mb-1.5">{USE_LABEL[u] || u}</div>
                <Select value={picked[u] || ''} onChange={e => setDefaults({ ...picked, [u]: e.target.value })} aria-label={USE_LABEL[u] || u}>
                  <option value="">{u !== 'assistant' ? 'Same as Assistant chat' : conns.length === 1 ? `The only connection: ${conns[0].name}` : data.fallback ? `The server's own: ${data.fallback.model}` : 'Not set'}</option>
                  {conns.map(c => <option key={c.id} value={c.id}>{c.name} · {c.model}</option>)}
                </Select>
              </div>
            ))}
          </div>
        </Panel>
      </form>}
      </OrgTabs>

      {editing && <Edit key={editing.id || 'new'} was={editing} busy={save.isPending} error={failed} onClose={() => setEditing(null)}
        onSave={c => save.mutate({ connections: c.id ? conns.map(x => (x.id === c.id ? c : x)) : [...conns, c], defaults: saved })} />}
      {removing && <Modal title={`Remove ${removing.name}?`} danger submitLabel="Remove connection" submitDisabled={save.isPending} error={failed} onClose={() => setRemoving(null)}
        onSubmit={() => save.mutate({ connections: conns.filter(x => x.id !== removing.id), defaults: saved })}>
        <p>{usesOf(removing).length ? `${usesOf(removing).join(', ')} will use another model, or stop when there is none.` : 'Nothing uses it now.'} Its API key is deleted. This cannot be undone.</p>
      </Modal>}
    </PageContent>
  );
}

const testOf = async (c: Conn): Promise<Tested> => { try { return await api.post<any>('/tenant/ai-models/test', c); } catch (e: any) { return { ok: false, error: e?.message || 'failed' }; } };
function TestSays({ r }: { r?: Tested }) {
  if (!r || r.pending) return null;
  const text = r.ok ? `Yes, in ${r.ms} ms` : `No: ${r.error}`;
  return <span role="status" title={r.ok ? r.reply : text} className={`min-w-0 truncate ${r.ok ? 'text-[#198038]' : 'text-[#da1e28]'}`}>{text}</span>;
}

/** One connection. Test tries what is typed; nothing is kept until Save connection. */
function Edit({ was, busy, error, onClose, onSave }: { was: Conn; busy: boolean; error: string | null; onClose: () => void; onSave: (c: Conn) => void }) {
  const [c, setC] = useState<Conn>(was); const [r, setR] = useState<Tested | undefined>();
  useEffect(() => setR(undefined), [c]);                                      // the answer was about other values
  const set = (p: Partial<Conn>) => setC(x => ({ ...x, ...p })); const hasKey = !!c.key && c.key !== 'not set';
  const missing = !c.name.trim() || !c.baseUrl.trim() || !c.model.trim();
  const test = async () => { setR({ pending: true }); setR(await testOf(c)); };
  return (
    <Modal title={was.id ? was.name : 'Add connection'} onClose={onClose} onSubmit={() => onSave(c)} submitLabel={busy ? 'Saving' : 'Save connection'} submitDisabled={missing || busy} error={error}>
      <Input label="Name" id="ai-name" value={c.name} onChange={(v: string) => set({ name: v })} />
      <div>
        <div className="text-[12px] text-[#525252] mb-1.5">Provider</div>
        <Select value={c.provider} onChange={e => set({ provider: e.target.value })} aria-label="Provider">
          {Object.entries(PROVIDER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </div>
      <Input label="Base URL" id="ai-url" mono value={c.baseUrl} placeholder={ADDRESS[c.provider]} onChange={(v: string) => set({ baseUrl: v })} />
      <Input label={c.provider === 'azure_openai' ? 'Deployment' : 'Model name'} id="ai-model" mono value={c.model} onChange={(v: string) => set({ model: v })} />
      <div>
        <Input label={`API key (${c.clearKey ? 'will be cleared' : c.apiKey ? 'new key' : c.key || 'not set'})`} id="ai-key" type="password" mono autoComplete="new-password" value={c.apiKey || ''}
          placeholder={hasKey ? 'Type to replace' : ''} onChange={(v: string) => set({ apiKey: v, clearKey: false })} />
        {hasKey && !c.apiKey && <button type="button" className="text-[12px] text-[#0f62fe] mt-1 hover:underline" onClick={() => set({ apiKey: '', clearKey: !c.clearKey })}>{c.clearKey ? 'Keep key' : 'Clear key'}</button>}
      </div>
      <MoreOptions>
        {c.provider === 'azure_openai' && <Input label="API version" id="ai-version" mono value={c.apiVersion || ''} placeholder="2024-06-01" onChange={(v: string) => set({ apiVersion: v })} />}
        <Input label="Longest wait for an answer (seconds)" id="ai-timeout" type="number" value={Math.round((c.timeoutMs || 60000) / 1000)} onChange={(v: string) => set({ timeoutMs: Number(v) * 1000 })} />
        <Input label="Longest answer (tokens)" id="ai-tokens" type="number" value={c.maxTokens} onChange={(v: string) => set({ maxTokens: Number(v) })} />
      </MoreOptions>
      <div className="flex items-center gap-2 min-w-0 text-[14px]"><Btn type="button" kind="tertiary" disabled={!c.baseUrl.trim() || !c.model.trim() || r?.pending} onClick={test}>{r?.pending ? 'Testing' : 'Test connection'}</Btn><TestSays r={r} /></div>
      {c.updatedAt && <div className="text-[12px] text-[#525252]">Changed {fmtTime(c.updatedAt)}{c.updatedBy ? ` by ${c.updatedBy}` : ''}</div>}
    </Modal>
  );
}
