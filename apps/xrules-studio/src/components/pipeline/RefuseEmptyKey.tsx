'use client';
/** Write to database: a row whose key is empty is not written, and the call is refused. */
export function RefuseEmptyKey({ data, set }: { data: any; set: (o: any) => void }) {
  if (!data.key?.length) return null;
  return <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!data.refuseEmptyKey} onChange={e => set({ refuseEmptyKey: e.target.checked || undefined })} /> Refuse an empty key</label>;
}
