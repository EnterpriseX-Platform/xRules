'use client';
import { useParams } from 'next/navigation';
import { ProductSettings } from '@/components/topic/ProductSettings';

export default function ProductSettingsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  return <ProductSettings projectId={projectId} />;
}
