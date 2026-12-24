// Async Jobs for Integration Flows. State machine:
// WAITING → RUNNING → COMPLETED|ERROR|CANCELLED  (CANCELLING is a transient).
import axios from 'axios';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess } from './_access.js';
import { assertRight } from '../platform/teams.js';
import { engineSteps } from './execute.service.js';
import { dispatch } from './webhooks.service.js';
import { assertViewItem, hiddenIn } from './view.js';
import type { AuthUser } from '../middleware/auth.js';

const fmt = (j: any) => ({
  id: j.id,
  state: j.state,
  statusCode: j.statusCode,
  input: j.input, output: j.output, error: j.error, trace: j.trace,
  startedAt: j.startedAt?.toISOString(), finishedAt: j.finishedAt?.toISOString(),
  flowId: j.flowId, flowVersion: j.flowVersion,
  projectId: j.projectId,
  correlationId: j.correlationId,
  createdAt: j.createdAt.toISOString(),
});

/** Webhooks hear how a job ended, never what it read or wrote. */
async function told(event: 'job.completed' | 'job.failed', job: { id: string; flowId: string | null; projectId: string }, state: string, statusCode: string) {
  try {
    const p = await prisma.project.findUnique({ where: { id: job.projectId }, select: { workspaceId: true } });
    if (p?.workspaceId) dispatch(event, { jobId: job.id, flowId: job.flowId, state, statusCode }, { workspaceId: p.workspaceId });
  } catch (e: any) { console.error('[webhook]', event, job.id, e?.message || e); }
}

// Async runner — fires off Integration Flow execution in the background.
// Engine integration is stubbed; in production this would be a queue worker.
async function runAsync(jobId: string) {
  const job = await prisma.job.findUnique({ where: { id: jobId }, include: { flow: true } });
  if (!job || job.state !== 'WAITING') return;

  await prisma.job.update({
    where: { id: jobId },
    data: { state: 'RUNNING', startedAt: new Date() },
  });

  try {
    if (!job.flow) throw new Error('Flow missing');
    const resp = await axios.post(
      `${env.engineHubUrl}/api/v1/execute`,
      {
        rule: { type: 'WORKFLOW', engine: 'flow', definition: engineSteps(job.flow.graph) },
        input: job.input,
        context: { flow_id: job.flowId, version: job.flowVersion, correlation_id: job.correlationId },
      },
      { timeout: 1000 * 60 * 30 }, // 30 min for integration flows
    );
    await prisma.job.update({
      where: { id: jobId },
      data: {
        state: 'COMPLETED', statusCode: 'JOB_SUCCESS',
        output: resp.data.output ?? resp.data,
        finishedAt: new Date(),
      },
    });
    void told('job.completed', job, 'COMPLETED', 'JOB_SUCCESS');
  } catch (e: any) {
    const msg = e?.response?.data?.message || e?.message || 'Job failed';
    const code = msg.includes('timeout') ? 'JOB_TIMEOUT'
      : msg.includes('validation') ? 'JOB_VALIDATION_ERROR'
      : 'JOB_ERROR';
    await prisma.job.update({
      where: { id: jobId },
      data: {
        state: 'ERROR', statusCode: code, error: msg,
        finishedAt: new Date(),
      },
    });
    void told('job.failed', job, 'ERROR', code);
  }
}

export async function start(
  flowId: string,
  version: number | undefined,
  input: any,
  correlationId: string | undefined,
  user: AuthUser,
) {
  const flow = await prisma.flow.findUnique({ where: { id: flowId } });
  if (!flow) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', flowId, user);   // an integration flow reads and writes other systems: integration people run it
  if (flow.kind !== 'INTEGRATION') throw new ValidationError('Only Integration Flows support async Jobs');

  const job = await prisma.job.create({
    data: {
      projectId: flow.projectId,
      flowId, flowVersion: version || flow.version,
      input: input || {},
      correlationId,
      state: 'WAITING',
    },
  });

  // Fire-and-forget background execution
  setImmediate(() => runAsync(job.id).catch(console.error));

  return fmt(job);
}

export async function get(id: string, user: AuthUser) {
  const j = await prisma.job.findUnique({ where: { id } });
  if (!j) throw new NotFoundError('Job');
  await assertProjectAccess(j.projectId, user);
  if (j.flowId) await assertViewItem('flow', j.flowId, user);   // a job holds what its flow read and wrote
  return fmt(j);
}

export async function list(projectId: string, user: AuthUser, state?: string) {
  const p = await assertProjectAccess(projectId, user);
  const where: any = { projectId };
  if (state) where.state = state.toUpperCase();
  // the flows the person may see are asked in the query, so that the newest 100 are the newest of theirs
  const hidden = await hiddenIn('flow', [p.id], user);
  if (hidden.length) where.OR = [{ flowId: null }, { flowId: { notIn: hidden } }];
  const rows = await prisma.job.findMany({
    where, orderBy: { createdAt: 'desc' }, take: 100,
  });
  return rows.map(fmt);
}

export async function cancel(id: string, user: AuthUser) {
  const j = await prisma.job.findUnique({ where: { id } });
  if (!j) throw new NotFoundError('Job');
  if (j.flowId && await prisma.flow.findUnique({ where: { id: j.flowId }, select: { id: true } })) await assertEditItem('decision_flow', j.flowId, user);
  else await assertRight(j.projectId, user, 'integration', 'edit', { alone: 'write' });
  if (j.state !== 'WAITING' && j.state !== 'RUNNING') {
    throw new ValidationError(`Cannot cancel job in state ${j.state}`);
  }
  return fmt(await prisma.job.update({
    where: { id },
    data: {
      state: 'CANCELLED', statusCode: 'JOB_USER_CANCELED',
      finishedAt: new Date(),
    },
  }));
}

export async function cancelAllInSpace(projectId: string, user: AuthUser) {
  projectId = (await assertRight(projectId, user, 'integration', 'edit')).id;
  const result = await prisma.job.updateMany({
    where: { projectId, state: 'WAITING' },
    data: {
      state: 'CANCELLED', statusCode: 'JOB_USER_CANCELED',
      finishedAt: new Date(),
    },
  });
  return { cancelled: result.count };
}

export async function cancelAllForFlow(flowId: string, version: number | undefined, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id: flowId } });
  if (!flow) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', flowId, user);
  const where: any = { flowId, state: 'WAITING' };
  if (version) where.flowVersion = version;
  const result = await prisma.job.updateMany({
    where, data: { state: 'CANCELLED', statusCode: 'JOB_USER_CANCELED', finishedAt: new Date() },
  });
  return { cancelled: result.count };
}
