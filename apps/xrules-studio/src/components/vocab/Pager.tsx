'use client';
/** Rows per page of a long list. */
export const PAGE = 50;
/** Which rows are shown, and the way to the next ones. Nothing is drawn while everything fits on one page. */
export function Pager({ page, count, size = PAGE, onPage, noun = 'rows' }: { page: number; count: number; size?: number; onPage: (page: number) => void; noun?: string }) {
  if (count <= size) return null;
  const last = Math.ceil(count / size) - 1; const at = Math.min(page, last);
  const b = 'h-10 px-4 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6] disabled:hover:bg-transparent';
  return (
    <div className="flex items-center justify-end gap-2 text-[14px] tabular-nums">
      <span className="text-[#525252] mr-2">{(at * size + 1).toLocaleString()} to {Math.min(count, (at + 1) * size).toLocaleString()} of {count.toLocaleString()} {noun}</span>
      <button type="button" className={b} disabled={at === 0} onClick={() => onPage(at - 1)}>Previous</button>
      <button type="button" className={b} disabled={at >= last} onClick={() => onPage(at + 1)}>Next</button>
    </div>
  );
}
