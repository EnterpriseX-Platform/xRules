'use client';
// Which line wins, and what the table leaves open: one line above the lines. Gaps come first; each finding goes to its line.
import { useState } from 'react';
import { Status } from '@/components/ui/frame';
import type { Finding } from './tableChecks';
import { findingsText } from './tableDef';

export function FindingsLine({ about, onAbout, used, removed = 0, findings, onLine }: {
  /** lines of the live version that are gone from this one */ removed?: number; about: string; /** opens where it is set; none = it can't be changed */ onAbout?: () => void; /** the lines the open case used */ used?: { name: string; lines: number[] } | null; findings: Finding[]; onLine: (ri: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const links = (f: Finding) => f.rows.map(n => <button key={n} type="button" className="h-8 px-1 shrink-0 text-[#0f62fe] hover:underline" onClick={() => onLine(n - 1)}>Line {n}</button>);
  const one = findings.length === 1 ? findings[0] : null;
  return (
    <div className="joined border-x border-t border-[#e0e0e0] bg-white text-[13px]">
      <div className="flex flex-wrap items-center gap-x-6 px-4 min-h-8 min-w-0">
        {onAbout ? <button type="button" title="Change" className="min-h-8 text-left text-[#0f62fe] hover:underline" onClick={onAbout}>{about}</button> : <span className="text-[#525252]">{about}</span>}
        {removed > 0 && <span className="text-[#525252]">{removed.toLocaleString()} line{removed === 1 ? '' : 's'} removed since live</span>}
        {used && used.lines.length > 0 && <span className="flex items-center gap-x-1 min-w-0"><span className="truncate max-w-[220px] text-[#525252]" title={used.name}>{used.name}</span><span className="text-[#525252]">used</span>
          {used.lines.slice(0, 5).map(n => <button key={n} type="button" className="h-8 px-1 shrink-0 text-[#0f62fe] hover:underline" onClick={() => onLine(n - 1)}>line {n}</button>)}{used.lines.length > 5 && <span className="text-[#525252]">and {used.lines.length - 5} more</span>}</span>}
        {findings.length > 0 && <span className="ml-auto flex items-center gap-x-1 min-w-0">
          <span className="truncate" title={one?.text}><Status tone="attn">{one ? one.text : findingsText(findings)}</Status></span>
          {one ? links(one) : <button type="button" aria-expanded={open} className="h-8 px-1 shrink-0 text-[#0f62fe] hover:underline" onClick={() => setOpen(o => !o)}>{open ? 'Hide' : 'Show'}</button>}</span>}
      </div>
      {open && !one && <ul className="m-0 p-0 list-none max-h-[224px] overflow-y-auto border-t border-[#e0e0e0]" tabIndex={0} aria-label="Gaps and overlaps">
        {findings.map((f, i) => <li key={i} className="flex items-center gap-x-2 px-4 min-h-8"><span className="flex-1 min-w-0 py-1">{f.text}</span>{links(f)}</li>)}</ul>}
    </div>
  );
}
