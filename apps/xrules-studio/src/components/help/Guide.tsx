'use client';
// The user guide: its sections on the left, with a search that keeps the sections holding what is typed, and the text beside it.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { PageHead, SearchBox } from '@/components/pipeline/ui';
import { findSections, marked, readGuide, type Bit, type Block } from '@/lib/guide';

const link = 'text-[#0f62fe] hover:underline';

export function Guide({ text }: { text: string }) {
  const guide = useMemo(() => readGuide(text), [text]);
  const [q, setQ] = useState(''); const found = findSections(guide.sections, q);
  const [to, setTo] = useState<{ id: string } | null>(null);
  // a link to a section works from outside too; the shell draws the page after the browser looked for the address
  useEffect(() => { let id = window.location.hash.slice(1); try { id = decodeURIComponent(id); } catch { /* as written */ } if (id) setTo({ id }); }, []);
  // after the drawing, because the search may have hidden the section until now
  useEffect(() => { if (to) document.getElementById(to.id)?.scrollIntoView?.(); }, [to]);
  const go = (id: string, clear: boolean) => (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); window.history.replaceState(window.history.state, '', `#${id}`); if (clear) setQ(''); setTo({ id });
  };
  const bits = (xs: Bit[]) => xs.map((b, i) => {
    const t = marked(b.text, q).map((m, k) => (m.hit ? <mark key={k} className="bg-[#fddc69] text-inherit">{m.text}</mark> : <Fragment key={k}>{m.text}</Fragment>));
    return b.href ? <a key={i} href={b.href} className={link} onClick={b.href.startsWith('#') ? go(b.href.slice(1), true) : undefined}>{t}</a> : b.bold ? <strong key={i} className="font-semibold">{t}</strong> : <Fragment key={i}>{t}</Fragment>;
  });
  const blocks = (xs: Block[]): React.ReactNode => xs.map((b, i) => {
    if (b.kind === 'p') return <p key={i} className="m-0 mt-3">{bits(b.bits)}</p>;
    const List = b.ordered ? 'ol' : 'ul';
    return <List key={i} className={`m-0 mt-3 pl-6 space-y-2 ${b.ordered ? 'list-decimal' : 'list-disc'}`}>{b.items.map((x, k) => <li key={k}>{bits(x.bits)}{blocks(x.under)}</li>)}</List>;
  });
  return (
    <div className="page-pad">
      <PageHead title="Help" />
      <div className="grid items-start gap-8 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="lg:sticky lg:top-[calc(var(--head-h,0px)+16px)]">
          <SearchBox value={q} onChange={setQ} label="Search the guide" />
          <nav aria-label="Contents" className="list-box mt-4 text-[14px]">
            {found.map(s => <a key={s.id} href={`#${s.id}`} aria-current={to?.id === s.id ? 'true' : undefined} onClick={go(s.id, false)} className={`block px-4 py-2.5 leading-5 border-b border-[#e0e0e0] last:border-b-0 hover:bg-[#e8e8e8] hover:no-underline ${to?.id === s.id ? 'text-[#161616] font-semibold shadow-[inset_3px_0_0_#0f62fe]' : 'text-[#525252]'}`}>{s.title}</a>)}
            <div role="status">{!found.length && <p className="m-0 px-4 py-3 text-[#525252]">Nothing in the guide about &quot;{q.trim()}&quot;</p>}</div>
          </nav>
        </div>
        <div className="min-w-0 text-[14px] leading-6 text-[#161616]">
          {!q.trim() && <div className="mb-6 -mt-3 max-w-[760px]">{blocks(guide.intro)}</div>}
          {found.map(s => <section key={s.id} aria-labelledby={s.id} className="panel-box mb-4 px-6 py-5"><div className="max-w-[760px]">
            <h2 id={s.id} className="m-0 text-[20px] leading-7 font-normal">{bits([{ text: s.title }])}</h2>{blocks(s.blocks)}</div></section>)}
        </div>
      </div>
    </div>
  );
}
