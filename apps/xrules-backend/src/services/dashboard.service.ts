import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { DECISIONS, ofProjects } from '../platform/decision-record.js';
import { hiddenIn, runsSeen } from './view.js';

export async function getDashboard(workspaceSlug: string, user: AuthUser) {
  const workspace = await prisma.workspace.findUnique({ where: { slug: workspaceSlug } });
  if (!workspace) throw new NotFoundError('Workspace');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: user.userId },
  });
  if (!membership) throw new ForbiddenError('Access denied');

  const projects = await prisma.project.findMany({
    where: { workspaceId: workspace.id },
    select: { id: true },
  });
  const projectIds = projects.map(p => p.id);
  // what the person's teams may not view is in no figure and in no list
  const [noRules, noFlows, seen] = await Promise.all([hiddenIn('rule', projectIds, user), hiddenIn('flow', projectIds, user), runsSeen(projectIds, user)]);
  const runs = { ...ofProjects(projectIds), AND: [...DECISIONS.AND, ...(seen.AND || [])] };

  const [
    projectCount,
    ruleCount,
    flowCount,
    modelCount,
    executionCount,
    recentExecutions,
    recentProjects,
    memberCount,
  ] = await Promise.all([
    prisma.project.count({ where: { workspaceId: workspace.id } }),
    prisma.rule.count({ where: { projectId: { in: projectIds }, ...(noRules.length && { id: { notIn: noRules } }) } }),
    prisma.flow.count({ where: { projectId: { in: projectIds }, ...(noFlows.length && { id: { notIn: noFlows } }) } }),
    prisma.model.count({ where: { projectId: { in: projectIds } } }),
    prisma.execution.count({ where: runs }),
    prisma.execution.findMany({
      where: runs,
      orderBy: { createdAt: 'desc' },
      take: 5,
      include: { rule: { select: { id: true, name: true, type: true } }, flow: { select: { name: true } } },
    }),
    prisma.project.findMany({
      where: { workspaceId: workspace.id },
      orderBy: { updatedAt: 'desc' },
      take: 5,
      include: { _count: { select: { rules: true } } },
    }),
    prisma.workspaceMember.count({ where: { workspaceId: workspace.id } }),
  ]);

  // Today's executions
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const executionsToday = await prisma.execution.count({
    where: { ...runs, createdAt: { gte: today } },
  });

  return {
    stats: {
      projects: projectCount,
      rules: ruleCount,
      flows: flowCount,
      models: modelCount,
      executions: executionCount,
      executionsToday,
      members: memberCount,
    },
    recentExecutions: recentExecutions.map(e => ({
      id: e.id,
      ruleName: e.rule?.name ?? (e as any).flow?.name ?? 'Flow',
      ruleType: e.rule?.type.toLowerCase() ?? 'flow',
      status: e.status.toLowerCase(),
      duration: e.duration,
      createdAt: e.createdAt.toISOString(),
    })),
    recentProjects: recentProjects.map(p => ({
      id: p.id,
      name: p.name,
      ruleCount: p._count.rules,
      updatedAt: p.updatedAt.toISOString(),
    })),
  };
}
