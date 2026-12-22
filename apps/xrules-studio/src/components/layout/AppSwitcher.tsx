'use client';
// Carbon UI Shell switcher, top-left: My work, the current app, the others the person may open, and All apps (the launcher).
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useApps, appForPath, rememberApp, appHref } from '@/lib/apps';
import { usePerms } from '@/lib/perms';
import { AppIcon } from './AppIcon';

export function AppSwitcher() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname() || '/';
  const { apps } = useApps(); const perms = usePerms();
  const ref = useRef<HTMLDivElement>(null);
  const cur = appForPath(pathname, apps, perms);
  useEffect(() => { if (cur) rememberApp(cur.id); }, [cur?.id]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);
  if (!apps.length) return null;
  const row = (a: typeof apps[number], current = false) => (
    <Link key={a.id} href={appHref(a.id)} prefetch={false} onClick={() => { rememberApp(a.id); setOpen(false); }}
      className={`flex items-center gap-3 h-10 px-4 text-[14px] hover:bg-[#353535] hover:no-underline ${current ? 'text-white border-l-[3px] border-[#0f62fe] pl-[13px] bg-[#262626]' : 'text-[#c6c6c6]'}`}>
      <AppIcon name={a.id} size={20} /><span className="flex-1">{a.name}</span>
    </Link>
  );
  return (
    <div ref={ref} className="relative h-full">
      <button type="button" aria-label="Switch app" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className={`h-12 w-12 flex items-center justify-center text-white hover:bg-[#262626] ${open ? 'bg-[#262626]' : ''}`}>
        <AppIcon name="switcher" size={20} />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-12 z-50 w-[280px] bg-[#161616] border border-[#393939] shadow-[0_2px_6px_rgba(0,0,0,0.3)] py-2">
          <Link href="/my-work" prefetch={false} onClick={() => setOpen(false)} aria-current={pathname === '/my-work' ? 'page' : undefined} className="block h-10 leading-10 px-4 text-[14px] text-white hover:bg-[#353535] hover:no-underline border-b border-[#393939] mb-1">My work</Link>
          {cur && <><div className="px-4 pt-1 pb-1 text-[12px] text-[#8d8d8d]">Current</div>{row(cur, true)}</>}
          {apps.some(a => a.id !== cur?.id) && <div className="px-4 pt-3 pb-1 text-[12px] text-[#8d8d8d]">Switch to</div>}
          {apps.filter(a => a.id !== cur?.id).map(a => row(a))}
          <div className="mt-2 border-t border-[#393939]"><Link href="/" prefetch={false} className="block h-10 leading-10 px-4 text-[14px] text-[#78a9ff] hover:bg-[#353535]">All apps</Link></div>
        </div>
      )}
    </div>
  );
}
