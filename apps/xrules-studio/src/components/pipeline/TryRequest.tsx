'use client';
// The request for "Try" on an API flow: the path's {parameters}, a body (filled from a product's saved case), as JSON.
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Dropdown } from './Dropdown';

export function TryRequest({ nodes, projectId, params, setParams, body, setBody, caseFrom, setCaseFrom }: {
  nodes: any[]; projectId?: string; params: Record<string, string>; setParams: (p: Record<string, string>) => void;
  body: string; setBody: (s: string) => void; caseFrom: string; setCaseFrom: (s: string) => void;
}) {
  const input = nodes.find(n => /^apiinput$/i.test(String(n.type)));
  const path = String(input?.data?.label || '').replace(/^[A-Z]+\s+/, '');
  const keys: string[] = []; { const re = /\{(\w+)\}/g; let m: RegExpExecArray | null; while ((m = re.exec(path))) keys.push(m[1]); }
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], enabled: !!projectId, queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  // a gateway: only the topics it routes to (two topics can share a product name; the gateway answers with one of them)
  const gateway = keys.includes('product');
  const { data: gwProducts = [] } = useQuery({ queryKey: ['gateway-products', projectId], enabled: !!projectId && gateway, queryFn: () => api.get<any[]>(`/platform/gateway/products?project_id=${projectId}`) });
  const choices: any[] = gateway ? (gwProducts as any[]).map(g => ({ ...((topics as any[]).find(t => t.id === g.topicId) || {}), id: g.topicId, product: g.name, slug: g.product })) : (topics as any[]);
  const fill = async (topicId: string) => {
    setCaseFrom(topicId);
    const t: any = choices.find(x => x.id === topicId);
    const c: any = await api.get<any>(`/platform/tests?project_id=${projectId}&targetType=topic&targetId=${topicId}`);
    const first = (c?.items || c || [])[0];
    if (first?.input) setBody(JSON.stringify(first.input, null, 2));
    // a gateway names the product in the path
    if (gateway && t) setParams({ ...params, product: t.slug || String(t.product || t.name).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') });
  };
  let bad: string | null = null; try { JSON.parse(body || '{}'); } catch (e: any) { bad = e.message; }
  return (
    <div className="space-y-3">
      <div className="text-[13px] text-[#161616] font-mono truncate" title={path}>{path || '/'}</div>
      {keys.map(k => (
        <div key={k} className="space-y-1.5">
          <div className="text-[12px] text-[#525252]">{k}</div>
          <input className="input w-full font-mono text-[13px]" aria-label={k} value={params[k] ?? ''} onChange={e => setParams({ ...params, [k]: e.target.value })} />
        </div>
      ))}
      <div className="space-y-1.5">
        <div className="text-[12px] text-[#525252]">Fill the body from a product's first test case</div>
        <Dropdown value={caseFrom} placeholder="Choose a product" onChange={fill} options={choices.map(t => ({ value: t.id, label: t.product || t.name, hint: t.product ? t.name : undefined }))} />
      </div>
      <div className="space-y-1.5">
        <div className="text-[12px] text-[#525252]">Body (JSON)</div>
        <textarea className="w-full h-48 bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 py-2 font-mono text-[12px]" aria-label="Request body" value={body} onChange={e => setBody(e.target.value)} spellCheck={false} />
        {bad && <div className="text-[13px] text-[#a2191f]">The body is not valid JSON: {bad}</div>}
      </div>
    </div>
  );
}
