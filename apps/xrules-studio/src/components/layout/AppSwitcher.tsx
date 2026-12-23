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
      className={`flex items-center gap-3 h-10 px-4 text-[14px] hover:bg-[#f4f4f4] hover:no-underline ${current ? 'font-semibold text-[#0f62fe] bg-[#edf5ff]' : 'text-[#161616]'}`}>
      <AppIcon name={a.id} size={20} /><span className="flex-1">{a.name}</span>
    </Link>
  );
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" aria-label="Switch app" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className={`h-9 w-9 flex items-center justify-center rounded text-[#161616] hover:bg-[#f4f4f4] ${open ? 'bg-[#e8e8e8]' : ''}`}>
        <AppIcon name="switcher" size={20} />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-11 z-50 w-[280px] bg-white py-2">
          <Link href="/my-work" prefetch={false} onClick={() => setOpen(false)} aria-current={pathname === '/my-work' ? 'page' : undefined} className="block h-10 leading-10 px-4 text-[14px] text-[#161616] hover:bg-[#f4f4f4] hover:no-underline border-b border-[#e0e0e0] mb-1">My work</Link>
          {cur && <><div className="px-4 pt-1 pb-1 text-[12px] font-semibold text-[#6f6f6f]">Current</div>{row(cur, true)}</>}
          {apps.some(a => a.id !== cur?.id) && <div className="px-4 pt-3 pb-1 text-[12px] font-semibold text-[#6f6f6f]">Switch to</div>}
          {apps.filter(a => a.id !== cur?.id).map(a => row(a))}
          <div className="mt-2 border-t border-[#e0e0e0]"><Link href="/" prefetch={false} className="block h-10 leading-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#f4f4f4]">All apps</Link></div>
        </div>
      )}
    </div>
  );
}
