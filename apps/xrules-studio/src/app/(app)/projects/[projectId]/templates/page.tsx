'use client';
// Templates library — pre-built starter rules importable into the current project.
// Users browse cards, preview definition, click "Use template" → creates a new rule.
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { Btn } from '@/components/pipeline/ui';
import { Pill } from '@/components/ui/Pill';
import { rulesApi } from '@/lib/api';
import { useCan } from '@/lib/perms';
import { kindName } from '@/lib/kinds';
import { TEMPLATES, type Template } from '@/lib/templates';

const TYPE_TONE: Record<string, any> = {
  DECISION_TABLE: 'info',
  DECISION_TREE: 'mint',
  SCORECARD: 'accent',
  FORMULA: 'warn',
  SCRIPT: 'subtle',
  LOOKUP: 'subtle',
  AI_AGENT: 'accent',
  MODEL_CALL: 'danger',
};

export default function TemplatesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const router = useRouter();
  const mayAdd = useCan({ projectId })('shared_rules');
  const [category, setCategory] = useState<string>('all');

  const filtered = TEMPLATES.filter(t => category === 'all' || t.category === category);
  const categories = Array.from(new Set(TEMPLATES.map(t => t.category)));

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
            <div className="flex items-start justify-between mb-2">
              <Pill tone={TYPE_TONE[tpl.type] || 'subtle'}>{kindName(tpl.type)}</Pill>
              <Pill tone="subtle">{tpl.category}</Pill>
            </div>
            <h3 className="text-[15px] font-semibold text-[#161616] mb-1">{tpl.name}</h3>
            <p className="text-[13px] text-[#525252] leading-snug mb-4 flex-1">{tpl.description}</p>
            <div className="flex items-center justify-between border-t border-border/50 pt-3 mt-auto">
              <span className="text-[12px] text-[#525252]">{Object.keys(tpl.inputSchema?.properties || {}).length} inputs · {Object.keys(tpl.outputSchema?.properties || {}).length} outputs</span>
              {mayAdd && <Btn kind="tertiary" onClick={() => useTemplate.mutate(tpl)} disabled={useTemplate.isPending}>Use</Btn>}
            </div>
          </div>
        ))}
      </div>
    </PageContent>
  );
}
