'use client';

// DR-style Decision Table designer.
// Layout: hit policy + columns + rows + Else row + bulk row ops + duplicate-detect badge.
// Colors: condition cells (LHS) tinted yellow; result cells (RHS) tinted green.
// Rule definition shape kept compatible:
//   { hitPolicy: 'FIRST'|'ARRAY'|..., inputs:[{name,type,label}], outputs:[...], rules:[{id,inputs:[...],outputs:[...]}] }
import { Locked, useReadOnly } from './ReadOnly';
import { ValueCombo } from './ValueCombo';
import { useMemo, useState, useEffect } from 'react';
import { toastRemoved } from '@/lib/listRemove';

// Module-level cache so the trace highlight survives DEFINITION ↔ TEST tab switches.
let lastTrace: Record<string, any> | null = null;
import { Plus, Trash2, Copy, Check, AlertTriangle, Search, ArrowDown } from 'lucide-react';
import { OPERATORS, HIT_POLICIES, formatCellExpression, parseCellExpression } from './operators';
import { cn } from '@/lib/cn';
import { Select } from '@/components/ui/Select';

type ColumnSide = 'condition' | 'result';
interface Column { name: string; type: string; label?: string; side: ColumnSide }
interface Row { id: string; inputs: any[]; outputs: any[]; annotation?: string; match?: string; or?: { match?: string; when: Record<string, any> }[]; reasons?: string[] }

interface DefShape {
  hitPolicy?: string;
  inputs?: any[];
  outputs?: any[];
  rules?: any[];
}

export function TableDesigner({
  definition, inputSchema, outputSchema, onChange, hidePolicy, label = (k: string) => k, reasons = [], valuesOf,
}: {
  valuesOf?: (name: string) => string[];
  hidePolicy?: boolean; label?: (k: string) => string; reasons?: { code: string; text: string }[];
  definition: any;
  inputSchema?: any;
  outputSchema?: any;
  onChange: (next: DefShape) => void;
}) {
  // Normalize incoming definition into local working state
  const [hitPolicy, setHitPolicy] = useState<string>(definition?.hitPolicy || 'STANDARD');
  const [inputs, setInputs] = useState<Column[]>(() => normalizeColumns(definition?.inputs, inputSchema, 'condition'));
  const [outputs, setOutputs] = useState<Column[]>(() => normalizeColumns(definition?.outputs, outputSchema, 'result'));
  const [rows, setRows] = useState<Row[]>(() => (definition?.rules || []).map((r: any, i: number) => ({
    ...r, id: r.id || `r${i}`, inputs: r.inputs || [], outputs: r.outputs || [], annotation: r.annotation,
  })));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // lines written with "or" groups or reasons in the Sentences view, shown read-only here
  const hasOr = rows.some(r => (r.or || []).length || r.match === 'any');
  const hasReasons = rows.some(r => (r.reasons || []).length);
  const cellText = (name: string, cell: any) => `${label(name)} ${String(cell).trim()}`;
  const orText = (r: Row) => [
    ...(r.match === 'any' ? ['any one of the conditions on the left'] : []),
    ...(r.or || []).map(g => Object.entries(g.when || {}).map(([n, c]) => cellText(n, c)).join(g.match === 'any' ? ' or ' : ' and ')),
  ].join(' · or ');
  const [search, setSearch] = useState('');

  // Trace overlay — when the Test tab runs the rule, highlight rows whose
  // conditions all match the test input. Approximate (doesn't yet honour
  // engine's hit policy) but visually useful.
  // Read persisted trace from window so it survives tab switches.
  const [traceInput, setTraceInput] = useState<Record<string, any> | null>(() => {
    if (typeof window === 'undefined') return null;
    return (window as any).__xrulesLastTrace?.input || null;
  });
  useEffect(() => {
    const persisted = (window as any).__xrulesLastTrace;
    if (persisted?.input) setTraceInput(persisted.input);
    const handler = (e: any) => {
      if (e.detail?.input && typeof e.detail.input === 'object') {
        setTraceInput(e.detail.input);
      }
    };
    window.addEventListener('xrules:test-trace', handler);
    return () => window.removeEventListener('xrules:test-trace', handler);
  }, []);
  const matchedRowIds = useMemo(() => {
    if (!traceInput) return new Set<string>();
    const out = new Set<string>();
    for (const row of rows) {
      let allMatch = true;
      let anyConditionEvaluated = false;
      for (let i = 0; i < inputs.length; i++) {
        const col = inputs[i];
        const cell = row.inputs?.[i];
        if (cell === undefined || cell === null) continue;
        // Wildcard cells — these always pass.
        if (typeof cell === 'string') {
          const trimmed = cell.trim();
          if (!trimmed || trimmed === 'ANY' || trimmed === '*' || trimmed === '_') continue;
        }
        if (typeof cell === 'object' && (cell.op === 'ANY' || cell.value === undefined || cell.value === null || cell.value === '')) continue;
        anyConditionEvaluated = true;
        const inp = traceInput[col.name];
        if (!evalCellMatch(cell, inp)) { allMatch = false; break; }
      }
      if (allMatch && anyConditionEvaluated) out.add(row.id);
    }
    return out;
  }, [traceInput, rows, inputs]);

  const readOnly = useReadOnly();
  // Push a snapshot up to parent whenever we mutate
  function emit(next: Partial<{ hitPolicy: string; inputs: Column[]; outputs: Column[]; rows: Row[] }>) {
    const merged = {
      hitPolicy: next.hitPolicy ?? hitPolicy,
      inputs: (next.inputs ?? inputs).map(({ side, ...c }) => c),
      outputs: (next.outputs ?? outputs).map(({ side, ...c }) => c),
      rules: (next.rows ?? rows).map(r => ({ ...r, id: r.id, inputs: r.inputs, outputs: r.outputs, annotation: r.annotation })),
    };
    onChange(merged);
  }

  // Detect duplicate rows by signature of all input cells
  const duplicates = useMemo(() => {
    const groups = new Map<string, string[]>();
    rows.forEach(r => {
      const key = JSON.stringify(r.inputs);
      const list = groups.get(key) || [];
      list.push(r.id);
      groups.set(key, list);
    });
    const dup = new Set<string>();
    groups.forEach((ids) => { if (ids.length > 1) ids.forEach((i: string) => dup.add(i)); });
    return dup;
  }, [rows]);

  const filteredRowIds = useMemo(() => {
    if (!search) return new Set(rows.map(r => r.id));
    const q = search.toLowerCase();
    return new Set(rows.filter(r =>
      r.id.toLowerCase().includes(q) ||
      (r.annotation || '').toLowerCase().includes(q) ||
      JSON.stringify(r.inputs).toLowerCase().includes(q) ||
      JSON.stringify(r.outputs).toLowerCase().includes(q)
    ).map(r => r.id));
  }, [rows, search]);

  function addRow(asElse = false) {
    const id = 'r' + Date.now().toString(36);
    const ins = inputs.map(() => asElse ? '_else_' : '-');
    const outs = outputs.map(() => null);
    const next = [...rows, { id, inputs: ins, outputs: outs }];
    setRows(next); emit({ rows: next });
  }
  // every destructive edit says what changed and can be undone (toast with Undo)
  function undoable(message: string) {
    (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);
    const snap = { hitPolicy, inputs, outputs, rows };
    toastRemoved(message, async () => { setHitPolicy(snap.hitPolicy); setInputs(snap.inputs); setOutputs(snap.outputs); setRows(snap.rows); emit(snap); });
  }
  function removeSelected() {
    undoable(`Removed ${selected.size} row${selected.size === 1 ? '' : 's'}`);
    const next = rows.filter(r => !selected.has(r.id));
    setRows(next); setSelected(new Set()); emit({ rows: next });
  }
  function duplicateRow(id: string) {
    const r = rows.find(x => x.id === id);
    if (!r) return;
    undoable(`Duplicated row ${rows.findIndex(x => x.id === id) + 1}`);
    const clone = { ...r, id: 'r' + Date.now().toString(36), inputs: [...r.inputs], outputs: [...r.outputs] };
    const idx = rows.findIndex(x => x.id === id);
    const next = [...rows.slice(0, idx + 1), clone, ...rows.slice(idx + 1)];
    setRows(next); emit({ rows: next });
  }
  function setCell(rowId: string, side: 'inputs' | 'outputs', colIdx: number, value: any) {
    const next = rows.map(r => r.id !== rowId ? r : { ...r, [side]: r[side].map((v: any, i: number) => i === colIdx ? value : v) });
    setRows(next); emit({ rows: next });
  }
  function addColumn(side: ColumnSide) {
    const list = side === 'condition' ? inputs : outputs;
    const setList = side === 'condition' ? setInputs : setOutputs;
    const next = [...list, { name: side === 'condition' ? `input${list.length + 1}` : `output${list.length + 1}`, type: 'string', side }];
    setList(next);
    // Pad existing rows
    const padded = rows.map(r => ({
      ...r,
      [side === 'condition' ? 'inputs' : 'outputs']: [...r[side === 'condition' ? 'inputs' : 'outputs'], side === 'condition' ? '-' : null],
    }));
    setRows(padded);
    emit({
      [side === 'condition' ? 'inputs' : 'outputs']: next,
      rows: padded,
    } as any);
  }
  function removeColumn(side: ColumnSide, colIdx: number) {
    const list = side === 'condition' ? inputs : outputs;
    const setList = side === 'condition' ? setInputs : setOutputs;
    undoable(`Removed column ${list[colIdx]?.name || colIdx + 1}`);
    const nextCols = list.filter((_, i) => i !== colIdx);
    setList(nextCols);
    const nextRows = rows.map(r => ({
      ...r,
      [side === 'condition' ? 'inputs' : 'outputs']: r[side === 'condition' ? 'inputs' : 'outputs'].filter((_: any, i: number) => i !== colIdx),
    }));
    setRows(nextRows);
    emit({
      [side === 'condition' ? 'inputs' : 'outputs']: nextCols,
      rows: nextRows,
    } as any);
  }

  return (
    <div className="space-y-3">
      {/* Toolbar — hit policy + search + duplicate badge */}
      <div className="card p-3 flex items-center gap-3 flex-wrap">
        {!hidePolicy && <><span className="label-section">Hit Policy</span>
        <Select disabled={readOnly}
          className="input h-8 text-xs"
          value={hitPolicy}
          onChange={(e) => { setHitPolicy(e.target.value); emit({ hitPolicy: e.target.value }); }}
        >
          {HIT_POLICIES.map(p => <option key={p.code} value={p.code}>{p.label} — {p.description}</option>)}
        </Select></>}

        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-subtle" />
          <input
            className="input w-full pl-9 h-8 text-xs"
            placeholder="Find lines"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        {duplicates.size > 0 && (
          <span className="pill pill-warn">
            <AlertTriangle className="h-3 w-3" />
            {duplicates.size} duplicate row{duplicates.size > 1 ? 's' : ''}
          </span>
        )}

        {!readOnly && selected.size > 0 && (
          <button className="btn-outline text-danger text-xs" onClick={removeSelected}>
            <Trash2 className="h-3 w-3" />
            Delete {selected.size}
          </button>
        )}

        {!readOnly && <><button className="btn-ghost text-xs ml-auto" onClick={() => addColumn('condition')}>
          <Plus className="h-3 w-3" /> Condition col
        </button>
        <button className="btn-ghost text-xs" onClick={() => addColumn('result')}>
          <Plus className="h-3 w-3" /> Result col
        </button>
        <button className="btn-primary text-xs" onClick={() => addRow(false)}>
          <Plus className="h-3 w-3" /> Row
        </button>
        <button className="btn-outline text-xs" onClick={() => addRow(true)}>
          <ArrowDown className="h-3 w-3" /> Else row
        </button></>}
      </div>

      {/* Grid */}
      <Locked className="card overflow-x-auto">
        <table className="w-full text-[14px]">
          <thead>
            <tr className="border-b border-border">
              <th className="px-2 py-2 w-10">
                <input
                  type="checkbox"
                  checked={selected.size === rows.length && rows.length > 0}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map(r => r.id)) : new Set())}
                />
              </th>
              <th className="px-2 py-2 w-10 text-subtle">#</th>
              {inputs.map((c, i) => (
                <ColumnHeader key={'i' + i} label={label} col={c} side="condition" inputSchema={inputSchema}
                  onUpdate={(next) => { const nx = inputs.map((x, idx) => idx === i ? { ...next, side: 'condition' as const } : x); setInputs(nx); emit({ inputs: nx }); }}
                  onRemove={() => removeColumn('condition', i)} />
              ))}
              <th className="px-1 py-2 border-l border-border" />
              {outputs.map((c, i) => (
                <ColumnHeader key={'o' + i} label={label} col={c} side="result" inputSchema={outputSchema}
                  onUpdate={(next) => { const nx = outputs.map((x, idx) => idx === i ? { ...next, side: 'result' as const } : x); setOutputs(nx); emit({ outputs: nx }); }}
                  onRemove={() => removeColumn('result', i)} />
              ))}
              {hasOr && <th className="px-2 py-2 text-left whitespace-nowrap">Or when</th>}
              {hasReasons && <th className="px-2 py-2 text-left whitespace-nowrap">Reasons</th>}
              <th className="px-2 py-2">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={3 + inputs.length + outputs.length + 1 + (hasOr ? 1 : 0) + (hasReasons ? 1 : 0)} className="text-center py-12 text-subtle">No rows</td></tr>
            )}
            {rows.map((r, ri) => {
              const isElse = r.inputs.every((v: any) => v === '_else_' || v === 'ELSE');
              const isDup = duplicates.has(r.id);
              const visible = filteredRowIds.has(r.id);
              if (!visible) return null;
              const isMatched = matchedRowIds.has(r.id);
              return (
                <tr key={r.id} data-row={ri + 1} className={cn(
                  'border-b border-border/50 transition-colors',
                  isMatched && 'ring-2 ring-ok/40 bg-ok/10',
                  !isMatched && isDup && 'bg-warn/5',
                  !isMatched && isElse && 'bg-mint/5',
                  !isMatched && selected.has(r.id) && 'bg-accent/5',
                )}>
                  <td className="px-2 py-1.5 align-middle">
                    <input
                      type="checkbox"
                      checked={selected.has(r.id)}
                      onChange={(e) => {
                        const next = new Set(selected);
                        if (e.target.checked) next.add(r.id); else next.delete(r.id);
                        setSelected(next);
                      }}
                    />
                  </td>
                  <td className="px-2 py-1.5 text-subtle tabular-nums">{ri + 1}</td>
                  {inputs.map((c, ci) => (
                    <td key={ci} className="border-r border-border/30 bg-warn/[0.04]">
                      <Cell side="condition" label={`${c.name}, row ${ri + 1}`} values={valuesOf?.(c.name) || []} value={r.inputs[ci]} onChange={(v) => setCell(r.id, 'inputs', ci, v)} />
                    </td>
                  ))}
                  <td className="bg-border/30 w-px" />
                  {outputs.map((_, ci) => (
                    <td key={ci} className="border-r border-border/30 bg-ok/[0.04]">
                      <ResultCell value={r.outputs[ci]} onChange={(v) => setCell(r.id, 'outputs', ci, v)} />
                    </td>
                  ))}
                  {hasOr && <td className="px-2 py-1.5 text-[13px] min-w-[200px] align-middle">{orText(r)}</td>}
                  {hasReasons && <td className="px-2 py-1.5 text-[13px] align-middle whitespace-nowrap">{(r.reasons || []).map(c => <div key={c}><span className="font-mono">{c}</span> {reasons.find(x => x.code === c)?.text || ''}</div>)}</td>}
                  <td className="px-2 py-1.5">
                    <input
                      className="bg-transparent w-full text-subtle text-[11px] outline-none"
                      placeholder="Note"
                      value={r.annotation || ''}
                      onChange={(e) => {
                        const next = rows.map(x => x.id === r.id ? { ...x, annotation: e.target.value } : x);
                        setRows(next); emit({ rows: next });
                      }}
                    />
                  </td>
                  <td>
                    <button data-edit className="btn-ghost p-1" title="Duplicate row" aria-label={`Duplicate row ${ri + 1}`} onClick={() => duplicateRow(r.id)}><Copy className="h-3 w-3" /></button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Locked>

    </div>
  );
}

function ColumnHeader({ col, side, inputSchema, onUpdate, onRemove, label = (k: string) => k }: {
  label?: (k: string) => string;
  col: Column; side: ColumnSide; inputSchema?: any;
  onUpdate: (c: Column) => void; onRemove: () => void;
}) {
  const fields = inputSchema?.properties ? Object.keys(inputSchema.properties) : [];
  return (
    <th className="px-2 py-1.5 text-left align-top min-w-[120px] border-r border-border/30">
      <div className="flex items-start gap-1">
        <div className="flex-1 min-w-0">
          {label(col.name) !== col.name ? <div className="text-[14px] font-semibold text-[#161616] leading-5 truncate" title={col.name}>{label(col.name)}</div> : <>
          {fields.length > 0 ? (
            <Select
              className="bg-transparent border-0 outline-none text-[#161616] text-[14px] w-full p-0 cursor-pointer"
              value={col.name}
              onChange={(e) => onUpdate({ ...col, name: e.target.value })}
            >
              {!fields.includes(col.name) && <option value={col.name}>{col.name} (custom)</option>}
              {fields.map(f => <option key={f} value={f}>{f}</option>)}
            </Select>
          ) : (
            <input
              aria-label="Column name"
              className="bg-transparent border-0 outline-none text-[#161616] text-[14px] w-full p-0"
              value={col.name}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => onUpdate({ ...col, name: e.target.value })}
            />
          )}
          </>}
          <div className="flex items-center gap-1 mt-0.5 text-[12px] text-[#525252]">
            <span>{side === 'condition' ? 'If' : 'Then'} ·</span>
            <Select aria-label={`Type of ${col.name}`} value={col.type || 'string'} onChange={(e) => onUpdate({ ...col, type: e.target.value })}
              className="w-24 h-6 text-[11px] !bg-transparent !border-0 !px-1">
              <option value="string">Text</option>
              <option value="number">Number</option>
              <option value="boolean">Yes / No</option>
              <option value="date">Date</option>
            </Select>
          </div>
        </div>
        <button className="p-0.5 text-[#525252] hover:text-[#161616]" onClick={onRemove} title="Remove column" aria-label={`Remove column ${col.name}`}>
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </th>
  );
}

function Cell({ side, value, onChange, values = [], label }: { side: ColumnSide; value: any; onChange: (v: any) => void; values?: string[]; label?: string }) {
  // Decompose existing value into operator + args, render dropdown + 1 or 2 inputs.
  const parsed = parseCellExpression(value);
  const opSpec = OPERATORS.find(o => o.code === parsed.operator) || OPERATORS[0];

  function setOp(code: string) {
    const spec = OPERATORS.find(o => o.code === code)!;
    const args = parsed.args.slice(0, spec.argCount);
    while (args.length < spec.argCount) args.push('');
    onChange(formatCellExpression(spec.code, args));
  }
  function setArg(i: number, v: string) {
    const args = [...parsed.args];
    args[i] = v;
    onChange(formatCellExpression(parsed.operator, args));
  }

  return (
    <div className="flex items-center gap-1 px-1 py-1">
      <Select
        aria-label={label ? `Operator for ${label}` : "Operator"}
        className="w-24 shrink-0 h-8 text-[14px]"
        value={parsed.operator}
        onChange={(e) => setOp(e.target.value)}
      >
        {OPERATORS.map(op => <option key={op.code} value={op.code}>{op.code}</option>)}
      </Select>
      {opSpec.argCount === 1 && values.length > 0 && (
        <ValueCombo ariaLabel="Condition value" value={String(parsed.args[0] ?? '')} values={values} onChange={v => setArg(0, v)}
          className="h-8 px-2 bg-white border-b border-[#8d8d8d] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 text-[14px] text-text w-full min-w-[60px]" />
      )}
      {opSpec.argCount >= 1 && !(opSpec.argCount === 1 && values.length > 0) && (
        <input
          aria-label="Condition value"
          className="h-8 px-2 bg-white border-b border-[#8d8d8d] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 text-[14px] text-text flex-1 min-w-[60px]"
          placeholder="value"
          value={parsed.args[0] ?? ''}
          onChange={(e) => setArg(0, e.target.value)}
        />
      )}
      {opSpec.argCount === 2 && (
        <>
          <span className="text-[10px] text-subtle">AND</span>
          <input
            aria-label="Condition value 2"
            className="h-8 px-2 bg-white border-b border-[#8d8d8d] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 text-[14px] text-text flex-1 min-w-[60px]"
            placeholder="value"
            value={parsed.args[1] ?? ''}
            onChange={(e) => setArg(1, e.target.value)}
          />
        </>
      )}
    </div>
  );
}

function ResultCell({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const stringValue = value === null || value === undefined ? '' : String(value);
  return (
    <input
      className="bg-transparent border-0 outline-none text-[14px] text-[#161616] w-full px-2 py-1.5"
      value={stringValue}
      onChange={(e) => {
        const v = e.target.value;
        if (v === 'true') onChange(true);
        else if (v === 'false') onChange(false);
        else if (v === '') onChange(null);
        else if (/^-?\d+(\.\d+)?$/.test(v)) onChange(Number(v));
        else onChange(v);
      }}
      placeholder="value"
    />
  );
}

function normalizeColumns(stored: any[] | undefined, schema: any, side: ColumnSide): Column[] {
  if (Array.isArray(stored) && stored.length) {
    return stored.map((c: any) => ({
      name: c.name || c.id || '',
      type: c.type || 'string',
      label: c.label,
      side,
    }));
  }
  if (schema?.properties) {
    return Object.entries(schema.properties).map(([name, spec]: [string, any]) => ({
      name, type: spec.type || 'string', side,
    }));
  }
  return [];
}

// Approximate condition evaluator for the trace overlay. Mirrors the
// engine's match semantics for the most common operators.
function evalCellMatch(cell: any, value: any): boolean {
  if (cell === undefined || cell === null) return true;
  if (typeof cell === 'string') {
    const v = cell.trim();
    if (!v || v === '_' || v === '*' || v.toLowerCase() === 'any') return true;
    if (v === '_else_' || v === 'ELSE') return true;
    if (v.startsWith('>=')) return Number(value) >= Number(v.slice(2));
    if (v.startsWith('<=')) return Number(value) <= Number(v.slice(2));
    if (v.startsWith('>'))  return Number(value) >  Number(v.slice(1));
    if (v.startsWith('<'))  return Number(value) <  Number(v.slice(1));
    if (v.startsWith('=='))  return String(value) === v.slice(2).trim();
    if (v.startsWith('=')) return String(value) === v.slice(1).trim();
    if (v.startsWith('!=')) return String(value) !== v.slice(2).trim();
    if (v.startsWith('in:')) return v.slice(3).split(',').map(s=>s.trim()).includes(String(value));
    if (v.includes('..')) {
      const [lo, hi] = v.split('..').map(Number);
      const n = Number(value);
      return Number.isFinite(n) && n >= lo && n <= hi;
    }
    return String(value) === v;
  }
  if (typeof cell === 'object') {
    if (cell.op === 'ANY' || cell.op === '*') return true;
    if (cell.op === 'eq' || cell.op === '=') return value === cell.value || String(value) === String(cell.value);
    if (cell.op === '>=' || cell.op === 'gte') return Number(value) >= Number(cell.value);
    if (cell.op === '<=' || cell.op === 'lte') return Number(value) <= Number(cell.value);
    if (cell.op === '>'  || cell.op === 'gt')  return Number(value) >  Number(cell.value);
    if (cell.op === '<'  || cell.op === 'lt')  return Number(value) <  Number(cell.value);
    if (cell.op === 'in' && Array.isArray(cell.value)) return cell.value.includes(value);
    if (cell.op === 'between' && Array.isArray(cell.value)) {
      const [lo, hi] = cell.value;
      return Number(value) >= Number(lo) && Number(value) <= Number(hi);
    }
  }
  return false;
}
