'use client';
// Rule templates: starter rules by purpose. Use makes a new rule of this project from one and opens it.
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { Btn } from '@/components/pipeline/ui';
import { rulesApi } from '@/lib/api';
import { useCan } from '@/lib/perms';
import { kindName } from '@/lib/kinds';
import { TEMPLATES, type Template } from '@/lib/templates';

const count = (schema: any, one: string) => { const n = Object.keys(schema?.properties || {}).length; return `${n} ${one}${n === 1 ? '' : 's'}`; };

export default function TemplatesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const mayAdd = useCan({ projectId })('shared_rules');
  const [category, setCategory] = useState<string>('all');

  const filtered = TEMPLATES.filter(t => category === 'all' || t.category === category).sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  const categories = Array.from(new Set(TEMPLATES.map(t => t.category))).sort();

  const useTemplate = useMutation({
    mutationFn: (tpl: Template) => rulesApi.create({
      name: tpl.name,
      type: tpl.type,
      description: tpl.description,
      definition: tpl.definition,
      input_schema: tpl.inputSchema,
      output_schema: tpl.outputSchema,
      projectId,
    }),
    onSuccess: (rule: any) => router.push(`/p/${projectId}/rules/${rule.id}`),
  });

  return (
    <PageContent>
      <PageHeader
        title="Rule templates"
        tabs={[{ key: 'all', label: 'All', count: TEMPLATES.length }, ...categories.map(c => ({ key: c, label: c }))]} tab={category} onTab={setCategory}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {filtered.map(tpl => (
          <div key={tpl.slug} className="card p-4 flex flex-col">
            <div className="text-[13px] text-[#525252]">{tpl.category} · {kindName(tpl.type)}</div>
            <h2 className="mt-1 text-[16px] font-semibold text-[#161616]">{tpl.name}</h2>
            <p className="mt-1 mb-4 text-[14px] text-[#525252] leading-snug flex-1">{tpl.description}</p>
            <div className="flex items-center justify-between min-h-9">
              <span className="text-[13px] text-[#525252]">{count(tpl.inputSchema, 'input')} · {count(tpl.outputSchema, 'output')}</span>
              {mayAdd && <Btn kind="tertiary" aria-label={`Use ${tpl.name}`} onClick={() => useTemplate.mutate(tpl)} disabled={useTemplate.isPending}>Use</Btn>}
            </div>
          </div>
        ))}
      </div>
    </PageContent>
  );
}
