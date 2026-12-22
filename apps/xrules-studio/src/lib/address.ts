// The open item, tab and filter of a page live in its address, so Back, reload and a shared link return to the same place.
import { useRouter, useSearchParams } from 'next/navigation';

export type AddressPatch = Record<string, string | null | undefined>;
/** The query with some keys changed; an empty value takes the key out. Every other key (a list's own sort and filters) stays. */
export function patchQuery(query: string, patch: AddressPatch): string {
  const q = new URLSearchParams(query);
  for (const [k, v] of Object.entries(patch)) { if (v) q.set(k, v); else q.delete(k); }
  return q.toString();
}
/** Change all keys of one press in one call of `set`: two calls in a row would both start from the old address. */
export function useAddress() {
  const sp = useSearchParams(); const router = useRouter();
  return { get: (k: string): string => sp?.get(k) || '', set: (patch: AddressPatch) => router.replace(`?${patchQuery(sp?.toString() || '', patch)}`, { scroll: false }) };
}
