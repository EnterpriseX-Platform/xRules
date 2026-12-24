'use client';
// Which value of the request, or of an earlier step, feeds each input of the rule, product or flow a step calls. Kept as
// { field: "{{input.body.x}}" }, which the runtime fills in; a person reads and types body.x, bureau.score or "a text".
import { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Dropdown } from './Dropdown';

const REQUEST = /^(body|params|query|headers)(?![\w-])/;
/** {{input.body.x}} → body.x, {{bureau.score}} → bureau.score, any other value as it is written in JSON. */
export function shownValue(v: any): string {
  if (v === undefined || v === null || v === '') return '';
  const one = typeof v === 'string' ? /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(v) : null;
  if (!one) return JSON.stringify(v);
  const rest = one[1].replace(/^input\./, ''); return REQUEST.test(rest) ? rest : one[1];
}
/** The other way round. Empty = the field is not sent. */
export function valueFrom(text: string): any {
  const s = text.trim(); if (!s) return undefined;
  if (/^(-?\d+(\.\d+)?|true|false)$/.test(s) || /^["[{]/.test(s)) { try { return JSON.parse(s); } catch { /* still being typed */ } }
  const path = s.replace(/[{}]/g, '').trim(); if (!path) return undefined;
  return `{{${REQUEST.test(path) ? 'input.' : ''}${path}}}`;
}
const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const box = 'input w-full font-mono text-[13px] min-w-0';
function ValueBox({ value, onChange, name, placeholder }: { value: any; onChange: (v: any) => void; name: string; placeholder?: string }) {
  const [text, setText] = useState(shownValue(value));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!same(valueFrom(text), value === '' ? undefined : value)) setText(shownValue(value)); }, [value]);
  return <input aria-label={`Value for ${name}`} className={box} value={text} placeholder={placeholder} onChange={e => { setText(e.target.value); onChange(valueFrom(e.target.value)); }} />;
}
function NameBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input aria-label="Field name" className={box} value={text} onChange={e => setText(e.target.value)} onBlur={() => { const v = text.trim(); if (v && v !== value) onChange(v); else setText(value); }} />;
}

export function InputMap({ d, set, inputs, label = p => p, to, asItIs, whole, from }: {
  d: any; set: (p: any) => void; /** what it is known to take in */ inputs: { name: string }[]; label?: (p: string) => string; to: 'rule' | 'product' | 'flow';
  /** the words for sending the request itself, and what is kept then */ asItIs: string; whole?: string; /** where the request's fields are */ from: string;
}) {
  const map: Record<string, any> | null = d.inputMap && typeof d.inputMap === 'object' && !Array.isArray(d.inputMap) ? d.inputMap : null;
  // one value of an earlier step sent as it is, written by an import or an older editor
  const other = typeof d.inputMap === 'string' && d.inputMap && d.inputMap !== (whole ?? (to === 'product' ? '{{input.body}}' : undefined)) ? d.inputMap as string : null;
  const known = new Set(inputs.map(f => f.name)); const more = Object.keys(map || {}).filter(k => !known.has(k));
  const put = (name: string, v: any) => { const { [name]: _old, ...rest } = map || {}; set({ inputMap: v === undefined && known.has(name) ? rest : { ...(map || {}), [name]: v ?? '' } }); };
  const rename = (name: string, next: string) => { if (map && !(next in map)) set({ inputMap: Object.fromEntries(Object.entries(map).map(([k, v]) => [k === name ? next : k, v])) }); };
  const add = () => { let i = more.length + 1; while (`field${i}` in (map || {}) || known.has(`field${i}`)) i++; set({ inputMap: { ...(map || {}), [`field${i}`]: '' } }); };
  const sample = (name: string) => shownValue(`{{${from}${name}}}`);
  return <>
    <div className="space-y-1.5">
      <div className="text-[12px] text-[#525252]">Send to the {to}</div>
      <Dropdown value={map ? 'map' : other ? 'other' : 'whole'} label={`Send to the ${to}`} onChange={v => { if (v === 'whole') set({ inputMap: whole }); else if (v === 'map' && !map) set({ inputMap: Object.fromEntries(inputs.map(f => [f.name, `{{${from}${f.name}}}`])) }); }}
        options={[{ value: 'whole', label: asItIs }, ...(other ? [{ value: 'other', label: shownValue(other) }] : []), { value: 'map', label: 'Fields I match' }]} />
    </div>
    {map && <div className="space-y-1">
      <div className="grid grid-cols-[1fr_1fr_28px] gap-1 text-[12px] text-[#525252]"><span>{to[0].toUpperCase() + to.slice(1)} needs</span><span>Value</span><span /></div>
      {inputs.map(f => (
        <div key={f.name} className="grid grid-cols-[1fr_1fr_28px] gap-1 items-center">
          <span className="text-[14px] truncate" title={f.name}>{label(f.name)}</span>
          <ValueBox name={label(f.name)} value={map[f.name]} placeholder={sample(f.name)} onChange={v => put(f.name, v)} /><span />
        </div>
      ))}
      {more.map((k, i) => (
        <div key={`more${i}`} className="grid grid-cols-[1fr_1fr_28px] gap-1 items-center">
          <NameBox value={k} onChange={v => rename(k, v)} />
          <ValueBox name={k} value={map[k]} placeholder={sample(k)} onChange={v => put(k, v)} />
          <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" aria-label={`Remove ${k}`} onClick={() => { const { [k]: _gone, ...rest } = map; set({ inputMap: rest }); }}><X className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] flex items-center gap-1" onClick={add}><Plus className="h-4 w-4" /> Add field</button>
    </div>}
  </>;
}
