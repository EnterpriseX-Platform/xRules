'use client';
// Organization settings > AI models: model server connections (OpenAI-compatible / vLLM, Anthropic, Azure OpenAI) and
// which one each AI use calls. API keys are write-only: the server keeps them encrypted and shows only "set · last 4".
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

const PROVIDER_LABEL: Record<string, string> = { openai_compatible: 'OpenAI-compatible (vLLM)', anthropic: 'Anthropic', azure_openai: 'Azure OpenAI' };
const USE_LABEL: Record<string, string> = { assistant: 'Assistant chat', explain_case: 'Explain case', draft_rule: 'Draft rule from policy', summarise_failures: 'Summarise failing tests', ai_rules: 'AI rules' };

type Conn = { id?: string; name: string; provider: string; baseUrl: string; model: string; apiVersion?: string; timeoutMs: number; maxTokens: number; key?: string; apiKey?: string; clearKey?: boolean; updatedAt?: string | null; updatedBy?: string | null };

export default function AiModelsWrapper() { return <Suspense><AiModelsPage /></Suspense>; }

function AiModelsPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const { data, error } = useQuery({ queryKey: ['ai-models'], queryFn: () => api.get<any>('/tenant/ai-models'), retry: false });
  const [conns, setConns] = useState<Conn[] | null>(null);
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<number, any>>({});
  useEffect(() => { if (data && !conns) { setConns(data.connections); setDefaults(data.defaults || {}); } }, [data, conns]);
  const save = useMutation({
    mutationFn: () => api.put<any>('/tenant/ai-models', { connections: conns, defaults }),
    onSuccess: (d) => { setConns(d.connections); setDefaults(d.defaults || {}); qc.setQueryData(['ai-models'], d); },
  });
  const test = useMutation({
    mutationFn: (i: number) => api.post<any>('/tenant/ai-models/test', conns![i]),
    onMutate: (i) => setTests(s => ({ ...s, [i]: { pending: true } })),
    onSuccess: (r, i) => setTests(s => ({ ...s, [i]: r })),
    onError: (e: any, i) => setTests(s => ({ ...s, [i]: { ok: false, error: e?.message || 'failed' } })),
  });

  if (error) return <PageContent><OrgTabs title={t?.name}><Notice kind="error">{(error as any)?.message || 'Organization admin or System Administrator only'}</Notice></OrgTabs></PageContent>;
  if (!data || !conns) return <PageContent><OrgTabs title={t?.name} /></PageContent>;
  const set = (i: number, patch: Partial<Conn>) => setConns(conns.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const named = conns.filter(c => c.id);

  return (
    <PageContent>
      <OrgTabs title={t?.name}>
      <div className="h-12 px-4 bg-white border-b border-[#e0e0e0] flex items-center gap-3">
        <div className="text-[16px]">AI models</div>
        <div className="flex-1" />
        <Btn kind="tertiary" onClick={() => setConns([...conns, { name: 'Model server', provider: 'openai_compatible', baseUrl: '', model: '', timeoutMs: 60000, maxTokens: 1500 }])}>Add connection</Btn>
        {(conns.length > 0 || (data.connections || []).length > 0) && <Btn onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}
      </div>
      <div className="bg-white p-4 mb-4">
      {save.isError && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
      {save.isSuccess && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}
      {!conns.length && (
        <div><Notice kind="info">{data.fallback ? `No connections. AI uses fall back to ${data.fallback.name}: ${data.fallback.model}.` : 'No connections. AI features are off until one is added.'}</Notice></div>
      )}
      {conns.length > 0 && <div className="text-[14px] text-[#525252]">{conns.length} connection{conns.length === 1 ? '' : 's'}</div>}
      </div>

      <div className="space-y-4">
        {conns.map((c, i) => {
          const r = tests[i];
          return (
            <Panel key={c.id || `new-${i}`} title={c.name || 'Connection'}
              actions={<>
                <Btn kind="ghost" onClick={() => test.mutate(i)} disabled={!c.baseUrl || !c.model || r?.pending}>{r?.pending ? 'Testing' : 'Test connection'}</Btn>
                <Btn kind="ghost" onClick={() => setConns(conns.filter((_, j) => j !== i))}>Remove</Btn>
              </>}>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <Input label="Name" id={`n${i}`} value={c.name} onChange={(v: string) => set(i, { name: v })} />
                <div>
                  <label className="block text-[12px] text-[#525252] mb-1.5">Provider</label>
                  <Select value={c.provider} onChange={(e: any) => set(i, { provider: e.target.value })} aria-label="Provider">
                    {Object.entries(PROVIDER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </Select>
                </div>
                <Input label={c.provider === 'azure_openai' ? 'Deployment' : 'Model name'} id={`m${i}`} mono value={c.model} onChange={(v: string) => set(i, { model: v })} />
                <Input label="Base URL" id={`u${i}`} mono className="md:col-span-2" value={c.baseUrl}
                  placeholder={c.provider === 'anthropic' ? 'https://api.anthropic.com/v1' : c.provider === 'azure_openai' ? 'https://<resource>.openai.azure.com' : 'http://model-server/v1'}
                  onChange={(v: string) => set(i, { baseUrl: v })} />
                {c.provider === 'azure_openai'
                  ? <Input label="API version" id={`v${i}`} mono value={c.apiVersion || ''} placeholder="2024-06-01" onChange={(v: string) => set(i, { apiVersion: v })} />
                  : <div />}
                <div>
                  <Input label={`API key · ${c.clearKey ? 'will be cleared' : c.apiKey ? 'new key, saved on Save' : c.key || 'not set'}`} id={`k${i}`} type="password" mono value={c.apiKey || ''}
                    placeholder={c.key && c.key !== 'not set' ? 'Type to replace' : ''} onChange={(v: string) => set(i, { apiKey: v, clearKey: false })} />
                  {c.key && c.key !== 'not set' && !c.clearKey && <button className="text-[12px] text-[#0f62fe] mt-1" onClick={() => set(i, { apiKey: '', clearKey: true })}>Clear key</button>}
                </div>
                <Input label="Timeout (seconds)" id={`t${i}`} type="number" value={Math.round((c.timeoutMs || 60000) / 1000)} onChange={(v: string) => set(i, { timeoutMs: Number(v) * 1000 })} />
                <Input label="Max tokens" id={`x${i}`} type="number" value={c.maxTokens} onChange={(v: string) => set(i, { maxTokens: Number(v) })} />
              </div>
              <div className="mt-3 text-[12px] text-[#525252] flex flex-wrap gap-4">
                {c.updatedAt && <span>Changed {fmtTime(c.updatedAt)}{c.updatedBy ? ` by ${c.updatedBy}` : ''}</span>}
                {r && !r.pending && (r.ok
                  ? <span className="text-[#24a148]">Connected · {r.ms} ms · {r.reply}</span>
                  : <span className="text-[#da1e28]">Failed · {r.ms != null ? `${r.ms} ms · ` : ''}{r.error}</span>)}
              </div>
            </Panel>
          );
        })}
      </div>

      <Panel title="Model per use" className="mt-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(data.uses as string[]).map(u => (
            <div key={u}>
              <label className="block text-[12px] text-[#525252] mb-1.5">{USE_LABEL[u] || u}</label>
              <Select value={defaults[u] || ''} onChange={(e: any) => setDefaults({ ...defaults, [u]: e.target.value })} aria-label={USE_LABEL[u] || u}>
                <option value="">{u === 'assistant' ? (data.fallback ? `Environment: ${data.fallback.model}` : 'Not set') : 'Same as Assistant chat'}</option>
                {named.map(c => <option key={c.id} value={c.id}>{c.name} · {c.model}</option>)}
              </Select>
            </div>
          ))}
        </div>
      </Panel>
      </OrgTabs>
    </PageContent>
  );
}
