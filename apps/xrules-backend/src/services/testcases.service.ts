import { prisma } from '../config/database.js';
import { NotFoundError, ForbiddenError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { withoutParts } from '../platform/decision-cases.js';

export async function listTestCases(ruleId: string, user: AuthUser) {
  const rule = await prisma.rule.findUnique({
    where: { id: ruleId },
    include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: rule.project.workspaceId, userId: user.userId },
  });
  if (!membership) throw new ForbiddenError('Access denied');

  const tests = await prisma.testCase.findMany({
    where: { ruleId },
    orderBy: { createdAt: 'desc' },
  });

  return tests.map(t => ({
    id: t.id,
    name: t.name,
    input: t.input,
    expected: t.expected,
    lastResult: withoutParts(t).lastResult,
    lastStatus: t.lastStatus.toLowerCase(),
    createdAt: t.createdAt.toISOString(),
  }));
}

export async function createTestCase(
  ruleId: string,
  data: { name: string; input: object; expected?: object },
  user: AuthUser,
) {
  if (!data.name || !data.input) throw new ValidationError('Name and input are required');

  const rule = await prisma.rule.findUnique({
    where: { id: ruleId },
    include: { project: true },
  });
  if (!rule) throw new NotFoundError('Rule');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: rule.project.workspaceId, userId: user.userId },
  });
  if (!membership) throw new ForbiddenError('Access denied');

  const testCase = await prisma.testCase.create({
    data: {
      name: data.name,
      input: data.input as any,
      expected: data.expected as any || null,
      ruleId,
    },
  });

  return {
    id: testCase.id,
    name: testCase.name,
    input: testCase.input,
    expected: testCase.expected,
    lastStatus: 'pending',
    createdAt: testCase.createdAt.toISOString(),
  };
}

export async function deleteTestCase(testId: string, user: AuthUser) {
  const testCase = await prisma.testCase.findUnique({
    where: { id: testId },
    include: { rule: { include: { project: true } } },
  });
  if (!testCase) throw new NotFoundError('Test case');

  const workspaceId = testCase.rule?.project.workspaceId
    ?? (testCase.projectId ? (await prisma.project.findUnique({ where: { id: testCase.projectId } }))?.workspaceId : undefined);
  const membership = workspaceId ? await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId: user.userId },
  }) : null;
  if (!membership) throw new ForbiddenError('Access denied');

  await prisma.testCase.delete({ where: { id: testId } });
}

/** The cases of a rule run and kept as everywhere else (platform/testing.ts), with what they ran on: the run counts for an approval. */
export async function runAllTests(ruleId: string, user: AuthUser) {
  const { runForTarget } = await import('../platform/testing.js');
  const results = (await runForTarget('rule', ruleId, user.userId)).results.map(r => (r.error
    ? { id: r.id, name: r.name, status: 'error', error: r.error } : { id: r.id, name: r.name, status: r.pass ? 'pass' : 'fail', output: r.output }));
  const count = (status: string) => results.filter(r => r.status === status).length;
  return { total: results.length, passed: count('pass'), failed: count('fail'), errors: count('error'), results };
}
