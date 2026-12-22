'use client';
// Things the Test tab keeps while a person looks at a rule or a trace and comes back: typed input, and results that took a
// run to get. They live beside the loaded data, so a reload starts clean.
import { useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { testAddress, testPatch, type TestAddress } from '@/lib/product-address';

const HALF_HOUR = 30 * 60_000;

/** useState that survives leaving the page. The value itself is plain state: the loaded data tells its readers a moment later,
 *  which would lose fast typing and run the value before the last one. */
export function useKeptState<T>(key: unknown[], initial: T): [T, (v: T) => void] {
  const qc = useQueryClient(); const k = ['kept', ...key]; const id = JSON.stringify(k);
  const [own, setOwn] = useState<{ id: string; v: T } | null>(null);
  const v = own && own.id === id ? own.v : qc.getQueryData<T>(k) ?? initial;
  return [v, (x: T) => { setOwn({ id, v: x }); qc.setQueryDefaults(['kept'], { gcTime: HALF_HOUR }); qc.setQueryData(k, x); }];
}

/** A run whose result is kept under what it was run on (`key`): with another version, or after an edit, there is no result yet. */
export function useKeptRun<T = any>(name: string, key: unknown[]) {
  const qc = useQueryClient();
  const { data } = useQuery<T | null>({ queryKey: ['kept-run', name, ...key], queryFn: () => null, enabled: false, gcTime: HALF_HOUR });
  const m = useMutation<T, any, { key: unknown[]; go: () => Promise<T> }>({ mutationKey: ['kept-run', name], meta: { silent: true }, mutationFn: v => v.go(), onSuccess: (r, v) => { qc.setQueryData(['kept-run', name, ...v.key], r); } });
  const running = useIsMutating({ mutationKey: ['kept-run', name] }) > 0;
  // an error belongs to what was asked then, not to what is chosen now
  const error = m.error && JSON.stringify(m.variables?.key) === JSON.stringify(key) ? String((m.error as any)?.message || m.error) : null;
  return { result: data ?? null, running, error, run: (go: () => Promise<T>) => { if (!running) m.mutate({ key, go }); } };
}

/** The part of the address the Test tab owns, and the way to change it. */
export function useTestAddress(): TestAddress & { set: (patch: Record<string, string | null | undefined>) => void } {
  const sp = useSearchParams(); const router = useRouter(); const pathname = usePathname();
  const query = sp?.toString() || '';
  const set = useCallback((patch: Record<string, string | null | undefined>) => { const q = testPatch(query, patch); router.replace(`${pathname}${q ? `?${q}` : ''}`, { scroll: false }); }, [query, router, pathname]);
  return { ...testAddress(sp), set };
}
