import { assertProjectAccess } from './_access.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ForbiddenError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import type { AuthUser } from '../middleware/auth.js';

function formatRule(rule: any) {
  return {
    id: rule.id,
    name: rule.name,
    slug: rule.slug,
    topicId: rule.topicId ?? null,
    alias: rule.alias,
    description: rule.description,
    type: rule.type.toLowerCase(),
    // "engine" kept for back-compat; "solver" is the new canonical name (DR convention).
    engine: rule.engine || rule.solver || 'rules',
    solver: rule.solver || rule.engine || 'rules',
    strategy: (rule.strategy || 'STANDARD').toLowerCase(),
    locked: rule.locked || false,
    lockedById: rule.lockedById,
    folderId: rule.folderId,
    tags: rule.tags || [],
    status: rule.status.toLowerCase(),
    reviewState: rule.reviewState,
    library: !!rule.library,
    libraryRef: rule.libraryRef ?? null,
    version: rule.version,
    projectId: rule.projectId,
    workspaceId: rule.project?.workspaceId,
    workspaceSlug: rule.project?.workspace?.slug,
    definition: rule.definition,
    ruleVariables: rule.ruleVariables,
    inputSchema: rule.inputSchema,
    outputSchema: rule.outputSchema,
    createdBy: rule.createdBy ? {
      id: rule.createdBy.id,
      name: rule.createdBy.name,
      email: rule.createdBy.email,
    } : undefined,
    executionCount: rule._count?.executions ?? 0,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

// Generate a URL-safe alias from a name. Same rules as slug (a-z 0-9 -).
function generateAlias(name: string): string {
  return generateSlug(name);
}

export async function setLock(id: string, locked: boolean, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id }, include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');
  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER', 'EDITOR']);
  const updated = await prisma.rule.update({
    where: { id },
    data: {
      locked,
      lockedById: locked ? user.userId : null,
    },
    include: { project: { include: { workspace: true } }, createdBy: true, _count: { select: { executions: true } } },
  });
  return formatRule(updated);
}

export async function findByAlias(projectId: string, alias: string, user: AuthUser) {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) throw new NotFoundError('Project');
  await checkMembership(project.workspaceId, user.userId, undefined, 'Project');
  const rule = await prisma.rule.findUnique({
    where: { projectId_alias: { projectId, alias } },
    include: { project: { include: { workspace: true } }, createdBy: true, _count: { select: { executions: true } } },
  });
  if (!rule) throw new NotFoundError('Rule');
  return formatRule(rule);
}

export async function setAlias(id: string, alias: string, user: AuthUser) {
  const sanitized = alias.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
  if (!sanitized) throw new ValidationError('alias must contain at least one a-z/0-9 character');
  const rule = await prisma.rule.findUnique({
    where: { id }, include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');
  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER', 'EDITOR']);
  const updated = await prisma.rule.update({
    where: { id },
    data: { alias: sanitized },
    include: { project: { include: { workspace: true } }, createdBy: true, _count: { select: { executions: true } } },
  });
  return formatRule(updated);
}

/** The topic and folder a rule or flow is put in belong to its own project; any other id does not exist for it. */
export async function assertOwnPlace(projectId: string, at: { topicId?: unknown; folderId?: unknown }) {
  if (at.topicId && !(await prisma.topic.findFirst({ where: { id: String(at.topicId), projectId }, select: { id: true } }))) throw new NotFoundError('Topic');
  if (at.folderId && !(await prisma.folder.findFirst({ where: { id: String(at.folderId), projectId }, select: { id: true } }))) throw new NotFoundError('Folder');
}

async function checkMembership(workspaceId: string, userId: string, requiredRoles?: string[], what = 'Rule') {
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId },
  });

  // someone else's organization: the same answer as an id that does not exist
  if (!membership) {
    throw new NotFoundError(what);
  }

  if (requiredRoles && !requiredRoles.includes(membership.role)) {
    throw new ForbiddenError('Insufficient permissions');
  }

  return membership;
}

export async function listRules(projectIdOrSlug: string, user: AuthUser, statusFilter?: string) {
  // Accept project id OR slug.
  const project = await prisma.project.findFirst({
    where: { OR: [{ id: projectIdOrSlug }, { slug: projectIdOrSlug }] },
    include: { workspace: true },
  });

  if (!project) {
    throw new NotFoundError('Project');
  }

  await checkMembership(project.workspaceId, user.userId, undefined, 'Project');

  const where: any = { projectId: project.id };
  if (statusFilter) {
    where.status = statusFilter.toUpperCase();
  }

  const rules = await prisma.rule.findMany({
    where,
    orderBy: { updatedAt: 'desc' },
    include: { createdBy: true, _count: { select: { executions: true } } },
  });

  return rules.map(formatRule);
}

export async function getRule(idOrSlug: string, user: AuthUser) {
  // Accept id, slug, or alias. CUIDs are 24-25 chars, lowercase alphanumeric;
  // slugs/aliases use kebab-case so contain hyphens.
  const looksLikeId = /^[a-z0-9]{20,30}$/i.test(idOrSlug);
  let rule = looksLikeId
    ? await prisma.rule.findUnique({
        where: { id: idOrSlug },
        include: {
          project: { include: { workspace: true } },
          createdBy: true,
          _count: { select: { executions: true } },
        },
      })
    : null;
  if (!rule) {
    // Project-scoped slug/alias lookup — for the user, return the first
    // matching rule across their accessible projects.
    const memberships = await prisma.workspaceMember.findMany({
      where: { userId: user.userId },
      select: { workspaceId: true },
    });
    const wsIds = memberships.map(m => m.workspaceId);
    const matches = await prisma.rule.findMany({
      where: {
        OR: [{ slug: idOrSlug }, { alias: idOrSlug }],
        project: { workspaceId: { in: wsIds } },
      },
      include: {
        project: { include: { workspace: true } },
        createdBy: true,
        _count: { select: { executions: true } },
      },
      take: 1,
    });
    rule = matches[0] || null;
  }

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  await checkMembership(rule.project.workspaceId, user.userId);
  return formatRule(rule);
}

// A new rule runs straight away: script/formula get a working starter instead of an empty body.
const STARTER_DEFINITION: Record<string, object> = {
  SCRIPT: { source: '// input is the request; return the decision\nreturn { approved: true, input };' },
  FORMULA: { source: 'input.amount ?? 0' },
};

export async function createRule(
  data: {
    project_id: string;
    name: string;
    type?: string;
    engine?: string;
    description?: string;
    definition?: object;
    input_schema?: object;
    output_schema?: object;
  },
  user: AuthUser,
) {
  if (!data.project_id || !data.name) {
    throw new ValidationError('Project ID and name are required');
  }

  // id or slug; checks tenant membership and project EDITOR role
  const project = await assertProjectAccess(data.project_id, user, 'write');
  data = { ...data, project_id: project.id };
  await assertOwnPlace(project.id, { topicId: (data as any).topic_id, folderId: (data as any).folder_id });

  const baseSlug = generateSlug(data.name);
  let slug = baseSlug;
  let counter = 1;
  while (await prisma.rule.findUnique({ where: { projectId_slug: { projectId: data.project_id, slug } } })) {
    slug = `${baseSlug}-${counter}`;
    counter++;
  }

  // Auto-generate alias matching slug; user can rename later (DR convention).
  let alias = baseSlug;
  let aliasCounter = 1;
  while (await prisma.rule.findUnique({ where: { projectId_alias: { projectId: data.project_id, alias } } })) {
    alias = `${baseSlug}-${aliasCounter}`;
    aliasCounter++;
  }

  const ruleType = (data.type || 'DECISION_TABLE').toUpperCase() as any;
  const solver = data.engine || (ruleType === 'AI_AGENT' ? 'ai' : ruleType === 'LOOKUP' ? 'lookup' : 'rules');

  const rule = await prisma.rule.create({
    data: {
      name: data.name,
      slug, alias,
      description: data.description,
      ...((data as any).folder_id ? { folderId: (data as any).folder_id } : {}),
      ...((data as any).topic_id ? { topicId: (data as any).topic_id } : {}),
      type: ruleType,
      engine: solver, solver,
      definition: data.definition || STARTER_DEFINITION[ruleType] || {},
      inputSchema: data.input_schema || {},
      outputSchema: data.output_schema || {},
      status: 'DRAFT',
      projectId: data.project_id,
      createdById: user.userId,
    },
    include: { createdBy: true },
  });

  return formatRule({ ...rule, _count: { executions: 0 } });
}

export async function updateRule(
  id: string,
  data: {
    name?: string;
    description?: string | null;
    definition?: object;
    input_schema?: object;
    output_schema?: object;
    status?: string;
    engine?: string;
  },
  user: AuthUser,
) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  await checkMembership(rule.project.workspaceId, user.userId);
  if (rule.locked && rule.lockedById !== user.userId) {
    throw new ValidationError('Rule is locked. Unlock it before editing.');
  }
  (await import('./lock.js')).assertEditable(rule as any, 'This rule', data as any);

  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER']);
  { const ac = await import('./access.service.js'); const ar = await ac.areaOf('rule', id); await ac.assertCan(user, ar.area, 'edit', { projectId: rule.projectId, product: ar.product }); }

  const updateData: any = {};
  if (data.name) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.definition) updateData.definition = data.definition;
  if (data.input_schema) updateData.inputSchema = data.input_schema;
  if (data.output_schema) updateData.outputSchema = data.output_schema;
  if (data.engine) { updateData.engine = data.engine; updateData.solver = data.engine; }
  if ((data as any).alias !== undefined) {
    const a = String((data as any).alias).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
    if (a) updateData.alias = a;
  }
  if ((data as any).strategy) updateData.strategy = String((data as any).strategy).toUpperCase();
  if ((data as any).ruleVariables !== undefined) updateData.ruleVariables = (data as any).ruleVariables;
  await assertOwnPlace(rule.projectId, { folderId: (data as any).folderId });
  if ((data as any).folderId !== undefined) updateData.folderId = (data as any).folderId;
  if ((data as any).tags !== undefined) updateData.tags = (data as any).tags;
  if (data.status) updateData.status = data.status.toUpperCase();
  // going live is publish (tests + approval), never a status edit
  if (updateData.status === 'PUBLISHED' && rule.status !== 'PUBLISHED') throw new ValidationError('Publish puts a rule live (after approval); it cannot be set as a status');
  // version = the definition currently in the rule. Editing a published rule starts the next version as a draft.
  const changesLogic = ['definition', 'inputSchema', 'outputSchema', 'engine', 'ruleVariables', 'strategy'].some(k => k in updateData);
  if (changesLogic && rule.status === 'PUBLISHED' && updateData.status !== 'PUBLISHED') {
    updateData.version = rule.version + 1;
    updateData.status = 'DRAFT';
  }

  // split shares on a released rule change only with approval: the old split stays until someone approves
  const held = updateData.definition ? await (await import('../platform/experiments.js')).holdSplitChanges(rule, updateData, user) : null;
  const updated = await prisma.rule.update({
    where: { id },
    data: updateData,
    include: { createdBy: true },
  });
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.update', 'rule', id, { version: updated.version, fields: Object.keys(updateData) });
  // a step that uses a library item keeps only its difference from the library
  if (data.definition && (rule as any).libraryRef) {
    await (await import('../platform/library.js')).onLocalEdit(id);
    return formatRule(await prisma.rule.findUnique({ where: { id }, include: { createdBy: true } }));
  }

  return held ? { ...formatRule(updated), splitApproval: held } : formatRule(updated);
}

export async function deleteRule(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN']);
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');
  // stamped soft delete: snapshot (rule, versions, cases, links) kept in Deleted items; Undo or an admin restores it
  const trash = await import('./trash.service.js');
  const del = await trash.record(rule.project.workspaceId, 'rule', { id, name: rule.name, projectId: rule.projectId }, await trash.snapshotRule(id), user);
  await prisma.rule.delete({ where: { id } });
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.delete', 'rule', id, { name: rule.name, deletedItem: del.id });
  return { deletedItem: `item:${del.id}` };
}

export async function publishRule(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true, createdBy: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }
  await checkMembership(rule.project.workspaceId, user.userId);
  // an AI rule without a model would only fail when it runs: say so now
  if (rule.type === 'AI_AGENT') {
    const ai = await import('./ai-models.service.js');
    if (!(await ai.resolve(rule.project.workspaceId, 'ai_rules'))) throw new ValidationError('No AI model connected: this AI rule cannot go live until one is connected');
  }

  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER']);
  const { assertPublishable } = await import('./governance.service.js');
  await assertPublishable(rule.projectId, 'rule', rule.id, user);

  // Snapshot this version (once) and mark it live; the version number does not move on publish
  const already = await prisma.ruleVersion.findFirst({ where: { ruleId: rule.id, version: rule.version } });
  if (!already) await prisma.ruleVersion.create({
    data: {
      version: rule.version,
      definition: (rule.definition || {}) as any,
      inputSchema: rule.inputSchema as any,
      outputSchema: rule.outputSchema as any,
      status: 'PUBLISHED',
      message: `Version ${rule.version}`,
      ruleId: rule.id,
      createdById: user.userId,
    },
  });

  const updated = await prisma.rule.update({
    where: { id },
    data: { status: 'PUBLISHED' },
    include: { createdBy: true },
  });
  // an approved library item flows into every step that follows its latest version
  if ((rule as any).library) await (await import('../platform/library.js')).refreshUsers(rule.id);

  return formatRule(updated);
}

export async function getRuleVersions(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: { include: { workspace: true } }, createdBy: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  await checkMembership(rule.project.workspaceId, user.userId);

  const versions = await prisma.ruleVersion.findMany({
    where: { ruleId: id },
    orderBy: { version: 'desc' },
    include: { createdBy: true },
  });

  // one row per version: a draft newer than the last published version is shown on top; otherwise the stored rows
  const latest = versions[0];
  const draftOnTop = rule.status !== 'PUBLISHED' && (!latest || JSON.stringify(latest.definition) !== JSON.stringify(rule.definition));
  const result = [
    ...(draftOnTop ? [{ id: `draft-${rule.id}`, version: (latest?.version ?? 0) + 1, ruleId: rule.id, status: 'DRAFT', message: 'Draft, not live yet', definition: rule.definition,
      author: { id: rule.createdBy.id, name: rule.createdBy.name, email: rule.createdBy.email }, createdAt: rule.updatedAt.toISOString(), timestamp: rule.updatedAt.toISOString(), changeStats: { added: 0, modified: 0, deleted: 0 }, isActive: false }] : []),
    ...versions.map((v) => ({
      id: v.id, version: v.version, ruleId: v.ruleId, status: v.status, definition: v.definition,
      message: v.message || '',
      author: { id: v.createdBy.id, name: v.createdBy.name, email: v.createdBy.email },
      createdAt: v.createdAt.toISOString(),
      timestamp: v.createdAt.toISOString(),
      changeStats: v.changeStats || { added: 0, modified: 0, deleted: 0 },
      isActive: v.version === rule.version && rule.status === 'PUBLISHED',
    })),
  ];

  return result;
}

/** Throw away the draft of a rule that was live: the rule goes back to the last live version, which stays live. */
export async function discardDraft(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({ where: { id }, include: { project: true } });
  if (!rule) throw new NotFoundError('Rule');
  await checkMembership(rule.project.workspaceId, user.userId);
  if (rule.locked && rule.lockedById !== user.userId) throw new ValidationError('Rule is locked. Unlock it before editing.');
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');
  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER']);
  { const ac = await import('./access.service.js'); const ar = await ac.areaOf('rule', id); await ac.assertCan(user, ar.area, 'edit', { projectId: rule.projectId, product: ar.product }); }
  if (rule.status === 'PUBLISHED') throw new ValidationError('There is no draft to discard');
  const live = await prisma.ruleVersion.findFirst({ where: { ruleId: id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } });
  if (!live) throw new ValidationError('This rule was never live: there is no live version to go back to');
  const updated = await prisma.rule.update({
    where: { id },
    data: { definition: live.definition as any, inputSchema: live.inputSchema as any, outputSchema: live.outputSchema as any, version: live.version, status: 'PUBLISHED', reviewState: 'NONE' as any },
    include: { createdBy: true },
  });
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.discard_draft', 'rule', id, { draftVersion: rule.version, backTo: live.version });
  return formatRule(updated);
}

export async function restoreRuleVersion(id: string, version: number, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true, createdBy: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }
  await checkMembership(rule.project.workspaceId, user.userId);
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');

  await checkMembership(rule.project.workspaceId, user.userId, ['OWNER', 'ADMIN']);

  const ruleVersion = await prisma.ruleVersion.findUnique({
    where: { ruleId_version: { ruleId: id, version } },
  });

  if (!ruleVersion) {
    throw new NotFoundError('Rule version');
  }

  const updated = await prisma.rule.update({
    where: { id },
    data: {
      definition: ruleVersion.definition as any,
      inputSchema: ruleVersion.inputSchema as any,
      outputSchema: ruleVersion.outputSchema as any,
      status: 'DRAFT',
    },
    include: { createdBy: true },
  });

  return formatRule(updated);
}
