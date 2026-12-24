// Tells webhooks that a rule went live or was archived. Called where it is finished, never where it starts: an approval that is
// carried out and then taken back must not have been announced. It never holds up, or fails, what it reports.
import { prisma } from '../config/database.js';
import { dispatch } from '../services/webhooks.service.js';
import { rehearsing } from './reach-out.js';

export async function tellRule(event: 'rule.published' | 'rule.archived', ruleId: string): Promise<void> {
  if (rehearsing()) return;
  try {
    const r = await prisma.rule.findUnique({ where: { id: ruleId }, select: { id: true, slug: true, name: true, version: true, projectId: true, project: { select: { workspaceId: true } } } });
    if (r?.project) dispatch(event, { ruleId: r.id, slug: r.slug, name: r.name, version: r.version, projectId: r.projectId }, { workspaceId: r.project.workspaceId, ruleId: r.id });
  } catch (e: any) { console.error('[webhook]', event, ruleId, e?.message || e); }
}
