'use client';
// Template gallery: start a new project from a reference template (words, steps topic, reasons, test cases, API).
import Link from 'next/link';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Btn, Notice, Tag } from '@/components/pipeline/ui';
import { api } from '@/lib/api';

type Tpl = { key: string; name: string; goal: string; ready: boolean; steps: string[]; decisions: number; words: number; cases: number; reasons: number };
type Made = { projectId: string; topicId: string; template: string; ms: number; tests: { total: number; pass: number }; api: any };

export default function TemplateGallery() {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['migrate-templates'], queryFn: () => api.get<Tpl[]>('/migrate/templates') });
  const [made, setMade] = useState<Record<string, Made>>({});
  const [err, setErr] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: (key: string) => api.post<Made>(`/migrate/templates/${key}/create`, {}),
    onSuccess: m => { setMade(x => ({ ...x, [m.template]: m })); setErr(null); qc.invalidateQueries({ queryKey: ['projects'] }); },
    onError: (e: any) => setErr(e?.message || 'Could not create the project'),
  });
  return (
    <PageContent>
      <PageHead title="Start from a template" actions={<Link href="/projects/import" className="h-10 px-4 inline-flex items-center text-[14px] text-[#0f62fe] hover:underline">Import from another engine</Link>} />
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0]" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))' }}>
        {list.map(t => {
          const m = made[t.key]; const busy = create.isPending && create.variables === t.key;
          return (
            <section key={t.key} className="bg-white p-5 flex flex-col gap-3 min-h-[240px]" aria-label={t.name}>
              <div className="flex items-baseline justify-between gap-3">
                <h2 className="text-[20px] leading-7 text-[#161616]">{t.name}</h2>
                {!t.ready && <Tag>Coming</Tag>}
              </div>
              <p className="text-[14px] text-[#525252]">{t.goal}</p>
              {t.ready && (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
                  <dt className="text-[#6f6f6f]">Steps</dt><dd className="text-[#161616]">{t.steps.join(' · ')}</dd>
                  <dt className="text-[#6f6f6f]">Contents</dt><dd className="text-[#161616]">{t.decisions} rules · {t.words} data fields · {t.reasons} reasons · {t.cases} test cases · decision API</dd>
                </dl>
              )}
              <div className="mt-auto flex items-center gap-4 flex-wrap">
                {t.ready && <Btn kind="tertiary" onClick={() => create.mutate(t.key)} disabled={create.isPending}>{busy ? 'Creating project…' : 'Create from template'}</Btn>}
                {m && (
                  <span className="text-[14px]">
                    <Tag tone={m.tests.pass === m.tests.total ? 'green' : 'red'}>{m.tests.pass} of {m.tests.total} tests pass</Tag>
                    <span className="text-[#6f6f6f]"> · {(m.ms / 1000).toFixed(1)} s · </span>
                    <Link href={`/p/${m.projectId}/topics/${m.topicId}`} className="text-[#0f62fe] hover:underline">Open project</Link>
                  </span>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </PageContent>
  );
}
