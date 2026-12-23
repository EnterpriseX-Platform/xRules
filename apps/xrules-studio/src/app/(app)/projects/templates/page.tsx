'use client';
// Template gallery: start a new project from a reference template (words, steps topic, reasons, test cases, API).
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Btn, Notice, Table, Td } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { api } from '@/lib/api';

type Tpl = { key: string; name: string; goal: string; ready: boolean; steps: string[]; decisions: number; words: number; cases: number; reasons: number };
type Made = { projectId: string; topicId: string; template: string; ms: number; tests: { total: number; pass: number }; api: any };

export default function TemplateGallery() {
  const qc = useQueryClient();
  const { data: list = [], isFetched, error } = useQuery({ queryKey: ['migrate-templates'], queryFn: () => api.get<Tpl[]>('/migrate/templates') });
  const [made, setMade] = useState<Record<string, Made>>({});
  const [err, setErr] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (key: string) => api.post<Made>(`/migrate/templates/${key}/create`, {}),
    onSuccess: m => { setMade(x => ({ ...x, [m.template]: m })); setErr(null); qc.invalidateQueries({ queryKey: ['projects'] }); },
    onError: (e: any) => setErr(e?.message || 'Could not create the project'),
  });
  return (
    <PageContent>
      <PageHead title="Start from a template" actions={<Link href="/projects/import" className="h-9 px-3.5 rounded inline-flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Import rules</Link>} />
      {(err || error) && <div className="mb-4"><Notice kind="error">{err || (error as any).message}</Notice></div>}
      <Table head={['Template', 'What it holds', { label: '', width: '240px' }]} empty={isFetched && !error && !list.length ? <Empty>No templates</Empty> : null}>
        {list.map(t => {
          const m = made[t.key]; const busy = create.isPending && create.variables === t.key; const steps = t.steps.join(', then ');
          return (
            <tr key={t.key}>
              <Td className="!whitespace-normal min-w-[240px] py-2">{t.name}<div className="text-[13px] leading-5 text-[#525252]">{t.goal}</div></Td>
              <Td className="!whitespace-normal min-w-[240px] py-2">{t.ready ? <>{t.decisions} rules, {t.words} data fields, {t.reasons} reasons, {t.cases} test cases<div className="text-[12px] leading-4 text-[#6f6f6f]">{steps}</div></> : '—'}</Td>
              <Td className="!whitespace-normal py-2">{!t.ready ? 'Not ready yet' : m ? (
                <><Link href={`/p/${m.projectId}/topics/${m.topicId}`} className="text-[#0f62fe] hover:underline">Open project</Link>
                  <div className={`text-[12px] leading-4 ${m.tests.pass === m.tests.total ? 'text-[#525252]' : 'text-[#da1e28]'}`}>{m.tests.pass} of {m.tests.total} tests pass</div>
                  <button type="button" className="text-[13px] text-[#0f62fe] hover:underline disabled:opacity-40" disabled={create.isPending} onClick={() => create.mutate(t.key)}>{busy ? 'Creating project' : 'Create another'}</button></>
              ) : <Btn kind="tertiary" aria-label={`Create project from ${t.name}`} onClick={() => create.mutate(t.key)} disabled={create.isPending}>{busy ? 'Creating project' : 'Create project'}</Btn>}</Td>
            </tr>
          );
        })}
      </Table>
    </PageContent>
  );
}
