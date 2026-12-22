'use client';
// The project menu in the top bar: the same page for another project, or for all of them (lib/project-switch.ts).
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Check, ChevronDown } from 'lucide-react';
import { isAllProjects, pathForProject } from '@/lib/project-switch';
import { menuStep } from '@/lib/frame-size';
import { leave } from '@/lib/leave';

export function ProjectPicker({ projects, current, onPick }: { projects: { id: string; name: string }[]; current?: { id: string; name: string }; onPick: (p: any) => void }) {
  const router = useRouter(); const pathname = usePathname() || '/';
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const menu = useRef<HTMLDivElement>(null);
  const entries = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') || []);
  const all = isAllProjects(pathname);
  useEffect(() => {
    if (!open) return;
    (entries().find(e => e.getAttribute('aria-checked') === 'true') || entries()[0])?.focus();
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Tab') { setOpen(false); return; }
    const xs = entries(); const to = menuStep(e.key, xs.indexOf(document.activeElement as HTMLElement), xs.length);
    if (to >= 0) { e.preventDefault(); xs[to].focus(); }
  };
  const go = (p: { id: string; name: string } | null) => { setOpen(false); btn.current?.focus(); leave(() => { if (p) onPick(p); router.push(pathForProject(pathname, p?.id ?? null)); }); };
  const row = (key: string, label: string, on: boolean, pick: () => void, line = '') => (
    <button key={key} type="button" role="menuitemradio" aria-checked={on} onClick={pick} title={label}
      className={`w-full h-10 px-4 flex items-center justify-between gap-3 text-left text-[14px] hover:bg-[#e8e8e8] ${on ? 'font-semibold' : ''} ${line}`}>
      <span className="truncate">{label}</span>{on && <Check aria-hidden className="h-4 w-4 shrink-0 text-[#0f62fe]" />}
    </button>);
  const name = all ? 'All projects' : current?.name || 'No project';
  return (
    <div className="relative w-52 min-w-0" ref={ref}>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Project: ${name}`} onClick={() => setOpen(o => !o)}
        className="w-full h-8 px-2 flex items-center justify-between gap-2 border border-[#525252] bg-[#262626] text-left text-[14px] text-white hover:bg-[#393939]">
        <span className="truncate">{name}</span><ChevronDown aria-hidden className={`h-3.5 w-3.5 shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label="Project" onKeyDown={onKey} className="absolute left-0 top-9 z-50 w-[280px] max-h-[60vh] overflow-y-auto bg-white text-[#161616] shadow-[0_2px_6px_rgba(0,0,0,0.3)]">
          {row('_all', 'All projects', all, () => go(null), 'border-b border-[#e0e0e0]')}
          {projects.map(p => row(p.id, p.name, !all && p.id === current?.id, () => go(p)))}
          <button type="button" role="menuitem" onClick={() => { setOpen(false); leave(() => router.push('/projects')); }} className="w-full h-10 px-4 text-left text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] border-t border-[#e0e0e0]">Manage projects</button>
        </div>
      )}
    </div>
  );
}
