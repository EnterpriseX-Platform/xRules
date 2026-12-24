'use client';
// A new API key in the place of another: the same limits, and for some days both work.
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { apiKeysApi } from '@/lib/api';
import { typedNumber } from '@/lib/typed-number';
import { Input, Modal } from '@/components/pipeline/ui';

export function ReplaceKey({ of, days, onClose, onDone }: { of: { id: string; name: string }; /** for how long a new key lasts, as filled in at first */ days: string; onClose: () => void; onDone: (made: any) => void }) {
  const [overlap, setOverlap] = useState('7'); const [ends, setEnds] = useState(days);
  const go = useMutation({ meta: { silent: true }, onSuccess: onDone, mutationFn: () => apiKeysApi.rotate(of.id, { overlapDays: overlap.trim() === '' ? undefined : typedNumber(overlap), expiresInDays: ends.trim() === '' ? null : typedNumber(ends) }) });
  return (
    <Modal title={`Replace ${of.name}`} onClose={onClose} onSubmit={() => go.mutate()} submitLabel={go.isPending ? 'Creating…' : 'Create key'} submitDisabled={go.isPending} error={go.error ? String((go.error as any).message) : null}>
      <Input id="rk-overlap" label="Days the old key still works" mono value={overlap} onChange={setOverlap} />
      <Input id="rk-days" label="New key ends after (days)" mono value={ends} onChange={setEnds} placeholder="Never" />
    </Modal>
  );
}
