'use client';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { pageNumbers } from '@/lib/page-numbers';

export const PAGE_SIZES = [50, 100, 200];
/** The line under a list of more than 50 rows: what is shown, how many per page, numbered pages. The same under every table. */
export function Pager({ total, page, size, onPage, onSize }: { total: number; page: number; size: number; onPage: (n: number) => void; onSize: (n: number) => void }) {
  if (total <= PAGE_SIZES[0]) return null;
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-4 text-[13px] text-[#6f6f6f]">
      <div className="flex flex-wrap items-center gap-2">
        <span className="tabular-nums">Showing {((page - 1) * size + 1).toLocaleString()}–{Math.min(page * size, total).toLocaleString()} of {total.toLocaleString()}</span>
        <div className="w-[76px] ml-2"><Dropdown label="Items per page" value={String(size)} onChange={v => onSize(Number(v))} options={PAGE_SIZES.map(n => ({ value: String(n), label: String(n) }))} /></div><span>per page</span>
      </div>
      <nav aria-label="Pages" className="flex flex-wrap items-center gap-1.5">
        <button type="button" aria-label="Previous page" disabled={page <= 1} className="pg-btn" onClick={() => onPage(page - 1)}>‹ Previous</button>
        {pageNumbers(page, pages).map((n, i) => n === null ? <span key={`gap${i}`} className="px-0.5">…</span>
          : <button key={n} type="button" aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} className="pg-btn tabular-nums" onClick={() => onPage(n)}>{n}</button>)}
        <button type="button" aria-label="Next page" disabled={page >= pages} className="pg-btn" onClick={() => onPage(page + 1)}>Next ›</button>
      </nav>
    </div>
  );
}
