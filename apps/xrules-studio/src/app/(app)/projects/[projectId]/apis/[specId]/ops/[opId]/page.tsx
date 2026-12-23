'use client';
// The steps of one API operation: /apis/{api}/ops/{operation}
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Empty } from '@/components/ui/frame';
import { Notice } from '@/components/pipeline/ui';
import { NoView, notYours } from '@/components/layout/NoView';
import { PipelineEditor } from '@/components/pipeline/PipelineEditor';

export default function OperationFlowPage() {
  const { projectId, specId, opId } = useParams<{ projectId: string; specId: string; opId: string }>();
  const { data: spec, error } = useQuery({ queryKey: ['spec', specId], queryFn: () => api.get<any>(`/platform/specs/${specId}`) });
  const op = (spec?.operations || []).find((o: any) => o.id === opId);
  const closed = notYours(error); if (closed) return <NoView says={closed} />;
  if (error) return <div className="page-pad"><Notice kind="error">Couldn't load the API: {(error as Error).message}</Notice></div>;
  if (spec && !op?.flowId) return <div className="page-pad"><Empty boxed action={<Link className="text-[14px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/apis/${specId}`}>Open {spec.name}</Link>}>{op ? 'This operation has no steps of its own' : 'This operation is no longer in the API'}</Empty></div>;
  if (!op?.flowId) return null;
  return <PipelineEditor projectId={projectId} flowId={op.flowId} backHref={`/apis/${specId}`} backLabel={spec?.name || 'API'} />;
}
