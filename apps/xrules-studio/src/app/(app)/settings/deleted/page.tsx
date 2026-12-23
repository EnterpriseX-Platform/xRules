'use client';
// Organization settings › Deleted items: every deleted project, product, rule, flow and API, with who and when; Restore brings it back.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Table, Td, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { toastChanged } from '@/lib/listRemove';

const KIND: Record<string, string> = { project: 'Project', product: 'Product', topic: 'Product', rule: 'Rule', flow: 'Flow', api_spec: 'API' };

export default function DeletedItems() {
  const qc = useQueryClient();
  const { data: rows = [], isFetched, error } = useQuery({ queryKey: ['deleted-items'], queryFn: () => api.get<any[]>('/tenant/deleted'), retry: false });
  const restore = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post('/tenant/deleted/restore', { ref: r.ref }),
    onSuccess: (_d, r: any) => { qc.invalidateQueries(); toastChanged(`Restored ${KIND[r.kind] || r.kind} ${r.name}`); } });
  return (
    <PageContent>
      <PageHead title="Deleted items" sub={isFetched ? `${(rows as any[]).length} item${(rows as any[]).length === 1 ? '' : 's'}` : undefined} />
      {(error || restore.error) && <div className="mb-4"><Notice kind="error">{String(((error || restore.error) as any).message)}</Notice></div>}
      <Table head={['Item', 'Type', 'Project', 'Deleted', 'Kept until', '']} empty={isFetched && !(rows as any[]).length ? <Empty>Nothing deleted</Empty> : null}>
        {(rows as any[]).map(r => (
          <tr key={r.ref}>
            <Td className="max-w-[280px]"><div className="truncate" title={r.name}>{r.name}</div></Td><Td>{KIND[r.kind] || r.kind}</Td><Td className="max-w-[200px]"><div className="truncate" title={r.project || undefined}>{r.project || '—'}</div></Td>
            <Td className="max-w-[240px]">{fmtTime(r.deletedAt)}{r.deletedBy && <div className="text-[12px] text-[#525252] truncate" title={r.deletedBy}>by {r.deletedBy}</div>}</Td><Td>{fmtTime(new Date(+new Date(r.deletedAt) + 90 * 864e5).toISOString())}</Td>
            <Td className="text-right"><button type="button" aria-label={`Restore ${r.name}`} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={restore.isPending} onClick={() => restore.mutate(r)}>Restore</button></Td>
          </tr>
        ))}
      </Table>
    </PageContent>
  );
}
