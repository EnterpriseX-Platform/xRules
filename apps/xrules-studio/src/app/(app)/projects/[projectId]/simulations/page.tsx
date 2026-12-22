'use client';
// Every large-scale simulation of the project's products; each opens on its product's Simulation page, and a new one
// starts by choosing the product.
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Modal, PageHead } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { RunsTable } from '@/components/simulation/SimRun';
import { useCan } from '@/lib/perms';

export default function SimulationsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter(); const can = useCan({ projectId });
  const { data: runs = [], isFetched } = useQuery({ queryKey: ['sim-runs', projectId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${projectId}`), refetchInterval: 5000 });
  const { data: topics = [], isFetched: known } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const products = topics as any[];
  const [choose, setChoose] = useState(false); const [product, setProduct] = useState('');
  const open = (id: string) => router.push(`/p/${projectId}/topics/${id}/simulation`);
  // one product: there is nothing to choose
  const start = () => { if (products.length === 1) open(products[0].id); else { setProduct(''); setChoose(true); } };
  const none = isFetched && known && !(runs as any[]).length;
  return (
    <div className="page-pad">
      <PageHead title="Simulations" more={(runs as any[]).length > 1 ? [{ label: 'Compare runs', href: `/p/${projectId}/simulations/compare` }] : undefined}
        primary={products.length && !none ? <Btn onClick={start}>New simulation</Btn> : undefined} />
      {none ? (
        <div className="bg-white border border-[#e0e0e0] px-5 py-6 text-[14px] text-[#525252]">{products.length ? 'No simulations yet' : 'No simulations yet, and no product to run one on'}
          <div className="mt-3">{products.length ? <Btn onClick={start}>New simulation</Btn>
            : <Btn onClick={() => router.push(`/p/${projectId}/topics${can('products') ? '?new=1' : ''}`)}>{can('products') ? 'New product' : 'Open products'}</Btn>}</div>
        </div>
      ) : <RunsTable runs={runs} projectId={projectId} showTopic href={r => `/p/${projectId}/simulations/${r.id}`} />}
      {choose && <Modal title="New simulation" onClose={() => setChoose(false)} onSubmit={() => open(product)} submitLabel="Next" submitDisabled={!product}>
        <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div>
          <Dropdown value={product} onChange={setProduct} placeholder="Choose a product" options={products.map(t => ({ value: t.id, label: t.product && t.product !== t.name ? `${t.product} · ${t.name}` : t.name }))} /></div>
      </Modal>}
    </div>
  );
}
