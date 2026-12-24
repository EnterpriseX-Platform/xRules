'use client';
// What was sent to one webhook, newest first: whether it arrived, a test, and sending one again.
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { webhookDeliveriesApi, type WebhookDelivery } from '@/lib/api';
import { deliveryWord } from '@/lib/webhook-rules';
import { Btn, Modal, Notice, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';

export function WebhookDeliveries({ hook, eventLabel, onClose }: { hook: { id: string; name: string; active?: boolean }; eventLabel: (id: string) => string; onClose: () => void }) {
  const qc = useQueryClient(); const key = ['webhook-deliveries', hook.id];
  const { data, error, isSuccess, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({ queryKey: key, initialPageParam: '', queryFn: ({ pageParam }) => webhookDeliveriesApi.list(hook.id, pageParam), getNextPageParam: (last: WebhookDelivery[]) => (last.length === 50 ? last[49].createdAt : undefined) });
  const rows = (data?.pages || []).flat();
  const inv = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['webhooks'] }); };
  const test = useMutation({ meta: { silent: true }, mutationFn: () => webhookDeliveriesApi.test(hook.id), onSettled: inv });
  const again = useMutation({ meta: { silent: true }, mutationFn: (id: string) => webhookDeliveriesApi.retry(hook.id, id), onSettled: inv });
  const failed = error || test.error || again.error; const busy = test.isPending || again.isPending;
  return (
    <Modal title={`Deliveries of ${hook.name}`} wide onClose={onClose} error={failed ? String((failed as any).message) : null}>
      <div className="flex justify-end"><Btn kind="secondary" type="button" disabled={busy} onClick={() => { again.reset(); test.mutate(); }}>{test.isPending ? 'Sending…' : 'Send a test'}</Btn></div>
      {test.data && <Notice kind={test.data.status === 'SENT' ? 'success' : 'error'}>{test.data.status === 'SENT' ? 'The test was received' : `The test was not received: ${test.data.error}`}</Notice>}
      <Table head={['Event', 'Result', 'Sent', 'Tries', '']} search={false} empty={rows.length || !isSuccess ? null : <Empty>Nothing sent yet</Empty>}>
        {rows.map(d => { const w = deliveryWord(d); return (
          <tr key={d.id}>
            <Td>{d.test ? 'Test' : eventLabel(d.event)}</Td>
            <Td><Status tone={w.tone}>{w.word}</Status>{d.error && <div className="text-[12px] text-[#525252]">{d.error}</div>}</Td>
            <Td><span title={d.nextAt ? `Next try ${fmtTime(d.nextAt)}` : undefined}>{fmtTime(d.lastAt || d.createdAt)}</span></Td>
            <Td>{d.attempts}</Td>
            <Td className="!px-2">{!d.test && d.status !== 'SENT' && hook.active && <Btn kind="ghost" type="button" disabled={busy} onClick={() => { test.reset(); again.mutate(d.id); }}>Send again</Btn>}</Td>
          </tr>); })}
      </Table>
      {hasNextPage && <Btn kind="ghost" type="button" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>Show older</Btn>}
    </Modal>
  );
}
