'use client';
// The project menu in the top bar: the same page for another project, or for all of them (lib/project-switch.ts).
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Check, ChevronDown, FolderKanban } from 'lucide-react';
import { isAllProjects, pathForProject } from '@/lib/project-switch';
import { menuStep } from '@/lib/frame-size';
import { leave } from '@/lib/leave';
import { useOneOpen } from '@/lib/one-open';

export function ProjectPicker({ projects, current, onPick }: { projects: { id: string; name: string }[]; current?: { id: string; name: string }; onPick: (p: any) => void }) {
  const router = useRouter(); const pathname = usePathname() || '/';
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null); const btn = useRef<HTMLButtonElement>(null); const menu = useRef<HTMLDivElement>(null);
  const entries = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') || []);
  const all = isAllProjects(pathname);
  useOneOpen('project', open, () => setOpen(false));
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
    <div className="relative max-w-[320px] min-w-0" ref={ref}>
      <button ref={btn} type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`Project: ${name}`} onClick={() => setOpen(o => !o)}
        className={`max-w-full h-10 px-3 flex items-center gap-2.5 rounded-lg text-left text-white hover:bg-[#333333] ${open ? 'bg-[#333333]' : ''}`}>
        <FolderKanban aria-hidden strokeWidth={1.6} className="hidden sm:block h-[18px] w-[18px] shrink-0 text-[#c6c6c6]" /><span className="min-w-0 flex-1"><span className="block text-[11px] leading-[14px] text-[#c6c6c6]">Project</span><span className="block truncate text-[13px] leading-[18px] font-semibold">{name}</span></span><ChevronDown aria-hidden className={`h-4 w-4 shrink-0 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label="Project" onKeyDown={onKey} className="pop absolute left-0 top-11 z-50 w-[280px] max-w-[calc(100vw-24px)] max-h-[60vh] overflow-y-auto bg-white text-[#161616]">
          {row('_all', 'All projects', all, () => go(null), 'border-b border-[#e0e0e0]')}
          {projects.map(p => row(p.id, p.name, !all && p.id === current?.id, () => go(p)))}
          <button type="button" role="menuitem" onClick={() => { setOpen(false); leave(() => router.push('/projects')); }} className="w-full h-10 px-4 text-left text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] border-t border-[#e0e0e0]">Manage projects</button>
        </div>
      )}
    </div>
  );
}
