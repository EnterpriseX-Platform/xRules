'use client';
// The case whose values the editors show beside each line. ?case= in the address says which one, so the editor and the
// case panel beside it always speak of the same case.
import { useMemo } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, rulesApi } from '@/lib/api';
import { caseLines, caseValues, pickCase, type TestCase } from './caseValues';

/** The rule and project of the open page, for editors that are only handed a definition (both already loaded by the page). */
export function useOpenRule() {
  const p = useParams<{ projectId?: string; ruleId?: string }>(); const ruleId = p?.ruleId || '';
  const { data: rule } = useQuery<any>({ queryKey: ['rule', ruleId], queryFn: () => rulesApi.get(ruleId), enabled: !!ruleId, retry: false });
  return { projectId: p?.projectId || rule?.projectId || '', ruleId, topicId: rule?.topicId as string | undefined, inputSchema: rule?.inputSchema };
}

export function useOpenCase(topicId: string | null | undefined, ruleId: string) {
  const sp = useSearchParams(); const router = useRouter(); const pathname = usePathname();
  const { data } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<TestCase[]>(`/platform/tests/target/topic/${topicId}`), enabled: !!topicId });
  const cases = useMemo(() => ((data as TestCase[] | undefined) || []).filter(c => !c._removed), [data]);
  const asked = sp?.get('case') || null;
  const open = useMemo(() => pickCase(cases, asked, ruleId), [cases, asked, ruleId]);
  const values = useMemo(() => caseValues(open, ruleId), [open, ruleId]);
  const lines = useMemo(() => caseLines(open, ruleId), [open, ruleId]);
  const show = (id: string) => { const q = new URLSearchParams(sp?.toString()); q.set('case', id); router.replace(`${pathname}?${q}`, { scroll: false }); };
  /** `named`: the case was chosen (it is in the address), not only the one shown until somebody chooses. */
  return { cases, open, named: !!open && open.id === asked, values, lines, show };
}
