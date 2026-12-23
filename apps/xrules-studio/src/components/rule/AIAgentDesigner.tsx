'use client';
// AI agent rule: the prompt with its results, explanation and attachments in tabs; the model and its settings beside it.
// Definition shape:
// { modelConnectorId, model, cacheEnabled, explainable, prompt, annotations, attachments }
import { Locked, useReadOnly } from './ReadOnly';
import { useAiModel, NoAiModel } from '@/lib/ai';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { connectionsApi } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { Select } from '@/components/ui/Select';
import { Btn } from '@/components/pipeline/ui';

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

const lbl = 'block text-[12px] text-[#525252] mb-1.5';
interface Annotation { field: string; type: 'text' | 'number' | 'boolean' | 'object' | 'array' | 'auto'; description: string }
interface Attachment { filename: string; ref: string }

export function AIAgentDesigner({
  definition, projectId, inputSchema, ruleVariables, onChange,
}: {
  definition: any;
  projectId: string;
  inputSchema?: any;
  ruleVariables?: any;
  onChange: (next: any) => void;
}) {
  const [tab, setTab] = useState<'prompt' | 'annotations' | 'explainable' | 'attachments'>('prompt');
  const [modelConnectorId, setModelConnectorId] = useState<string>(definition?.modelConnectorId || '');
  const [model, setModel] = useState<string>(definition?.model || '');
  const [cacheEnabled, setCacheEnabled] = useState<boolean>(!!definition?.cacheEnabled);
  const [explainable, setExplainable] = useState<boolean>(!!definition?.explainable);
  const [prompt, setPrompt] = useState<string>(definition?.prompt || 'You are a helpful assistant. Given the input fields, produce JSON matching the output schema.\n\nInput:\n{input}\n');
  const [annotations, setAnnotations] = useState<Annotation[]>(definition?.annotations || []);
  const [attachments, setAttachments] = useState<Attachment[]>(definition?.attachments || []);

  // chosen by name, also when the person's team may not view connections; how a connection is tagged comes with the full list
  const { data: names } = useQuery(namesOf('connection', projectId));
  const { data: full } = useQuery({
    queryKey: ['connections', projectId],
    queryFn: () => connectionsApi.list(projectId),
  });
  const connections = withDetails<any>(names, full);
  // AI-model connectors specifically (filter by type if backend tags them)
  const aiConnectors = connections.filter((c: any) =>
    String(c.type).toLowerCase() === 'http' || c.meta?.kind === 'ai',
  );

  const readOnly = useReadOnly();
  function emit(p: any = {}) {
    onChange({
      modelConnectorId, model, cacheEnabled, explainable, prompt, annotations, attachments,
      ...p,
    });
  }

  function setPart<K extends string>(key: K, value: any, alsoSet: () => void) {
    alsoSet();
    emit({ [key]: value });
  }

  const aiM = useAiModel();
  return (
    <>
    {aiM.ready && !aiM.connected && (
      <div className="mb-3 px-4 py-3 border-l-[3px] border-[#f1c21b] bg-[#fcf4d6] text-[14px] flex items-center gap-3">
        <span>This rule cannot run until an AI model is connected.</span><NoAiModel />
      </div>
    )}
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px] items-start">
      <div className="min-w-0">
        <div className="mb-3">
          <div className="tabs-row">
            <button className={`tab ${tab === 'prompt' ? 'tab-active' : ''}`} onClick={() => setTab('prompt')}>Prompt</button>
            <button className={`tab ${tab === 'annotations' ? 'tab-active' : ''}`} onClick={() => setTab('annotations')}>Results</button>
            <button className={`tab ${tab === 'explainable' ? 'tab-active' : ''}`} onClick={() => setTab('explainable')} disabled={!explainable} title={explainable ? undefined : 'Turn on Explain each answer first'}>Explanation</button>
            <button className={`tab ${tab === 'attachments' ? 'tab-active' : ''}`} onClick={() => setTab('attachments')}>Attachments</button>
          </div>
        </div>

        {tab === 'prompt' && (
          <div className="list-box overflow-hidden">
            <MonacoEditor
              height="500px"
              language="markdown"
              value={prompt}
              onChange={(v) => setPart('prompt', v || '', () => setPrompt(v || ''))}
              options={{ readOnly, minimap: { enabled: false }, fontSize: 13, wordWrap: 'on' }}
            />
          </div>
        )}

        {tab === 'annotations' && (<Locked>
          <AnnotationsTab
            annotations={annotations}
            outputFields={[]}
            onChange={(a) => setPart('annotations', a, () => setAnnotations(a))}
          />
        </Locked>)}

        {tab === 'explainable' && (
          <div className="text-[14px]">
            <div className="mb-2 text-[#525252]">Added to every result</div>
            <ul className="m-0 p-0 list-none space-y-1">
              <li><code className="font-mono text-[13px]">probability</code>: how sure the model is, 0 to 1</li>
              <li><code className="font-mono text-[13px]">reason</code>: why, in one short sentence</li>
              <li><code className="font-mono text-[13px]">source_fragments</code>: the parts of the input it rests on</li>
              <li><code className="font-mono text-[13px]">warnings</code>: low confidence or missing data</li>
            </ul>
          </div>
        )}

        {tab === 'attachments' && (
          <Locked><AttachmentsTab attachments={attachments} onChange={(a) => setPart('attachments', a, () => setAttachments(a))} /></Locked>
        )}
      </div>

      <Locked className="space-y-4">
        <div>
          <label htmlFor="ai-model" className={lbl}>Model</label>
          <input
            id="ai-model"
            className="input w-full"
            placeholder="Default model"
            value={model}
            onChange={(e) => setPart('model', e.target.value, () => setModel(e.target.value))}
          />
        </div>
        <div>
          <label htmlFor="ai-connection" className={lbl}>Connection</label>
          <Select
            id="ai-connection"
            className="input w-full"
            value={modelConnectorId}
            onChange={(e) => setPart('modelConnectorId', e.target.value, () => setModelConnectorId(e.target.value))}
          >
            <option value="">Choose a connection</option>
            {aiConnectors.map((c: any) => <option key={c.id} value={c.id}>{c.name} ({c.type})</option>)}
          </Select>
          {aiConnectors.length === 0 && (
            <div className="text-[13px] text-[#525252] mt-1">No connection to an AI model yet</div>
          )}
        </div>
        <ToggleRow label="Keep answers" hint="The same data gets the same answer without a new call"
          value={cacheEnabled} onChange={(v) => setPart('cacheEnabled', v, () => setCacheEnabled(v))} />
        <ToggleRow label="Explain each answer" hint="Adds probability, reason, source_fragments and warnings to the result"
          value={explainable} onChange={(v) => setPart('explainable', v, () => setExplainable(v))} />

        <div>
          <div className={lbl}>What the prompt can read</div>
          <div className="space-y-2">
            <DictGroup label="Input" items={inputSchema?.properties ? Object.keys(inputSchema.properties) : []} prefix="input." />
            <DictGroup label="Variables" items={ruleVariables ? Object.keys(ruleVariables) : []} prefix="variables." />
            <DictGroup label="Attachments" items={attachments.map(a => a.filename)} prefix="attachments." />
          </div>
        </div>
      </Locked>
    </div>
    </>
  );
}

function ToggleRow({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 cursor-pointer">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#161616]" />
      <div>
        <div className="text-[14px]">{label}</div>
        {hint && <div className="text-[13px] text-[#525252]">{hint}</div>}
      </div>
    </label>
  );
}

function DictGroup({ label, items, prefix }: { label: string; items: string[]; prefix: string }) {
  if (items.length === 0) return null;
  return (
    <div>
      <div className="text-[13px] text-[#525252]">{label}</div>
      <div className="mt-0.5 space-y-0.5">
        {items.map(name => (
          <div key={name} className="font-mono text-[13px] break-all">{`{${prefix}${name}}`}</div>
        ))}
      </div>
    </div>
  );
}

function AnnotationsTab({ annotations, outputFields, onChange }: { annotations: Annotation[]; outputFields: string[]; onChange: (a: Annotation[]) => void }) {
  function set(i: number, patch: Partial<Annotation>) {
    onChange(annotations.map((a, idx) => idx === i ? { ...a, ...patch } : a));
  }
  return (
    <div className="space-y-2">
      <div className="text-[14px] text-[#525252]">What the model should put in each result</div>
      {annotations.map((a, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_120px_36px] md:grid-cols-[180px_120px_minmax(0,1fr)_36px] gap-2">
          <input aria-label={`Name of result ${i + 1}`} className="input w-full font-mono text-[13px]" placeholder="Name" value={a.field} onChange={(e) => set(i, { field: e.target.value })} />
          <Select aria-label={`Type of ${a.field || `result ${i + 1}`}`} className="input w-full" value={a.type} onChange={(e) => set(i, { type: e.target.value as any })}>
            <option value="auto">Auto</option>
            <option value="text">Text</option>
            <option value="number">Number</option>
            <option value="boolean">Boolean</option>
            <option value="object">Object</option>
            <option value="array">Array</option>
          </Select>
          <input aria-label={`Meaning of ${a.field || `result ${i + 1}`}`} className="input w-full col-span-3 row-start-2 md:col-span-1 md:row-start-auto" placeholder="What it means" value={a.description} onChange={(e) => set(i, { description: e.target.value })} />
          <button type="button" title={`Remove ${a.field || 'result'}`} aria-label={`Remove ${a.field || 'result'}`} className="h-10 w-9 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8] col-start-3 row-start-1 md:col-start-auto md:row-start-auto" onClick={() => onChange(annotations.filter((_, idx) => idx !== i))}>
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      ))}
      <Btn kind="tertiary" data-edit onClick={() => onChange([...annotations, { field: '', type: 'auto', description: '' }])}>Add result</Btn>
    </div>
  );
}

function AttachmentsTab({ attachments, onChange }: { attachments: Attachment[]; onChange: (a: Attachment[]) => void }) {
  return (
    <div className="space-y-2">
      <div className="text-[14px] text-[#525252]">Documents the prompt can read, by their file name</div>
      {attachments.map((a, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_36px] gap-2">
          <input aria-label={`File name of attachment ${i + 1}`} className="input w-full font-mono text-[13px]" placeholder="policy.pdf" value={a.filename} onChange={(e) => onChange(attachments.map((x, idx) => idx === i ? { ...x, filename: e.target.value } : x))} />
          <input aria-label={`Address of ${a.filename || `attachment ${i + 1}`}`} className="input w-full font-mono text-[13px]" placeholder="Address" value={a.ref} onChange={(e) => onChange(attachments.map((x, idx) => idx === i ? { ...x, ref: e.target.value } : x))} />
          <button type="button" title={`Remove ${a.filename || 'attachment'}`} aria-label={`Remove ${a.filename || 'attachment'}`} className="h-10 w-9 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8]" onClick={() => onChange(attachments.filter((_, idx) => idx !== i))}>
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      ))}
      <Btn kind="tertiary" data-edit onClick={() => onChange([...attachments, { filename: '', ref: '' }])}>Add attachment</Btn>
    </div>
  );
}
