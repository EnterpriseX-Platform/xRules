'use client';
// Integrations → Endpoints. Two kinds:
//   • Rule endpoint  → POST /api/v1/rules/<slug>/execute
//   • Flow endpoint  → POST /api/v1/flows/<slug>/execute (integration flow,
//                     supports fan-out/fan-in via parallel nodes)
// Per-endpoint OpenAPI 3.1 + ready-to-paste curl/TS/Python snippets.
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Btn, PageHead, Panel, Tag } from '@/components/pipeline/ui';
import { Empty, TabRow } from '@/components/ui/frame';
import { ItemState } from '@/components/ui/Pill';
import { rulesApi, flowsApi } from '@/lib/api';

type Tab = 'rule' | 'flow';

export default function EndpointsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('rule');

  const { data: rules = [], isLoading: rulesLoading } = useQuery({
    queryKey: ['rules', projectId, 'endpoints'],
    queryFn: () => rulesApi.list(projectId),
  });
  const { data: flows = [], isLoading: flowsLoading } = useQuery({
    queryKey: ['flows', projectId, 'endpoints'],
    queryFn: () => flowsApi.list(projectId),
  });

  const [selected, setSelected] = useState<string | null>(null);
  const baseUrl = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';

  const sortedRules = [...rules].sort((a: any, b: any) => {
    if (a.status === 'published' && b.status !== 'published') return -1;
    if (a.status !== 'published' && b.status === 'published') return 1;
    return a.name.localeCompare(b.name);
  });
  const integrationFlows = (flows as any[]).filter((f) => String(f.kind || 'DECISION').toUpperCase() === 'INTEGRATION');
  const sortedFlows = [...integrationFlows].sort((a: any, b: any) => {
    if (a.status === 'published' && b.status !== 'published') return -1;
    if (a.status !== 'published' && b.status === 'published') return 1;
    return a.name.localeCompare(b.name);
  });

  const items: any[] = tab === 'rule' ? sortedRules : sortedFlows;
  const isLoading = tab === 'rule' ? rulesLoading : flowsLoading;
  const selectedItem = items.find((x: any) => x.id === selected);

  const totalPublished = rules.filter((r: any) => r.status === 'published').length
    + integrationFlows.filter((f: any) => f.status === 'published').length;

  return (
    <PageContent>
      <PageHead title="Endpoints" sub={`${totalPublished} published`} tab={tab} onTab={k => { setTab(k as Tab); setSelected(null); }}
        tabs={[{ key: 'rule', label: 'Rule endpoints', count: rules.length }, { key: 'flow', label: 'Flow endpoints', count: integrationFlows.length }]} />

      {!isLoading && !items.length ? (
        <Empty boxed action={<Btn kind="tertiary" onClick={() => router.push(`/p/${projectId}/${tab === 'rule' ? 'rules?new=1' : 'flows'}`)}>{tab === 'rule' ? 'New rule' : 'Open flows'}</Btn>}>{tab === 'rule' ? 'No rules yet' : 'No flows yet'}</Empty>
      ) : (
      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <nav aria-label={tab === 'rule' ? 'Available rules' : 'Available integration flows'} className="list-box max-h-[720px] overflow-y-auto">
          {items.map((it: any) => (
            <button key={it.id} type="button" aria-current={selected === it.id ? 'true' : undefined} onClick={() => setSelected(it.id)}
              className={`w-full text-left px-4 py-3 border-b border-[#e0e0e0] last:border-b-0 ${selected === it.id ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
              <span className="flex items-center justify-between gap-2"><span className="min-w-0 truncate text-[14px] text-[#161616]" title={it.name}>{it.name}</span><ItemState of={it} /></span>
              <span className="block truncate text-[12px] text-[#525252]">{it.alias || it.slug} · {tab === 'rule' ? `${it.type?.replace('_', ' ')} · v${it.version}` : `${it.graph?.nodes?.length || 0} nodes · v${it.version}`}</span>
            </button>
          ))}
        </nav>
        {!selectedItem ? <Empty boxed>Select {tab === 'rule' ? 'a rule' : 'a flow'} on the left</Empty>
          : tab === 'rule' ? <EndpointDetail rule={selectedItem} baseUrl={baseUrl} /> : <FlowEndpointDetail flow={selectedItem} baseUrl={baseUrl} />}
      </div>
      )}
    </PageContent>
  );
}

const codeBox = 'm-0 p-3 rounded bg-[#f4f4f4] font-mono text-[13px] overflow-auto max-h-[450px]';

function FlowEndpointDetail({ flow, baseUrl }: { flow: any; baseUrl: string }) {
  const slug = flow.slug;
  const sample = flow.inputSchema ? exampleInput(flow.inputSchema) : {};
  const url = `${baseUrl}/api/v1/flows/${slug}/execute`;
  const isPub = flow.status === 'published';
  const fanoutCount = (flow.graph?.nodes || []).filter((n: any) =>
    ['parallel', 'fanout'].includes(String(n.type || n.data?.kind || '').toLowerCase()),
  ).length;
  const ruleCalls = (flow.graph?.nodes || []).filter((n: any) =>
    String(n.type || n.data?.kind || '').toLowerCase() === 'rulecall',
  ).map((n: any) => n.data?.ruleSlug).filter(Boolean);

  const curlCmd = `curl -X POST '${url}' \\
  -H 'Content-Type: application/json' \\
  -H 'X-API-Key: <YOUR_KEY>' \\
  -d '${JSON.stringify({ input: sample })}'`;

  const tsSnippet = `// Flow endpoints don't have a typed wrapper yet — call via fetch.
const res = await fetch('${url}', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-API-Key': process.env.XRULES_API_KEY!,
  },
  body: JSON.stringify({ input: ${JSON.stringify(sample, null, 2).replace(/^/gm, '  ').trim()} }),
});
const { output } = await res.json();
console.log(output);`;

  const [tab2, setTab2] = useState<'curl' | 'ts' | 'graph'>('curl');
  const [copied, setCopied] = useState<string | null>(null);
  function copy(label: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 1200);
  }

  return (
    <Panel title={<span className="flex flex-wrap items-center gap-2">{flow.name}<ItemState of={flow} />{fanoutCount > 0 && <Tag>{fanoutCount} fan-out</Tag>}</span>}
      actions={tab2 !== 'graph' && <Btn kind="ghost" onClick={() => copy(tab2, tab2 === 'curl' ? curlCmd : tsSnippet)}>{copied === tab2 ? 'Copied' : 'Copy'}</Btn>}>
      <div className="space-y-2 text-[14px]">
        {flow.description && <div className="text-[#525252]">{flow.description}</div>}
        <div className="font-mono text-[13px] break-words">POST {url}</div>
        {!isPub && <div className="text-[#8a3800]">Not published yet — endpoint returns 400 until you publish the flow.</div>}
        {ruleCalls.length > 0 && <div className="text-[#525252]">Calls rules: <span className="font-mono text-[13px]">{ruleCalls.join(', ')}</span></div>}
      </div>
      <div className="mt-4 mb-4"><TabRow tabs={[{ key: 'curl', label: 'curl' }, { key: 'ts', label: 'TypeScript' }, { key: 'graph', label: 'Graph' }]} tab={tab2} onTab={k => setTab2(k as typeof tab2)} /></div>
      <pre className={`${codeBox} ${tab2 === 'graph' ? '' : 'whitespace-pre-wrap'}`}>{tab2 === 'curl' ? curlCmd : tab2 === 'ts' ? tsSnippet : JSON.stringify(flow.graph, null, 2)}</pre>
    </Panel>
  );
}

function EndpointDetail({ rule, baseUrl }: { rule: any; baseUrl: string }) {
  const slug = rule.alias || rule.slug;
  const url = `${baseUrl}/api/v1/rules/${slug}/v/${rule.version}/execute`;
  const curlCmd = `curl -X POST '${url}' \\
  -H 'Content-Type: application/json' \\
  -H 'X-API-Key: <YOUR_KEY>' \\
  -H 'X-Strategy: STANDARD' \\
  -H 'X-Correlation-Id: req-001' \\
  -d '${JSON.stringify({ data: exampleInput(rule.inputSchema) }, null, 0)}'`;

  const tsSnippet = `import { XRulesClient } from '@xrules/sdk';

const client = new XRulesClient({
  baseUrl: '${baseUrl}',
  apiKey: process.env.XRULES_API_KEY,
});

const result = await client.execute('${slug}', ${JSON.stringify(exampleInput(rule.inputSchema), null, 2).replace(/^/gm, '  ').trim()});

console.log(result.output);`;

  const pySnippet = `from xrules import XRulesClient

client = XRulesClient(
    base_url="${baseUrl}",
    api_key=os.environ["XRULES_API_KEY"],
)

result = client.execute("${slug}", ${pythonDict(exampleInput(rule.inputSchema))})
print(result["output"])`;

  const [tab, setTab] = useState<'curl' | 'ts' | 'python' | 'openapi'>('curl');
  const [copied, setCopied] = useState<string | null>(null);

  const { data: spec } = useQuery({
    queryKey: ['openapi', rule.id],
    queryFn: () => rulesApi.openapi(rule.id),
    enabled: tab === 'openapi',
  });

  const code = tab === 'curl' ? curlCmd
    : tab === 'ts' ? tsSnippet
    : tab === 'python' ? pySnippet
    : JSON.stringify(spec, null, 2);

  function copy() {
    navigator.clipboard.writeText(code);
    setCopied(tab);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <Panel title={<span className="flex flex-wrap items-center gap-2">{rule.name}<ItemState of={rule} /><Tag>v{rule.version}</Tag><Tag>{rule.type?.replace('_', ' ')}</Tag></span>}
      actions={<Btn kind="ghost" onClick={copy}>{copied === tab ? 'Copied' : 'Copy'}</Btn>}>
      <div className="font-mono text-[13px] break-words">POST {url}</div>
      <dl className="mt-4 grid grid-cols-[140px_minmax(0,1fr)] gap-y-2 text-[14px]">
        {[['X-API-Key', 'required'], ['X-Strategy', 'STANDARD | FIRST_MATCH | ARRAY | EVALUATE_ALL'], ['X-Correlation-Id', 'optional, auto-generated if absent'], ['X-Audit', 'true | false (default: false)']].map(([k, v]) => (
          <div key={k} className="contents"><dt className="text-[#525252]">{k}</dt><dd className="m-0">{v}</dd></div>))}
      </dl>
      <div className="mt-4 mb-4"><TabRow tabs={[{ key: 'curl', label: 'curl' }, { key: 'ts', label: 'TypeScript' }, { key: 'python', label: 'Python' }, { key: 'openapi', label: 'OpenAPI' }]} tab={tab} onTab={k => setTab(k as typeof tab)} /></div>
      <pre className={`${codeBox} whitespace-pre-wrap`}>{code}</pre>
    </Panel>
  );
}

function exampleInput(schema: any): any {
  if (!schema?.properties) return {};
  const out: any = {};
  for (const [name, spec] of Object.entries<any>(schema.properties)) {
    if (spec.example !== undefined) { out[name] = spec.example; continue; }
    switch (spec.type) {
      case 'string':  out[name] = '...'; break;
      case 'number':
      case 'integer': out[name] = 0; break;
      case 'boolean': out[name] = false; break;
      case 'array':   out[name] = []; break;
      case 'object':  out[name] = {}; break;
      default:        out[name] = null;
    }
  }
  return out;
}

function pythonDict(obj: any): string {
  if (obj === null) return 'None';
  if (typeof obj === 'boolean') return obj ? 'True' : 'False';
  if (typeof obj === 'string') return `"${obj}"`;
  if (typeof obj === 'number') return String(obj);
  if (Array.isArray(obj)) return `[${obj.map(pythonDict).join(', ')}]`;
  if (typeof obj === 'object') {
    const entries = Object.entries(obj).map(([k, v]) => `"${k}": ${pythonDict(v)}`);
    return `{${entries.join(', ')}}`;
  }
  return 'None';
}
