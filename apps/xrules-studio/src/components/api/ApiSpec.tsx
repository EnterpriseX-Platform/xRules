'use client';
// An API: its operations (method | path | target | status), the field-level spec of each operation, Swagger-style docs
// with Try it and code samples, and the versions with their changes. Changes are a draft until the API is published
// after approval; a breaking change to a live version is refused and needs a new version.
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCan } from '@/lib/perms';
import { ReadOnly, useReadOnly } from '@/components/rule/ReadOnly';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { StatusPill } from '@/components/ui/Pill';
import { api, downloadFile, activeTenant } from '@/lib/api';
import { isScorecard, namesOf } from '@/lib/pick';
import { Table, Td, Btn, Input, TextArea, Panel, Notice, Tabs, Modal, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty, OverflowMenu, Status, TabRow } from '@/components/ui/frame';
import { BodyChoice, takesBoth, withChoice } from './BodyChoice';
import * as T from './schemaTree';

type Spec = any;
const origin = () => (typeof window !== 'undefined' ? window.location.origin : '');
export const useSpecView = (specId: string) => useQuery<Spec>({ queryKey: ['spec-view', specId], queryFn: () => api.get<any>(`/platform/specs/${specId}/spec`) });
const fullUrl = (s: Spec, p: string) => `${origin()}/${s.tenant}/v${s.version}${p}`;
const errText = (e: any) => (e ? String(e.message || e) : null);

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)} className="flex items-center gap-2 h-8 text-[14px] text-[#161616]">
      <span className={`relative inline-block w-8 h-4 ${on ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 w-3 h-3 bg-white transition-[left] ${on ? 'left-[18px]' : 'left-0.5'}`} /></span>{label}
    </button>
  );
}

// ---------------------------------------------------------------- Operations
const TARGETS: Record<string, string> = { product: 'Product', flow: 'Decision flow', rule: 'Rule', scorecard: 'Scorecard', gateway: 'Every product' };
const targetWord = (type: string) => TARGETS[type] || type[0].toUpperCase() + type.slice(1);

export function OperationsTab({ specId, projectId }: { specId: string; projectId: string }) {
  const locked = useReadOnly();
  const qc = useQueryClient();
  const { data: s } = useSpecView(specId);
  const [add, setAdd] = useState<{ kind: string; target: string; path: string; method: string } | null>(null);
  const [mv, setMv] = useState<string | null>(null);
  const { data: topics = [] } = useQuery(namesOf('topic', projectId, !!add));
  const { data: flows = [] } = useQuery(namesOf('flow', projectId, !!add));
  const { data: rules = [] } = useQuery(namesOf('rule', projectId, !!add && ['rule', 'scorecard'].includes(add.kind)));
  // the scorecards with a contract of their own; who may not view them picks by name
  const { data: cards } = useQuery({ queryKey: ['scorecards', projectId], retry: false, queryFn: () => api.get<any[]>(`/platform/scorecards?project_id=${projectId}`), enabled: !!add && add.kind === 'scorecard' });
  const scorecards = cards || rules.filter(isScorecard);
  const targetList = (k: string): any[] => (k === 'product' ? (topics as any[]) : k === 'flow' ? (flows as any[]) : k === 'rule' ? rules : (scorecards as any[]));
  const basePathFor = (k: string) => (k === 'scorecard' ? '/scores/' : '/decisions/');
  const { data: others = [] } = useQuery({ queryKey: ['specs', projectId], queryFn: () => api.get<any[]>(`/platform/specs?project_id=${projectId}`), enabled: mv !== null });
  const inv = () => { qc.invalidateQueries({ queryKey: ['spec-view', specId] }); qc.invalidateQueries({ queryKey: ['spec', specId] }); };
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/specs/${specId}/operations/target`, { targetType: add!.kind, targetId: add!.target, publicPath: add!.path, method: add!.method }), onSuccess: () => { setAdd(null); inv(); } });
  const move = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/operations/${mv}/move`, { toSpecId: specId }), onSuccess: () => { setMv(null); inv(); } });
  if (!s) return null;
  const movable = (others as any[]).filter(x => x.id !== specId && x.version === s.version).flatMap(x => (x.operations || []).map((o: any) => ({ value: o.id, label: `${x.name} · ${o.method} ${o.publicPath || o.path}` })));
  return (
    <div className="space-y-4">
      <Table head={['Answers with', 'Address', 'Status']}>
        {s.operations.map((o: any) => (
          <tr key={o.id}>
            <Td className="py-1.5 !whitespace-normal min-w-[180px]"><div className="font-semibold break-words"><Link href={`/p/${projectId}/apis/${specId}/ops/${o.id}`} className="text-[#0f62fe] hover:underline">{o.target?.name || 'Nothing yet'}</Link></div>{o.target?.type && <div className="text-[12px] text-[#525252]">{targetWord(o.target.type)}</div>}</Td>
            <Td mono className="py-1.5 !whitespace-normal break-all">{o.method} {o.publicPath ? `/${s.tenant}/v${s.version}${o.publicPath}` : o.draft?.meta?.publicPath ? `/${s.tenant}/v${s.version}${o.draft.meta.publicPath}` : <span className="text-[#525252]">no public address</span>}{o.publicPath && o.draft?.meta?.publicPath && o.draft.meta.publicPath !== o.publicPath && <div className="text-[12px] text-[#8a3800]">will become {o.draft.meta.publicPath}</div>}</Td>
            <Td>{o.deprecated ? <Status tone="attn">Being retired</Status> : s.status === 'published' && o.publicPath ? <Status tone="pass">Live</Status> : <Status tone="draft">Draft</Status>}{o.draft && o.publicPath && <div className="text-[12px] text-[#8a3800]">Changes not live yet</div>}</Td>
          </tr>
        ))}
        <tr><Td className="py-1.5"><div className="font-semibold">A past decision</div><div className="text-[12px] text-[#525252]">Built in</div></Td><Td mono className="!whitespace-normal break-all">GET /{s.tenant}/v{s.version}/decisions/{'{decisionId}'}</Td><Td><Status tone="pass">Live</Status></Td></tr>
      </Table>
      {!locked && <div className="flex gap-2">
        <Btn kind="tertiary" onClick={() => setAdd({ kind: 'product', target: '', path: '/decisions/', method: 'POST' })}>Add operation</Btn>
        <Btn kind="ghost" onClick={() => setMv('')}>Move an operation here</Btn>
      </div>}
      {add && <Modal title="Add operation" onClose={() => setAdd(null)} wide onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Adding…' : 'Add operation'} submitDisabled={!add.target || add.path.length < 3 || create.isPending} error={errText(create.error)}>
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Target</div><Dropdown value={add.kind} onChange={v => setAdd({ ...add, kind: v, target: '', path: basePathFor(v) })} options={[{ value: 'product', label: 'Product' }, { value: 'flow', label: 'Decision flow' }, { value: 'rule', label: 'Rule' }, { value: 'scorecard', label: 'Scorecard' }]} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">{{ product: 'Product', flow: 'Flow', rule: 'Rule', scorecard: 'Scorecard' }[add.kind]}</div>
              <Dropdown value={add.target} placeholder="Choose" onChange={v => { const t = targetList(add.kind).find((x: any) => x.id === v); const slug = String(t?.code || t?.product || t?.slug || t?.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); setAdd({ ...add, target: v, path: add.path === basePathFor(add.kind) || !add.path ? `${basePathFor(add.kind)}${slug}` : add.path }); }}
                options={targetList(add.kind).map((x: any) => ({ value: x.id, label: x.product || x.name }))} /></div>
          </div>
          <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Method</div><Dropdown value={add.method} onChange={v => setAdd({ ...add, method: v })} options={['POST', 'GET'].map(m => ({ value: m, label: m }))} /></div>
            <Input id="op-pub" label="Path" mono value={add.path} onChange={(v: string) => setAdd({ ...add, path: v.toLowerCase() })} />
          </div>
          <div className="font-mono text-[13px] bg-[#f4f4f4] px-3 py-2 break-all">{add.method} {fullUrl(s, add.path || '/')}</div>
        </div>
      </Modal>}
      {mv !== null && <Modal title="Move an operation here" onClose={() => setMv(null)} wide onSubmit={() => move.mutate()} submitLabel={move.isPending ? 'Moving…' : 'Move operation'} submitDisabled={!mv || move.isPending} error={errText(move.error)}>
        <Dropdown value={mv} placeholder="Choose an operation" onChange={setMv} options={movable} />
      </Modal>}
    </div>
  );
}

// ---------------------------------------------------------------- Spec (field table)
const TYPES = ['string', 'integer', 'number', 'boolean', 'date', 'date-time', 'enum', 'object', 'array'].map(t => ({ value: t, label: t }));
type Where = { kind: 'op'; id: string; side: 'requestSchema' | 'responseSchema' } | { kind: 'product'; id: string } | { kind: 'component'; id: string };

export function SpecTab({ specId }: { specId: string }) {
  const qc = useQueryClient();
  const { data: s } = useSpecView(specId);
  const mayEdit = useCan({ projectId: s?.projectId })('integration');
  const [where, setWhere] = useState<Where | null>(null);
  const [work, setWork] = useState<{ ops: Record<string, any>; products: Record<string, any>; components: any } | null>(null);
  const [sel, setSel] = useState<string[] | null>(null);
  const [imp, setImp] = useState<string | null>(null);
  const [newComp, setNewComp] = useState<string | null>(null);
  const { data: tenant } = useQuery<any>({ queryKey: ['tenant'], queryFn: () => api.get<any>('/tenant') });
  const { data: envs = [] } = useQuery({ queryKey: ['environments', s?.projectId], queryFn: () => api.get<any[]>(`/environments?project_id=${s.projectId}`), enabled: !!s?.projectId });
  const { data: releases = [] } = useQuery({ queryKey: ['releases', s?.projectId], queryFn: () => api.get<any[]>(`/releases?project_id=${s.projectId}`), enabled: !!s?.projectId });
  useEffect(() => {
    if (!s) return;
    setWork({ ops: Object.fromEntries(s.operations.map((o: any) => [o.id, { requestSchema: o.draft?.requestSchema ?? o.live.requestSchema ?? { type: 'object', properties: {} }, responseSchema: o.draft?.responseSchema ?? o.live.responseSchema ?? { type: 'object', properties: {} },
      meta: { publicPath: o.publicPath || '', summary: o.summary || '', rateLimitPerMin: o.rateLimitPerMin ?? null, deprecated: !!o.deprecated, examples: o.examples || {}, errors: o.errors || {}, environment: o.environment || '', releaseId: o.releaseId || '', ...(o.draft?.meta || {}) } }])),
      products: Object.fromEntries(Object.entries<any>(s.products || {}).map(([k, v]) => [k, v.draft ?? v.schema])), components: s.draftComponents ?? s.components ?? {} });
    setWhere(w => w || (s.operations[0] ? { kind: 'op', id: s.operations[0].id, side: 'requestSchema' } : null));
  }, [s]);
  const inv = () => qc.invalidateQueries({ queryKey: ['spec-view', specId] });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put(`/platform/specs/${specId}/spec/draft`, { components: work!.components, products: work!.products,
    ops: Object.fromEntries(Object.entries<any>(work!.ops).map(([id, o]) => [id, { requestSchema: o.requestSchema, responseSchema: o.responseSchema, meta: { ...o.meta, publicPath: o.meta.publicPath || undefined, rateLimitPerMin: o.meta.rateLimitPerMin ? Number(o.meta.rateLimitPerMin) : null, environment: o.meta.environment || null, releaseId: o.meta.releaseId || null } }])) }), onSuccess: inv });
  const discard = useMutation({ meta: { silent: true }, mutationFn: () => api.del(`/platform/specs/${specId}/spec/draft`), onSuccess: inv });
  const gen = useMutation({ meta: { silent: true }, mutationFn: (opId: string) => api.post<any>(`/platform/specs/${specId}/spec/generate`, { operationId: opId }),
    onSuccess: (r: any, opId) => setWork(w => !w ? w : r.products ? { ...w, products: { ...w.products, ...r.products } } : { ...w, ops: { ...w.ops, [opId]: { ...w.ops[opId], requestSchema: withChoice(r.requestSchema, takesBoth(w.ops[opId]?.requestSchema)), responseSchema: r.responseSchema } } }) });
  const doImport = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/specs/${specId}/spec/import`, { text: imp }),
    onSuccess: (r: any) => { setImp(null); setWork(w => { if (!w || !where) return w; const comps = { ...w.components, ...(r.components || {}) }; if (where.kind === 'op') return { ...w, components: comps, ops: { ...w.ops, [where.id]: { ...w.ops[where.id], ...(r.requestSchema ? { requestSchema: withChoice(r.requestSchema, takesBoth(r.requestSchema) || takesBoth(w.ops[where.id]?.requestSchema)) } : {}), ...(r.responseSchema ? { responseSchema: r.responseSchema } : {}) } } }; if (where.kind === 'product') return { ...w, components: comps, products: { ...w.products, [where.id]: r.requestSchema || w.products[where.id] } }; return { ...w, components: comps }; }); } });

  if (!s || !work || !where) return s && !s.operations.length ? <Empty boxed>Add an operation first</Empty> : null;
  const gwOp = s.operations.find((o: any) => o.target?.type === 'gateway');
  const choices = [
    ...s.operations.flatMap((o: any) => [{ value: `op:${o.id}`, label: `${o.method} ${o.publicPath || o.path} · ${o.target?.name || ''}` }]),
    ...Object.keys(work.products).map(k => ({ value: `product:${k}`, label: `Gateway product · ${k}` })),
    ...Object.keys(work.components || {}).map(k => ({ value: `component:${k}`, label: `Shared schema · ${k}` })),
  ];
  const key = where.kind === 'op' ? `op:${where.id}` : `${where.kind}:${where.id}`;
  const schema = where.kind === 'op' ? work.ops[where.id]?.[where.side] : where.kind === 'product' ? work.products[where.id] : work.components[where.id];
  const setSchema = (sc: any) => setWork(w => !w ? w : where.kind === 'op' ? { ...w, ops: { ...w.ops, [where.id]: { ...w.ops[where.id], [where.side]: sc } } } : where.kind === 'product' ? { ...w, products: { ...w.products, [where.id]: sc } } : { ...w, components: { ...w.components, [where.id]: sc } });
  const list = T.rows(schema, work.components);
  const selRow = sel ? list.find(r => r.path.join('/') === sel.join('/')) : null;
  const op = where.kind === 'op' ? s.operations.find((o: any) => o.id === where.id) : null;
  const meta = where.kind === 'op' ? work.ops[where.id].meta : null;
  const setMeta = (m: any) => setWork(w => !w || where.kind !== 'op' ? w : { ...w, ops: { ...w.ops, [where.id]: { ...w.ops[where.id], meta: { ...w.ops[where.id].meta, ...m } } } });
  const exportName = `${s.basePath}-v${s.version}`;
  const stageNames: string[] = Array.from(new Set([...(((tenant?.promotionPathByProject?.[s.projectId] || tenant?.promotionPath || []) as any[]).map((x: any) => String(x.name || x))), ...((envs as any[]).map((e: any) => e.name))]));

  return (
    <div className="space-y-4">
      {s.changes?.length > 0 && <Changes changes={s.changes} />}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[420px] max-w-full"><div className="text-[12px] text-[#525252] mb-1.5">Schema</div>
          <Dropdown value={key} onChange={v => { const [k, id] = [v.slice(0, v.indexOf(':')), v.slice(v.indexOf(':') + 1)]; setSel(null); setWhere(k === 'op' ? { kind: 'op', id, side: 'requestSchema' } : { kind: k as any, id }); }} options={choices} /></div>
        {where.kind === 'op' && <div><TabRow tabs={['Request', 'Response']} tab={where.side === 'requestSchema' ? 'Request' : 'Response'} onTab={t => { setSel(null); setWhere({ ...where, side: t === 'Request' ? 'requestSchema' : 'responseSchema' }); }} /></div>}
        <div className="ml-auto flex gap-2 flex-wrap">
          {mayEdit && ((where.kind === 'op' && op?.target?.type === 'product') || (where.kind === 'product' && gwOp)) ? <Btn kind="ghost" onClick={() => gen.mutate(where.kind === 'op' ? where.id : gwOp.id)} disabled={gen.isPending}>{gen.isPending ? 'Making a draft…' : 'Draft from product'}</Btn> : null}
          {mayEdit && <Btn kind="ghost" onClick={() => setImp('')}>Import</Btn>}
          {mayEdit && s.draft && <Btn kind="ghost" onClick={() => discard.mutate()}>Discard draft</Btn>}
          <OverflowMenu label="More for the schema" items={[{ label: 'New shared schema', hidden: !mayEdit, onClick: () => setNewComp('') },
            { label: 'Export YAML', onClick: () => downloadFile(`/platform/specs/${specId}/openapi31.yaml`, `${exportName}.yaml`) }, { label: 'Export JSON', onClick: () => downloadFile(`/platform/specs/${specId}/openapi31.json`, `${exportName}.json`) }]} />
          {mayEdit && <Btn kind="tertiary" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save draft'}</Btn>}
        </div>
      </div>
      {(save.error || gen.error || discard.error) && <Notice kind="error">{errText(save.error || gen.error || discard.error)}</Notice>}
      {save.isSuccess && !save.isPending && <Notice kind="success">Draft saved{s.status === 'published' ? '; it goes live when the API is published after approval' : ''}</Notice>}

      <ReadOnly when={!mayEdit} className="space-y-4">
      {meta && op && <Panel title="Operation">
        <div className="max-w-[760px] space-y-4">
          <Input id="m-path" label="Path" mono value={meta.publicPath} onChange={(v: string) => setMeta({ publicPath: v.toLowerCase() })} />
          <div className="font-mono text-[13px] text-[#525252] break-all">{op.method} {fullUrl(s, meta.publicPath || '/')}</div>
          <Input id="m-sum" label="Summary" value={meta.summary} onChange={(v: string) => setMeta({ summary: v })} />
          <MoreOptions key={where.id} open={!!(takesBoth(work.ops[where.id].requestSchema) || meta.rateLimitPerMin || meta.environment || meta.releaseId || meta.deprecated)}>
            <Input id="m-rate" label="Calls a minute" mono value={meta.rateLimitPerMin ?? ''} onChange={(v: string) => setMeta({ rateLimitPerMin: v.replace(/\D/g, '') || null })} />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Runs the release live in</div><Dropdown value={meta.environment || ''} onChange={v => setMeta({ environment: v })} options={[{ value: '', label: 'This server\u2019s environment' }, ...stageNames.map(n => ({ value: n, label: n }))]} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">Pinned release</div><Dropdown value={meta.releaseId || ''} onChange={v => setMeta({ releaseId: v })} options={[{ value: '', label: 'None (follow the environment)' }, ...(releases as any[]).map((r: any) => ({ value: r.id, label: r.name }))]} /></div>
            <JsonBox id="m-exreq" label="Example request" value={meta.examples?.request} onChange={v => setMeta({ examples: { ...meta.examples, request: v } })} />
            <JsonBox id="m-errs" label="Extra error responses (status → description)" value={meta.errors} onChange={v => setMeta({ errors: v || {} })} />
            {op.method !== 'GET' && <BodyChoice schema={work.ops[where.id].requestSchema} onChange={sc => setWork(w => !w ? w : { ...w, ops: { ...w.ops, [where.id]: { ...w.ops[where.id], requestSchema: sc } } })} />}
            <Toggle on={!!meta.deprecated} onChange={v => setMeta({ deprecated: v })} label="Being retired" />
          </MoreOptions>
        </div>
      </Panel>}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px] items-start">
        <div className="min-w-0">
          <Table head={['Field', 'Type', 'Required', 'Nullable', 'Constraints', 'Example', '']} search={false as any}>
            {list.map(r => {
              const n = r.resolved; const on = sel && sel.join('/') === r.path.join('/');
              return (
                <tr key={r.path.join('/')} onClick={() => setSel(r.path)} className={`cursor-pointer ${on ? 'bg-[#e5f6ff]' : 'hover:bg-[#f4f4f4]'}`}>
                  <Td><span style={{ paddingLeft: (r.depth - 1) * 16 }} className="font-mono text-[13px]">{r.name}</span>{r.ref && <span className="ml-2 text-[12px] text-[#525252]">→ {r.ref}</span>}{n.deprecated && <span className="ml-2 text-[12px] text-[#8a3800]">deprecated</span>}<div className="text-[12px] text-[#6f6f6f] font-mono" style={{ paddingLeft: (r.depth - 1) * 16 }}>{r.path.join('.').replace(/\.\[\]/g, '[]')}</div></Td>
                  <Td mono>{T.typeOf(n)}{n.format && !['date', 'date-time'].includes(n.format) ? ` (${n.format})` : ''}</Td>
                  <Td>{r.required ? 'Yes' : 'No'}</Td>
                  <Td>{T.isNullable(n) ? 'Yes' : 'No'}</Td>
                  <Td className="text-[13px] whitespace-normal">{T.constraints(n)}</Td>
                  <Td mono className="max-w-[160px] truncate">{n.example !== undefined ? JSON.stringify(n.example) : Array.isArray(n.examples) ? JSON.stringify(n.examples[0]) : ''}</Td>
                  <Td><span className="flex gap-1">
                    <button aria-label="Move up" className="w-7 h-7 hover:bg-[#e0e0e0]" onClick={e => { e.stopPropagation(); setSchema(T.move(schema, r.path, -1)); }}>↑</button>
                    <button aria-label="Move down" className="w-7 h-7 hover:bg-[#e0e0e0]" onClick={e => { e.stopPropagation(); setSchema(T.move(schema, r.path, 1)); }}>↓</button>
                    <button className="h-7 px-2 text-[#da1e28] hover:bg-[#e0e0e0] text-[13px]" onClick={e => { e.stopPropagation(); setSchema(T.remove(schema, r.path)); setSel(null); }}>Remove</button></span></Td>
                </tr>
              );
            })}
          </Table>
          <div className="mt-3 flex gap-2">
            <Btn kind="tertiary" onClick={() => setSchema(T.addField(schema || { type: 'object', properties: {} }, [], 'newField'))}>Add field</Btn>
            {selRow && ['object', 'array'].includes(T.typeOf(selRow.resolved)) && !selRow.ref && <Btn kind="ghost" onClick={() => setSchema(T.addField(schema, selRow.path, 'newField'))}>Add field inside {selRow.name}</Btn>}
          </div>
          <Panel title="JSON Schema" className="mt-4"><pre className="text-[12px] font-mono overflow-auto max-h-[420px]">{JSON.stringify(schema, null, 2)}</pre></Panel>
        </div>
        <div className="xl:sticky xl:top-20">
          {selRow ? <FieldEditor key={selRow.path.join('/')} row={selRow} components={work.components}
            onChange={(node, req, name) => { let sc = T.setAt(schema, selRow.path, node); sc = T.setRequired(sc, selRow.path, req); if (name && name !== selRow.name) { sc = T.rename(sc, selRow.path, name); setSel([...selRow.path.slice(0, -1), name]); } setSchema(sc); }} />
            : <Panel title="Field"><div className="text-[14px] text-[#525252]">Choose a field</div></Panel>}
        </div>
      </div>
      </ReadOnly>
      {imp !== null && <Modal title="Import OpenAPI or JSON Schema" onClose={() => setImp(null)} wide onSubmit={() => doImport.mutate()} submitLabel="Import" submitDisabled={!imp.trim() || doImport.isPending} error={errText(doImport.error)}>
        <TextArea id="imp" label="OpenAPI (JSON or YAML) or JSON Schema" rows={14} value={imp} onChange={setImp} />
      </Modal>}
      {newComp !== null && <Modal title="New shared schema" onClose={() => setNewComp(null)} onSubmit={() => { const n = newComp.trim(); setWork(w => !w ? w : { ...w, components: { ...w.components, [n]: { type: 'object', properties: {} } } }); setWhere({ kind: 'component', id: n }); setNewComp(null); }} submitLabel="Add" submitDisabled={!/^[A-Za-z][A-Za-z0-9_]*$/.test(newComp.trim()) || !!work.components[newComp.trim()]}>
        <Input id="comp-name" label="Name (used as $ref #/components/schemas/Name)" mono value={newComp} onChange={setNewComp} />
      </Modal>}
    </div>
  );
}

function JsonBox({ id, label, value, onChange }: { id: string; label: string; value: any; onChange: (v: any) => void }) {
  const [text, setText] = useState(() => (value === undefined || value === null ? '' : JSON.stringify(value, null, 2)));
  const [bad, setBad] = useState(false);
  return <div><TextArea id={id} label={label} rows={5} value={text} onChange={(t: string) => { setText(t); if (!t.trim()) { setBad(false); onChange(undefined); return; } try { onChange(JSON.parse(t)); setBad(false); } catch { setBad(true); } }} />{bad && <div className="mt-1 text-[12px] text-[#da1e28]">Not valid JSON</div>}</div>;
}

function FieldEditor({ row, components, onChange }: { row: T.Row; components: any; onChange: (node: any, required: boolean, name?: string) => void }) {
  const node = row.node?.$ref ? row.node : row.resolved;
  const [name, setName] = useState(row.name);
  const [req, setReq] = useState(row.required);
  const set = (patch: any) => { const n = { ...node }; for (const [k, v] of Object.entries(patch)) { if (v === undefined || v === '' || v === null) delete (n as any)[k]; else (n as any)[k] = v; } onChange(n, req, name); };
  const num = (v: string) => (v.trim() === '' ? undefined : Number(v));
  const parse = (v: string) => { if (v.trim() === '') return undefined; try { return JSON.parse(v); } catch { return v; } };
  const t = T.typeOf(row.resolved);
  const refs = Object.keys(components || {});
  return (
    <Panel title={<span className="font-mono text-[14px]">{row.path.join('.').replace(/\.\[\]/g, '[]')}</span>}>
      <div className="grid gap-4">
        {row.name !== '[]' && <Input id="f-name" label="Name" mono value={name} onChange={setName} />}
        {row.name !== '[]' && name !== row.name && <Btn kind="ghost" onClick={() => onChange(node, req, name)}>Rename</Btn>}
        <div><div className="text-[12px] text-[#525252] mb-1.5">Type</div><Dropdown value={node.$ref ? `$ref:${row.ref}` : t} onChange={v => v.startsWith('$ref:') ? onChange({ $ref: `#/components/schemas/${v.slice(5)}` }, req, name) : onChange(T.withType(row.resolved, v), req, name)}
          options={[...TYPES, ...refs.map(r => ({ value: `$ref:${r}`, label: `Shared · ${r}` }))]} /></div>
        {!node.$ref && <>
          <div className="flex flex-wrap gap-x-6">
            {row.name !== '[]' && <Toggle on={req} onChange={v => { setReq(v); onChange(node, v, name); }} label="Required" />}
            <Toggle on={T.isNullable(node)} onChange={v => onChange(T.withNullable(node, v), req, name)} label="Nullable" />
            <Toggle on={!!node.deprecated} onChange={v => set({ deprecated: v || undefined })} label="Deprecated" />
          </div>
          {t === 'string' && <Input id="f-format" label="Format (email, uuid, uri…)" mono value={node.format || ''} onChange={(v: string) => set({ format: v })} />}
          {(t === 'number' || t === 'integer') && <div className="grid grid-cols-2 gap-3"><Input id="f-min" label="Minimum" mono value={node.minimum ?? ''} onChange={(v: string) => set({ minimum: num(v) })} /><Input id="f-max" label="Maximum" mono value={node.maximum ?? ''} onChange={(v: string) => set({ maximum: num(v) })} /></div>}
          {(t === 'string' || t === 'enum') && <div className="grid grid-cols-2 gap-3"><Input id="f-minl" label="Min length" mono value={node.minLength ?? ''} onChange={(v: string) => set({ minLength: num(v) })} /><Input id="f-maxl" label="Max length" mono value={node.maxLength ?? ''} onChange={(v: string) => set({ maxLength: num(v) })} /></div>}
          {t === 'string' && <Input id="f-pat" label="Pattern" mono value={node.pattern || ''} onChange={(v: string) => set({ pattern: v })} />}
          {t === 'array' && <div className="grid grid-cols-2 gap-3"><Input id="f-mini" label="Min items" mono value={node.minItems ?? ''} onChange={(v: string) => set({ minItems: num(v) })} /><Input id="f-maxi" label="Max items" mono value={node.maxItems ?? ''} onChange={(v: string) => set({ maxItems: num(v) })} /></div>}
          {t === 'enum' && <Input id="f-enum" label="Values (comma separated)" mono value={(node.enum || []).filter((x: any) => x !== null).join(', ')} onChange={(v: string) => set({ enum: v.split(',').map(x => x.trim()).filter(Boolean) })} />}
          <Input id="f-def" label="Default" mono value={node.default !== undefined ? JSON.stringify(node.default) : ''} onChange={(v: string) => set({ default: parse(v) })} />
          <Input id="f-ex" label="Example" mono value={node.example !== undefined ? JSON.stringify(node.example) : ''} onChange={(v: string) => set({ example: parse(v) })} />
          <TextArea id="f-desc" label="Description" rows={3} mono={false} value={node.description || ''} onChange={(v: string) => set({ description: v })} />
        </>}
      </div>
    </Panel>
  );
}

function Changes({ changes }: { changes: any[] }) {
  const breaking = changes.filter(c => c.breaking).length;
  return (
    <Panel title={<span className="flex items-center gap-3">Changes in the draft {breaking ? <Status tone="fail">{breaking} breaking</Status> : <Status tone="pass">None breaking</Status>}</span>}>
      {breaking > 0 && <div className="mb-3"><Notice kind="warning">Breaking changes cannot go live in this version. Make a new version (Rename or move, next version number) for them.</Notice></div>}
      <Table head={['Operation', 'Side', 'Field', 'Change', '']}>
        {changes.map((c, i) => <tr key={i} data-status={c.breaking ? 'fail' : undefined}><Td mono>{c.op}</Td><Td>{c.side}</Td><Td mono>{c.path}</Td><Td>{c.change}</Td><Td>{c.breaking ? <Status tone="fail">Breaking</Status> : ''}</Td></tr>)}
      </Table>
    </Panel>
  );
}

// ---------------------------------------------------------------- Versions
export function VersionsTab({ specId, projectId }: { specId: string; projectId: string }) {
  const { data: s } = useSpecView(specId);
  const [open, setOpen] = useState<number | null>(null);
  if (!s) return null;
  return (
    <div className="space-y-4">
      <Table head={['Version', 'Status', 'Answers until']}>
        {[{ id: s.id, version: s.version, status: s.status, sunsetAt: s.sunsetAt, me: true }, ...s.otherVersions].sort((a: any, b: any) => a.version - b.version).map((v: any) => (
          <tr key={v.id}><Td>{v.me ? `Version ${v.version}, this one` : <Link className="text-[#0f62fe] hover:underline" href={`/${s.tenant}/p/${v.projectId || projectId}/apis/${v.id}`}>Version {v.version}</Link>}</Td><Td><StatusPill status={String(v.status)} /></Td><Td>{v.sunsetAt ? fmtTime(v.sunsetAt) : '—'}</Td></tr>))}
      </Table>
      {s.changes?.length > 0 && <Changes changes={s.changes} />}
      <h2 className="text-[15px] font-semibold">Published revisions of version {s.version}</h2>
      <Table head={['Revision', 'When', 'By', 'Changes']} empty={!s.history.length ? <Empty>No revision published yet</Empty> : null}>
        {s.history.map((h: any) => (
          <tr key={h.revision} onClick={() => setOpen(open === h.revision ? null : h.revision)} className="cursor-pointer hover:bg-[#f4f4f4]"><Td>Revision {h.revision}</Td><Td>{fmtTime(h.at)}</Td><Td>{h.by}</Td><Td>{h.changes.length ? `${h.changes.length} change${h.changes.length === 1 ? '' : 's'}` : 'First one'}</Td></tr>))}
      </Table>
      {open !== null && (() => { const h = s.history.find((x: any) => x.revision === open); return h?.changes?.length ? <Changes changes={h.changes} /> : null; })()}
    </div>
  );
}

// ---------------------------------------------------------------- Docs (Swagger-style, Try it with a key, code samples)
export function DocsTab({ specId }: { specId: string }) {
  const { data: s } = useSpecView(specId);
  // the OpenAPI document itself (not wrapped in { data })
  const { data: doc } = useQuery({ queryKey: ['openapi31', specId], queryFn: async () => (await fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL || ''}/platform/specs/${specId}/openapi31.json`, { cache: 'no-store',
    headers: { Authorization: `Bearer ${localStorage.getItem('xrules_token') || ''}`, ...(activeTenant() ? { 'X-Tenant': activeTenant()! } : {}) } })).json() });
  const [key, setKey] = useState('');
  if (!s || !doc) return null;
  const server = doc.servers?.[0]?.url || '';
  const ops = Object.entries<any>(doc.paths || {}).flatMap(([p, ms]) => Object.entries<any>(ms).map(([m, o]) => ({ path: p, method: m.toUpperCase(), op: o })));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[360px] max-w-full"><Input id="docs-key" type="password" label="API key for Try it" mono value={key} onChange={setKey} /></div>
        <div className="ml-auto flex gap-2">
          <Btn kind="ghost" onClick={() => downloadFile(`/platform/specs/${specId}/openapi31.json`, `${s.basePath}-v${s.version}.json`)}>OpenAPI JSON</Btn>
          <Btn kind="ghost" onClick={() => downloadFile(`/platform/specs/${specId}/openapi31.yaml`, `${s.basePath}-v${s.version}.yaml`)}>OpenAPI YAML</Btn>
        </div>
      </div>
      <div className="font-mono text-[13px] text-[#525252]">{server} · OpenAPI {doc.openapi} · X-API-Key</div>
      {ops.map(x => <DocOp key={`${x.method} ${x.path}`} doc={doc} server={server} apiKey={key} {...x} />)}
    </div>
  );
}

const sampleOf = (sc: any, doc: any, d = 0): any => {
  const r = sc?.$ref ? doc.components?.schemas?.[sc.$ref.split('/').pop()] : sc;
  if (!r || d > 8) return undefined;
  if (Array.isArray(r.examples) && r.examples.length) return r.examples[0];
  if (r.example !== undefined) return r.example;
  if (r.default !== undefined) return r.default;
  if (r.const !== undefined) return r.const;
  if (Array.isArray(r.enum)) return r.enum[0];
  if (r.oneOf || r.anyOf) return sampleOf((r.oneOf || r.anyOf)[0], doc, d + 1);
  const t = Array.isArray(r.type) ? r.type.find((x: string) => x !== 'null') : r.type;
  if (t === 'object' || r.properties) return Object.fromEntries(Object.entries<any>(r.properties || {}).map(([k, v]) => [k, sampleOf(v, doc, d + 1)]));
  if (t === 'array') { const i = sampleOf(r.items, doc, d + 1); return i === undefined ? [] : [i]; }
  if (t === 'integer' || t === 'number') return r.minimum ?? 0;
  if (t === 'boolean') return false;
  if (t === 'string') return r.format === 'date' ? '2026-01-31' : r.format === 'date-time' ? '2026-01-31T09:00:00Z' : '';
  return undefined;
};

function DocOp({ doc, server, apiKey, path, method, op }: { doc: any; server: string; apiKey: string; path: string; method: string; op: any }) {
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState('curl');
  const reqSchema = op.requestBody?.content?.['application/json']?.schema;
  const exampleBody = op.requestBody?.content?.['application/json']?.examples?.default?.value ?? sampleOf(reqSchema, doc);
  const [body, setBody] = useState(() => (exampleBody !== undefined ? JSON.stringify(exampleBody, null, 2) : ''));
  const params = (op.parameters || []).filter((p: any) => p.in === 'path');
  const [pv, setPv] = useState<Record<string, string>>({});
  const url = server + path.replace(/\{(\w+)\}/g, (_m, k) => pv[k] || `{${k}}`);
  const [res, setRes] = useState<{ status: number; ms: number; text: string; headers: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); const t0 = performance.now();
    try {
      const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey }, ...(method !== 'GET' ? { body } : {}) });
      const text = await r.text(); let pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch {}
      setRes({ status: r.status, ms: Math.round(performance.now() - t0), text: pretty, headers: ['x-execution-id', 'x-response-check', 'deprecation', 'sunset'].map(h => r.headers.get(h) ? `${h}: ${r.headers.get(h)}` : '').filter(Boolean).join('\n') });
    } catch (e: any) { setRes({ status: 0, ms: 0, text: String(e?.message || e), headers: '' }); } finally { setBusy(false); }
  };
  const bodyOne = body.replace(/\s*\n\s*/g, ' ');
  const samples: Record<string, string> = {
    curl: `curl -X ${method} '${url}' \\\n  -H 'X-API-Key: YOUR_API_KEY' \\\n  -H 'Content-Type: application/json'${method !== 'GET' ? ` \\\n  -d '${bodyOne}'` : ''}`,
    JavaScript: `const res = await fetch('${url}', {\n  method: '${method}',\n  headers: { 'X-API-Key': process.env.XRULES_KEY, 'Content-Type': 'application/json' },${method !== 'GET' ? `\n  body: JSON.stringify(${bodyOne}),` : ''}\n});\nconst decision = await res.json();`,
    Python: `import os, requests\nres = requests.${method.toLowerCase()}('${url}',\n    headers={'X-API-Key': os.environ['XRULES_KEY']}${method !== 'GET' ? `,\n    json=${bodyOne.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None')}` : ''})\nres.raise_for_status()\ndecision = res.json()`,
    Java: `HttpClient client = HttpClient.newHttpClient();\nHttpRequest req = HttpRequest.newBuilder(URI.create("${url}"))\n    .header("X-API-Key", System.getenv("XRULES_KEY"))\n    .header("Content-Type", "application/json")\n    .method("${method}", ${method !== 'GET' ? `HttpRequest.BodyPublishers.ofString(${JSON.stringify(bodyOne)})` : 'HttpRequest.BodyPublishers.noBody()'})\n    .build();\nHttpResponse<String> res = client.send(req, HttpResponse.BodyHandlers.ofString());`,
  };
  const fields = useMemo(() => (reqSchema ? T.rows(reqSchema.oneOf ? reqSchema.oneOf[0] : reqSchema, doc.components?.schemas || {}) : []), [reqSchema, doc]);
  return (
    <div className="bg-white border border-[#e0e0e0]">
      <button type="button" onClick={() => setOpen(!open)} className="w-full flex items-center gap-4 px-4 h-12 text-left hover:bg-[#f4f4f4]">
        <span className="font-mono text-[13px] font-semibold w-12">{method}</span><span className="font-mono text-[14px]">{path}</span>
        <span className="text-[14px] text-[#525252] truncate">{op.summary}</span>{op.deprecated && <Status tone="attn">Deprecated</Status>}
      </button>
      {open && <div className="border-t border-[#e0e0e0] p-4 grid gap-4 xl:grid-cols-2">
        <div className="space-y-4 min-w-0">
          {reqSchema && <div><div className="text-[14px] font-semibold mb-2">Request body{reqSchema.oneOf ? ` · one of ${reqSchema.oneOf.length} products (field product)` : ''}</div>
            <Table head={['Field', 'Type', 'Required', 'Rules', 'Description']}>
              {fields.map(r => <tr key={r.path.join('/')}><Td mono><span style={{ paddingLeft: (r.depth - 1) * 12 }}>{r.path.join('.').replace(/\.\[\]/g, '[]')}</span></Td><Td mono>{T.typeOf(r.resolved)}{T.isNullable(r.resolved) ? ' | null' : ''}</Td><Td>{r.required ? 'Yes' : 'No'}</Td><Td className="text-[13px] whitespace-normal">{T.constraints(r.resolved)}</Td><Td className="text-[13px] whitespace-normal">{r.resolved.description || ''}</Td></tr>)}
            </Table></div>}
          <div><div className="text-[14px] font-semibold mb-2">Responses</div>
            <Table head={['Status', 'Meaning']}>{Object.entries<any>(op.responses || {}).map(([c, r]) => <tr key={c}><Td mono>{c}</Td><Td className="whitespace-normal">{r.description}</Td></tr>)}</Table></div>
          <div><Tabs tabs={['curl', 'JavaScript', 'Python', 'Java']} value={lang} onChange={setLang} /><pre className="bg-[#262626] text-[#f4f4f4] p-3 text-[12px] font-mono overflow-auto">{samples[lang]}</pre></div>
        </div>
        <Panel title="Try it">
          <div className="space-y-3">
            {params.map((p: any) => <Input key={p.name} id={`pv-${p.name}`} label={`{${p.name}}`} mono value={pv[p.name] || ''} onChange={(v: string) => setPv({ ...pv, [p.name]: v })} />)}
            {method !== 'GET' && <TextArea id={`b-${path}`} label="Body" rows={10} value={body} onChange={setBody} />}
            <div className="font-mono text-[12px] text-[#525252] break-all">{method} {url}</div>
            <Btn kind="tertiary" onClick={send} disabled={busy || !apiKey}>{busy ? 'Sending…' : 'Send'}</Btn>
            {!apiKey && <div className="text-[12px] text-[#525252]">Enter an API key above</div>}
            {res && <div><div className="text-[14px] mb-1">{res.status >= 200 && res.status < 300 ? <Status tone="pass">{res.status}</Status> : <Status tone="fail">{res.status || 'Failed'}</Status>} <span className="text-[#525252] text-[13px]">{res.ms} ms</span></div>
              {res.headers && <pre className="text-[12px] font-mono text-[#525252] mb-1">{res.headers}</pre>}
              <pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-auto max-h-[360px]">{res.text}</pre></div>}
          </div>
        </Panel>
      </div>}
    </div>
  );
}
