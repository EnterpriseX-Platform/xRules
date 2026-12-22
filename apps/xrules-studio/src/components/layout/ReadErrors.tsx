'use client';
// Data a page could not read: the sentence of the server and "Try again", above the page. One place for every page, so none
// is left empty without a reason. A page still empty after two seconds says that it is loading. A read a page can do without says so with retry: false or meta.silent.
import { useEffect, useRef, useState } from 'react';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { toSay } from '@/lib/read-errors';

const failed = (q: Query<any, any, any, any>) => q.state.status === 'error' && q.state.data === undefined && q.getObserversCount() > 0 && !(q.meta as any)?.silent
  && !q.observers.every(o => (o.options as any).retry === false && !(q.meta as any)?.page);

export function ReadErrors({ page }: { /** the box the page is drawn in */ page: React.RefObject<HTMLElement> }) {
  const cache = useQueryClient().getQueryCache(); const [says, setSays] = useState<string[]>([]); const [busy, setBusy] = useState(false); const [slow, setSlow] = useState(false); const own = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // read a moment later: the page has then drawn what it says itself
    const look = () => { clearTimeout(timer); timer = setTimeout(() => {
      const bad = cache.getAll().filter(failed); const mine = own.current?.textContent || ''; const text = bad.length ? (page.current?.textContent || '').replace(mine, '') : '';
      const next = toSay(bad.map(q => ({ message: String(q.state.error?.message || ''), status: (q.state.error as any)?.status, code: (q.state.error as any)?.code, page: !!(q.meta as any)?.page })), text);
      setSays(p => (p.join('\n') === next.join('\n') ? p : next));
    }, 50); };
    look(); const off = cache.subscribe(look); return () => { clearTimeout(timer); off(); };
  }, [cache, page]);
  // looked at each half second: an empty page box with a read under way for two seconds or more
  useEffect(() => {
    let since = 0;
    const t = setInterval(() => {
      const mine = own.current?.textContent || ''; const empty = !(page.current?.textContent || '').replace(mine, '').trim();
      since = empty && cache.getAll().some(q => q.state.data === undefined && q.state.fetchStatus === 'fetching' && q.getObserversCount() > 0) ? since || Date.now() : 0;
      setSlow(!!since && Date.now() - since >= 2000);
    }, 500);
    return () => clearInterval(t);
  }, [cache, page]);
  const again = () => { setBusy(true); Promise.all(cache.getAll().filter(failed).map(q => q.fetch().catch(() => null))).finally(() => setBusy(false)); };
  if (!says.length) return slow ? <div ref={own} role="status" className="mx-4 sm:mx-8 mt-6 text-[14px] text-[#525252]">Still loading</div> : null;
  return (
    <div ref={own} role="alert" className="mx-4 sm:mx-8 mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 bg-[#fff1f1] border-l-[3px] border-[#da1e28] px-4 py-1 text-[14px] text-[#161616]">
      <span className="flex-1 min-w-[200px]">{says.map(m => <span key={m} className="block">{m}</span>)}</span>
      <button type="button" disabled={busy} onClick={again} className="h-10 px-4 text-[#0f62fe] hover:bg-[#ffd7d9] disabled:opacity-40">Try again</button>
    </div>
  );
}
