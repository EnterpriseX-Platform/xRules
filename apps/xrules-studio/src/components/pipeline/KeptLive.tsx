// Going back to an older release does not take live settings back: the values that stay as they are now.
export interface Kept { name: string; product?: string | null; value: any; inRelease?: any }
const show = (v: any) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function KeptLive({ items }: { items?: Kept[] | null }) {
  if (!Array.isArray(items) || !items.length) return null;
  return (
    <div>
      <div className="text-[14px] font-semibold text-[#161616] mb-2">Live settings that stay as they are · {items.length}</div>
      <div className="bg-white border border-[#e0e0e0] overflow-x-auto">
        <table className="w-full text-[14px] tabular-nums">
          <thead><tr className="bg-[#e0e0e0]">{['Setting', 'Product', 'Stays', 'In that release'].map(h => <th key={h} className="text-left font-semibold px-4 h-10 whitespace-nowrap">{h}</th>)}</tr></thead>
          <tbody>{items.map((k, i) => <tr key={i}>{[k.name, k.product || 'All products', show(k.value), show(k.inRelease)].map((c, j) => <td key={j} className="px-4 h-10 border-t border-[#e0e0e0]">{c}</td>)}</tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
