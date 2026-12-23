import { Table, Td } from './ui';

// Going back to an older release does not take live settings back: the values that stay as they are now.
export interface Kept { name: string; product?: string | null; value: any; inRelease?: any }
const show = (v: any) => (v === undefined || v === null || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));

export function KeptLive({ items }: { items?: Kept[] | null }) {
  if (!Array.isArray(items) || !items.length) return null;
  return (
    <div>
      <div className="text-[14px] font-semibold text-[#161616] mb-2">Live settings that stay as they are · {items.length}</div>
      <Table search={false} head={['Setting', 'Product', 'Stays', 'In that release']}>
        {items.map((k, i) => <tr key={i}><Td className="!whitespace-normal break-words">{k.name}</Td><Td>{k.product || 'All products'}</Td><Td className="!whitespace-normal break-words">{show(k.value)}</Td><Td className="!whitespace-normal break-words">{show(k.inRelease)}</Td></tr>)}
      </Table>
    </div>
  );
}
