import { Prisma } from '@prisma/client';
import { assertScriptLanguage } from './script-language.js';
import { assertDates } from './effective.js';
import { contentOf, stable, writeLive } from './live-version.js';
import { assertEdit, assertEditItem, assertNotWaiting, assertProjectAccess } from './_access.js';
import { isCard } from './access.service.js';
import { assertNotFrozen, onlyLooks } from './freeze.js';
import { assertViewItem, namesOnly, onlySeen } from './view.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ForbiddenError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import type { AuthUser } from '../middleware/auth.js';
import { winsBy } from './table-eval.js';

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

const personOf = async (id?: string | null) => (id ? prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true } }) : null);

/** Lock or release a rule. Someone else's lock is released by an administrator of the project, and is never taken over. */
export async function setLock(id: string, locked: boolean, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id }, include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');
  if (rule.locked && rule.lockedById !== user.userId) {
    const by = await personOf(rule.lockedById); const who = by?.name || by?.email || 'someone else';
    if (locked) { await assertEditItem('rule', id, user); throw new ValidationError(`This rule is already locked by ${who}`); }
    await assertProjectAccess(rule.projectId, user);
    if (!(await assertProjectAccess(rule.projectId, user, 'admin').then(() => true, () => false))) throw new ForbiddenError(`This rule is locked by ${who}: that person or an administrator releases it`);
  } else await assertEditItem('rule', id, user);
  const updated = await prisma.rule.update({
    where: { id },
    data: {
      locked,
      lockedById: locked ? user.userId : null,
    },
    include: { project: { include: { workspace: true } }, createdBy: true, _count: { select: { executions: true } } },
  });
  if (rule.locked !== locked) await (await import('./governance.service.js')).audit(rule.projectId, user, locked ? 'rule.lock' : 'rule.unlock', 'rule', id, { name: rule.name, ...(!locked && rule.lockedById !== user.userId && { lockedBy: rule.lockedById }) });
  return { ...formatRule(updated), lockedBy: await personOf(updated.lockedById) };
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
  await assertViewItem('rule', rule.id, user);
  return { ...formatRule(rule), ...(await productNames(rule.topicId)) };
}

/** The product a rule or a flow is a step of, by name: whoever may work on the step learns whose it is without the right to open the product. */
export async function productNames(topicId?: string | null) {
  const t = topicId ? await prisma.topic.findUnique({ where: { id: topicId }, select: { name: true, product: true } }) : null;
  return { topicName: t?.name ?? null, topicProduct: t?.product ?? null };
}

export async function setAlias(id: string, alias: string, user: AuthUser) {
  const sanitized = alias.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-');
  if (!sanitized) throw new ValidationError('alias must contain at least one a-z/0-9 character');
  const rule = await prisma.rule.findUnique({
    where: { id }, include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');
  await assertEditItem('rule', id, user); await assertNotFrozen(rule.projectId, user);
  await (await import('../platform/live-use.js')).assertAliasFree(rule, sanitized);
  const updated = await prisma.rule.update({
    where: { id },
    data: { alias: sanitized },
    include: { project: { include: { workspace: true } }, createdBy: true, _count: { select: { executions: true } } },
  });
  return formatRule(updated);
}

/** The topic and folder a rule or flow is put in belong to its own project; any other id does not exist for it. */
export async function assertOwnPlace(projectId: string, at: { topicId?: unknown; folderId?: unknown }) {
  if (at.topicId && !(await prisma.topic.findFirst({ where: { id: String(at.topicId), projectId }, select: { id: true } }))) throw new NotFoundError('Product');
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

/** The rules of a project this person may see; `names` = the names-only form for a picker (services/view.ts). */
export async function listRules(projectIdOrSlug: string, user: AuthUser, statusFilter?: string, names = false): Promise<any[]> {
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

  if (names) return namesOnly('rule', project.id, rules, user);
  return (await onlySeen('rule', rules, user)).map(formatRule);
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
  await assertViewItem('rule', rule.id, user);
  return { ...formatRule(rule), ...(rule.type === 'DECISION_TABLE' && { hitPolicy: await winsNow(rule) }), ...(await productNames(rule.topicId)), lockedBy: rule.locked ? await personOf(rule.lockedById) : null };
}

/** Which line wins as a run does it: the settings of the product are filled in before the table is read. */
async function winsNow(rule: { projectId: string; definition: any }): Promise<string> {
  if (rule.definition?.hitPolicy || !JSON.stringify(rule.definition ?? null).includes(' of this product')) return winsBy(rule.definition);
  const { fillSettings } = await import('../platform/product-settings.js');
  const rows = await prisma.productSetting.findMany({ where: { projectId: rule.projectId, deletedAt: null }, select: { name: true, values: true } });
  // one value of each is enough to tell, and a setting without any is no error here
  return winsBy(fillSettings(rule.definition, rows.map(r => ({ name: r.name, values: { any: Object.values((r.values as any) || {}).find(v => v !== null && v !== '') ?? 0 } })), 'any'));
}

// A new rule runs straight away: script/formula get a working starter instead of an empty body.
const STARTER_DEFINITION: Record<string, object> = {
  DECISION_TABLE: { hitPolicy: 'FIRST_MATCH' },
  SCRIPT: { source: '// input is the request; return the decision\nreturn { approved: true, input };' },
  FORMULA: { source: 'input.amount ?? 0' },
};

type NewRule = {
  project_id: string;
  name: string;
  type?: string;
  engine?: string;
  description?: string;
  definition?: object;
  input_schema?: object;
  output_schema?: object;
  topic_id?: string;
  folder_id?: string;
};

/** Before a rule goes to or comes from the archive: a live product keeps what callers get now until it is approved again (platform/product-live.ts). */
const keepProduct = async (r: { projectId: string; topicId: string | null }) => { if (r.topicId) await (await import('../platform/product-live.js')).keepLive(r.projectId, r.topicId); };

/** The area a rule belongs to once it is made (as areaOf reads it back): a scorecard is a model, a rule of a product the product's, any other a shared rule. */
export async function assertNewRule(projectId: string, d: { type?: string; topicId?: string | null; tags?: string[] }, user: AuthUser) {
  const t = d.topicId ? await prisma.topic.findFirst({ where: { id: d.topicId, deletedAt: null }, select: { projectId: true, product: true } }) : null;
  if (d.topicId && !t) throw new NotFoundError('Product');
  const models = isCard(d);
  const p = await assertEdit(projectId, user, models ? 'models' : t ? 'products' : 'shared_rules', { product: models ? null : t?.product ?? null, topicId: models ? null : d.topicId ?? null, tags: d.tags });
  if (t && t.projectId !== p.id) throw new NotFoundError('Product');
  return p;
}

export async function createRule(data: NewRule, user: AuthUser) {
  if (!data.project_id || !data.name) {
    throw new ValidationError('Project ID and name are required');
  }
  const project = await assertNewRule(data.project_id, { type: data.type, topicId: data.topic_id }, user); await assertNotFrozen(project.id, user);
  await assertOwnPlace(project.id, { topicId: data.topic_id, folderId: data.folder_id }); await assertNotWaiting({ topicIds: [data.topic_id] });
  const rule = await insertRule({ ...data, project_id: project.id }, user);
  await (await import('./governance.service.js')).audit(project.id, user, 'rule.create', 'rule', rule.id, { name: rule.name, type: rule.type });
  return rule;
}

/** The new rule itself, without the check: for a project that is being filled by the system (template, import). */
export async function insertRule(data: NewRule, user: AuthUser) {
  assertScriptLanguage(data.type, data.definition); assertDates(data.type, data.definition);
  // a name by which a live product calls a rule of another project is taken too: the new rule would catch those calls
  const { nameInUse } = await import('../platform/live-use.js');
  const baseSlug = generateSlug(data.name);
  let slug = baseSlug;
  let counter = 1;
  while (await prisma.rule.findUnique({ where: { projectId_slug: { projectId: data.project_id, slug } } }) || await nameInUse(data.project_id, 'rule', slug)) {
    slug = `${baseSlug}-${counter}`;
    counter++;
  }

  // Auto-generate alias matching slug; user can rename later (DR convention).
  let alias = baseSlug;
  let aliasCounter = 1;
  while (await prisma.rule.findUnique({ where: { projectId_alias: { projectId: data.project_id, alias } } }) || (alias !== slug && await nameInUse(data.project_id, 'rule', alias))) {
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
      ...(data.folder_id ? { folderId: data.folder_id } : {}),
      ...(data.topic_id ? { topicId: data.topic_id } : {}),
      type: ruleType,
      engine: solver, solver,
      definition: (Object.keys(data.definition || {}).length ? data.definition : STARTER_DEFINITION[ruleType]) || {},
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
  /** approved: written after an approval on behalf of whoever asked (a challenger promoted or rolled back): the approval is
   *  the authority, so rights are not asked again, and the split shares in it were approved with it */
  opts: { approved?: boolean; /** how often it was tried */ tries?: number } = {},
): Promise<any> {
  const sent = data;
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  if (!opts.approved) { await assertEditItem('rule', id, user); if (!onlyLooks(data)) await assertNotFrozen(rule.projectId, user); }
  // a long table is saved by the lines that changed: from here on it is the whole definition, as if it had been sent
  const byLines = !!(data as any).definition_lines, madeFrom = (data as any).definition_lines?.from?.at;
  if ((data as any).definition_lines) {
    if (rule.type !== 'DECISION_TABLE') throw new ValidationError('definition_lines is for decision tables');
    const { definition_lines, ...others } = data as any; data = { ...others, definition: (await import('./line-save.js')).putLines(rule.definition, definition_lines) };
  }
  if (rule.locked && rule.lockedById !== user.userId) {
    throw new ValidationError('Rule is locked. Unlock it before editing.');
  }
  (await import('./lock.js')).assertEditable(rule as any, 'This rule', data as any);
  // tags can put a rule in another area: the person needs the right there too
  if (!opts.approved && (data as any).tags !== undefined) await (await import('../platform/listviews.js')).assertTags('rule', id, (data as any).tags, user);

  // a contract makes a library calculation a scorecard: that is the right of Models, whoever owns it now
  if (!opts.approved && data.output_schema && isCard({ library: rule.library, outputSchema: data.output_schema })) await assertEdit(rule.projectId, user, 'models', { tags: rule.tags, resourceType: 'rule', resourceId: id });

  const updateData: any = {};
  if (data.name) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.definition) { assertScriptLanguage(rule.type, data.definition); assertDates(rule.type, data.definition); updateData.definition = data.definition; }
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
  const LOGIC = ['definition', 'inputSchema', 'outputSchema', 'engine', 'ruleVariables', 'strategy'];
  const changesLogic = LOGIC.some(k => k in updateData);
  // sending status "published" along does not put an edit live: only publish does
  const edited = updateData.status !== 'PUBLISHED' || LOGIC.some(k => k in updateData && JSON.stringify(stable(updateData[k])) !== JSON.stringify(stable((rule as any)[k])));
  if (changesLogic && rule.status === 'PUBLISHED' && edited) {
    updateData.version = rule.version + 1;
    updateData.status = 'DRAFT';
  }

  // a live product that calls this rule needs it, by the name it calls
  const use = await import('../platform/live-use.js');
  if (updateData.alias !== undefined) await use.assertAliasFree(rule, updateData.alias);
  if (updateData.status === 'ARCHIVED' && String(rule.status) !== 'ARCHIVED') await use.assertNotCalled(rule.projectId, 'rule', id, 'archive');

  // split shares on a released rule change only with approval: the old split stays until someone approves
  const held = updateData.definition && !opts.approved ? await (await import('../platform/experiments.js')).holdSplitChanges(rule, updateData, user) : null;
  const moves = updateData.status && updateData.status !== rule.status && [updateData.status, rule.status].includes('ARCHIVED');
  if (moves) await keepProduct(rule);
  // lines were put into the table read above: when somebody saved it since, they are put into that one
  const updated = await prisma.rule.update({
    where: { id, ...(byLines && { updatedAt: rule.updatedAt }) },
    data: updateData,
    include: { createdBy: true },
  }).catch((e: any) => { if (byLines && e?.code === 'P2025' && (opts.tries || 0) < 5) return null; throw e; });
  if (!updated) return updateRule(id, sent, user, { ...opts, tries: (opts.tries || 0) + 1 });
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.update', 'rule', id, { version: updated.version, fields: Object.keys(updateData), ...(moves && { status: updateData.status, topicId: rule.topicId }) });
  if (moves && updateData.status === 'ARCHIVED') void (await import('../platform/rule-events.js')).tellRule('rule.archived', id);
  // the lines were put into a table that may hold somebody else's change by now: whoever sent them is shown it
  const changedSince = madeFrom && +new Date(madeFrom) !== +new Date(rule.updatedAt) ? { changedSince: true } : {};
  // a step that uses a library item keeps only its difference from the library
  if (data.definition && (rule as any).libraryRef) {
    await (await import('../platform/library.js')).onLocalEdit(id);
    return { ...formatRule(await prisma.rule.findUnique({ where: { id }, include: { createdBy: true } })), ...changedSince };
  }

  return { ...formatRule(updated), ...(held && { splitApproval: held }), ...changedSince };
}

export async function deleteRule(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }

  // for administrators of the project, as before, and in a team only with the right in the rule's area
  await assertEditItem('rule', id, user, { perm: 'admin' }); await assertNotFrozen(rule.projectId, user);
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');
  await (await import('../platform/product-live.js')).assertNotLive(rule.projectId, id, rule.topicId);
  // stamped soft delete: snapshot (rule, versions, cases, links) kept in Deleted items; Undo or an admin restores it
  const trash = await import('./trash.service.js');
  const del = await trash.record(rule.project.workspaceId, 'rule', { id, name: rule.name, projectId: rule.projectId }, await trash.snapshotRule(id), user);
  const decisionsRemoved = await (await import('../platform/decision-record.js')).deleteWithRecords({ ruleId: [id] }, prisma.rule.delete({ where: { id } }));
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.delete', 'rule', id, { name: rule.name, deletedItem: del.id, decisionsRemoved });
  return { deletedItem: `item:${del.id}` };
}

/** approved: carried out for a request that somebody just approved, so the rights of whoever it is done for are not asked again. */
export async function publishRule(id: string, user: AuthUser, o: { approved?: boolean } = {}) {
  const rule = await prisma.rule.findUnique({
    where: { id },
    include: { project: true, createdBy: true },
  });

  if (!rule) {
    throw new NotFoundError('Rule');
  }
  const { assertPublishable, reviewRequired } = await import('./governance.service.js');
  // With an approval the approval is the authority: the rule goes live on behalf of whoever submitted it, so the team's right
  // is not asked again (assertPublishable below refuses without one). Without approvals, whoever may submit or edit here publishes.
  if (o.approved) { /* the approval was checked where it was given */ }
  else if (await reviewRequired(rule.projectId)) {
    const m = await checkMembership(rule.project.workspaceId, user.userId);
    if (!['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER'].includes(m.role)) await assertProjectAccess(rule.projectId, user, 'write');
  } else await (await import('../platform/teams.js')).assertPublisher('rule', id, rule.projectId, user);
  if (!o.approved) await assertNotFrozen(rule.projectId, user);
  assertScriptLanguage(rule.type, rule.definition);
  // an AI rule without a model would only fail when it runs: say so now
  if (rule.type === 'AI_AGENT') {
    const ai = await import('./ai-models.service.js');
    if (!(await ai.resolve(rule.project.workspaceId, 'ai_rules'))) throw new ValidationError('No AI model connected: this AI rule cannot go live until one is connected');
  }
  await assertPublishable(rule.projectId, 'rule', rule.id, user, o.approved);

  // the approved content becomes the version the API runs. A number already used for other content (an older version
  // restored, an archived rule edited) is never reused: the content gets the next number.
  if (String(rule.status) === 'ARCHIVED') await keepProduct(rule);
  await writeLive(rule, { message: `Version ${rule.version}`, userId: user.userId });

  const updated = await prisma.rule.findUniqueOrThrow({ where: { id }, include: { createdBy: true } });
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
  await assertViewItem('rule', rule.id, user);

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
      id: v.id, version: v.version, ruleId: v.ruleId, status: v.status, definition: v.definition, ruleVariables: v.ruleVariables ?? null, inputSchema: v.inputSchema ?? null, outputSchema: v.outputSchema ?? null,
      message: v.message || '',
      author: { id: v.createdBy.id, name: v.createdBy.name, email: v.createdBy.email },
      createdAt: v.createdAt.toISOString(),
      timestamp: v.createdAt.toISOString(),
      changeStats: { added: 0, modified: 0, deleted: 0, ...((v.changeStats as any) || {}) },
      isActive: v.version === rule.version && rule.status === 'PUBLISHED',
    })),
  ];

  return result;
}

/** Everything a version holds, put back in the rule: also its variables, and how it uses its library item. */
async function contentOfVersion(rule: any, version: any) {
  const c = contentOf(version); const none = Prisma.DbNull;
  const ref = await (await import('../platform/library.js')).refOfContent(rule, version);
  return { definition: c.definition as any, inputSchema: c.inputSchema ?? none, outputSchema: c.outputSchema ?? none, ruleVariables: c.ruleVariables ?? none, libraryRef: ref ?? none };
}

/** Throw away the draft of a rule that was live: the rule goes back to the last live version, which stays live. */
export async function discardDraft(id: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({ where: { id }, include: { project: true } });
  if (!rule) throw new NotFoundError('Rule');
  await assertEditItem('rule', id, user); await assertNotFrozen(rule.projectId, user);
  if (rule.locked && rule.lockedById !== user.userId) throw new ValidationError('Rule is locked. Unlock it before editing.');
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');
  if (rule.status === 'PUBLISHED') throw new ValidationError('There is no draft to discard');
  const live = await prisma.ruleVersion.findFirst({ where: { ruleId: id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } });
  if (!live) throw new ValidationError('This rule was never live: there is no live version to go back to');
  if (String(rule.status) === 'ARCHIVED') await keepProduct(rule);
  const updated = await prisma.rule.update({
    where: { id },
    data: { ...(await contentOfVersion(rule, live)), version: live.version, status: 'PUBLISHED', reviewState: 'NONE' as any },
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
  await assertEditItem('rule', id, user, { perm: 'admin' });   // administrators, as before; in a team also the right in the area
  await assertNotFrozen(rule.projectId, user);
  if (rule.locked && rule.lockedById !== user.userId) throw new ValidationError('Rule is locked. Unlock it before editing.');
  (await import('./lock.js')).assertEditable(rule as any, 'This rule');

  const ruleVersion = await prisma.ruleVersion.findUnique({
    where: { ruleId_version: { ruleId: id, version } },
  });

  if (!ruleVersion) {
    throw new NotFoundError('Rule version');
  }
  if (String(rule.status) === 'ARCHIVED') await keepProduct(rule);

  const updated = await prisma.rule.update({
    where: { id },
    data: { ...(await contentOfVersion(rule, ruleVersion)), status: 'DRAFT' },
    include: { createdBy: true },
  });
  await (await import('./governance.service.js')).audit(rule.projectId, user, 'rule.restore_version', 'rule', id, { name: rule.name, version });

  return formatRule(updated);
}
