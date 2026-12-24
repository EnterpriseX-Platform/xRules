'use client';
// Script rule: the code, and under it the variables it reads.
// Definition shape: { source: string, language: 'javascript' }
import { Locked, useReadOnly } from './ReadOnly';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import { Trash2 } from 'lucide-react';
import { Btn } from '@/components/pipeline/ui';

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

const STARTER = `// Build the output object and return it. The runtime injects:
//   input         — request payload typed by your Input Schema
//   ruleVariables — the variables under the script
//   DR.solve(slugOrId, payload) — call another rule and use its output
//
// You MUST end with: return output;

const score = input.amount * 0.1 + (input.tier === 'platinum' ? 100 : 0);
const output = {
  approved: score > 50,
  score,
};
return output;
`;

interface RuleVar { name: string; value: string }

export function ScriptingDesigner({
  definition, ruleVariables, onChange, onVariablesChange,
}: {
  definition: any;
  ruleVariables: any;
  onChange: (next: any) => void;
  onVariablesChange: (vars: Record<string, any>) => void;
}) {
  const [source, setSource] = useState<string>(definition?.source || STARTER);
  const initialVars: RuleVar[] = ruleVariables
    ? Object.entries(ruleVariables).map(([name, value]) => ({ name, value: typeof value === 'string' ? value : JSON.stringify(value) }))
    : [];
  const [vars, setVars] = useState<RuleVar[]>(initialVars);

  const readOnly = useReadOnly();
  // what else the rule holds (its time limit) stays; a rule written as a sentence is a script once its code is changed by hand
  function emitSource(s: string) {
    setSource(s); const { sentence: _s, ast: _a, ...kept } = definition || {};
    onChange({ ...kept, source: s, language: 'javascript' });
  }
  function emitVars(next: RuleVar[]) {
    setVars(next);
    const obj: Record<string, any> = {};
    for (const v of next) {
      try { obj[v.name] = JSON.parse(v.value); }
      catch { obj[v.name] = v.value; }
    }
    onVariablesChange(obj);
  }

  return (
    <div className="space-y-6">
      <div className="list-box overflow-hidden">
        <MonacoEditor
          height="540px"
          language="javascript"
          value={source}
          onChange={(v) => emitSource(v || '')}
          options={{
            readOnly,
            minimap: { enabled: false },
            fontSize: 13,
            fontFamily: 'JetBrains Mono, monospace',
            tabSize: 2,
            renderLineHighlight: 'gutter',
          }}
        />
      </div>

      <Locked className="max-w-[760px] space-y-3">
        <div>
          <h2 className="m-0 text-[16px] text-[#161616]">Variables</h2>
          <div className="mt-1 text-[13px] text-[#525252]">Read as <code className="font-mono">ruleVariables.name</code>; text goes in quotes</div>
        </div>
        {vars.length === 0 && <div className="text-[14px] text-[#525252]">No variables yet</div>}
        {vars.map((v, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] sm:grid-cols-[200px_minmax(0,1fr)_auto] items-start gap-2">
            <input
              className="input w-full font-mono text-[13px]"
              aria-label={`Name of variable ${i + 1}`}
              placeholder="Name"
              value={v.name}
              onChange={(e) => emitVars(vars.map((x, idx) => idx === i ? { ...x, name: e.target.value } : x))}
            />
            <textarea
              rows={1}
              className="input !h-auto min-h-10 w-full py-2 font-mono text-[13px] col-span-2 row-start-2 sm:col-span-1 sm:row-start-auto"
              aria-label={`Value of ${v.name || `variable ${i + 1}`}`}
              placeholder='"hello" or 42 or [1,2,3]'
              value={v.value}
              onChange={(e) => emitVars(vars.map((x, idx) => idx === i ? { ...x, value: e.target.value } : x))}
            />
            <button type="button" data-edit title={`Remove ${v.name || 'variable'}`} aria-label={`Remove ${v.name || 'variable'}`} className="h-10 w-10 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8] col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto" onClick={() => emitVars(vars.filter((_, idx) => idx !== i))}>
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        <Btn kind="tertiary" data-edit onClick={() => emitVars([...vars, { name: `var${vars.length + 1}`, value: '""' }])}>Add variable</Btn>
      </Locked>
    </div>
  );
}
