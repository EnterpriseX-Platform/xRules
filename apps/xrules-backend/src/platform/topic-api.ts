// A topic as a REST decision API: one POST operation whose flow is API input → topic → API response.
// Request and response schemas come from the topic's own test cases (their inputs, and the answer of a run),
// so the OpenAPI document shows the real fields the topic reads and returns.
import { prisma } from '../config/database.js';
import { NotFoundError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import * as specs from '../services/apispecs.service.js';
import { invalidateArtifacts, runArtifact } from './runner.js';
import { runTopic } from './topic-run.js';

const OP_PATH = '/decide';

const DESCRIBED: Record<string, string> = {
  outcome: 'Final decision (the outcome of the top reason, or the decision a step set)',
  decisionResult: 'Code sent out for the final decision',
  reasons: 'Every reason code raised, in the order raised',
  reason: 'Top reason code (lowest priority number)',
  reasonText: 'Text of the top reason',
};

/** JSON Schema for one value, merged over many samples. */
function schemaOf(samples: any[]): any {
  const vals = samples.filter(v => v !== undefined);
  const nullable = vals.some(v => v === null);
  const xs = vals.filter(v => v !== null);
  if (!xs.length) return {};
  const kinds = new Set(xs.map(v => (Array.isArray(v) ? 'array' : typeof v)));
  let s: any;
  if (kinds.size > 1) s = kinds.has('object') || kinds.has('array') ? {} : kinds.has('string') ? { type: 'string' } : { type: 'number' };
  else {
    const k = [...kinds][0];
    if (k === 'number') s = { type: xs.every(v => Number.isInteger(v)) ? 'integer' : 'number', example: xs[0], 'x-range': [Math.min(...xs), Math.max(...xs)] };
    else if (k === 'string') { const d = Array.from(new Set(xs)); s = { type: 'string', example: xs[0], ...(d.length <= 30 ? { 'x-values': d } : {}) }; }
    else if (k === 'boolean') s = { type: 'boolean' };
    else if (k === 'array') s = { type: 'array', items: schemaOf(xs.flat()) };
    else s = objectSchema(xs);
  }
  if (s.type === 'integer' && kinds.size === 1 && xs.some(v => !Number.isInteger(v))) s.type = 'number';
  return nullable && s.type ? { ...s, nullable: true } : s;
}
function objectSchema(objs: any[], requireAll = false): any {
  const keys = Array.from(new Set(objs.flatMap(o => Object.keys(o || {})))).filter(k => !k.startsWith('_'));
  const properties: any = {};
  for (const k of keys) properties[k] = { ...schemaOf(objs.map(o => o?.[k])), ...(DESCRIBED[k] ? { description: DESCRIBED[k] } : {}) };
  const required = requireAll ? keys.filter(k => objs.every(o => o && k in o)) : [];
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: true };
}

const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

async function findExisting(projectId: string, topicId: string) {
  const ops = await prisma.apiOperation.findMany({ where: { spec: { projectId } }, include: { flow: true, spec: true } });
  return ops.find(o => ((o.flow?.graph as any)?.nodes || []).some((n: any) => n.type === 'topicCall' && n.data?.topicId === topicId));
}

/** Create (or refresh) the decision API for a topic, publish it when allowed, and check one case through it. */
export async function exposeTopic(topicId: string, body: { basePath?: string; name?: string; publish?: boolean }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user, 'write');

  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, orderBy: { createdAt: 'asc' } });
  const inputs = cases.map(c => c.input as any).filter(x => x && typeof x === 'object');
  const sample = inputs.slice(0, 25);
  const answers = [] as any[];
  for (const i of sample) answers.push((await runTopic(topicId, i)).output);
  const requestSchema = { ...objectSchema(inputs, true), title: `${t.name} request` };
  const responseSchema = { ...objectSchema(answers.length ? answers : [{ outcome: 'Approve', decisionResult: 'A', reasons: [], reason: null, reasonText: null }], true), title: `${t.name} decision` };

  const graph = { nodes: [
    { id: 'in', type: 'apiInput', position: { x: 40, y: 60 }, data: { label: `POST ${OP_PATH}` } },
    { id: 'topic', type: 'topicCall', position: { x: 340, y: 60 }, data: { label: t.name, topicId: t.id, outputAs: 'decision' } },
    { id: 'out', type: 'apiResponse', position: { x: 640, y: 60 }, data: { label: 'API Response', status: 200, from: 'decision' } }],
    edges: [{ id: 'e1', source: 'in', target: 'topic' }, { id: 'e2', source: 'topic', target: 'out' }] };

  let existing = await findExisting(t.projectId, topicId);
  let specId: string; let opId: string;
  if (existing) {
    specId = existing.specId; opId = existing.id;
    await specs.updateOperation(opId, { requestSchema, responseSchema, summary: `Decide ${t.name}` }, user);
    await prisma.flow.update({ where: { id: existing.flowId }, data: { graph: graph as any } });
  } else {
    const base = generateSlug(body.basePath || t.name) || 'decision';
    let basePath = base; let n = 1;
    while (await prisma.apiSpec.findFirst({ where: { basePath, version: 1, project: { workspaceId: (await prisma.project.findUnique({ where: { id: t.projectId } }))!.workspaceId } } })) basePath = `${base}-${++n}`;
    const s = await specs.create({ projectId: t.projectId, name: body.name || `${t.name} decision API`, basePath, version: 1, description: `Runs the topic "${t.name}" on the applicant data and returns the decision.` }, user);
    specId = s.id;
    const op = await specs.addOperation(specId, { method: 'POST', path: OP_PATH, summary: `Decide ${t.name}`, requestSchema, responseSchema }, user);
    opId = op.id;
    await prisma.flow.update({ where: { id: op.flowId }, data: { graph: graph as any, name: `${t.name} API`, kind: 'API' } });
  }
  invalidateArtifacts();

  // one case through the operation flow vs the topic run directly
  let check: any = null;
  if (inputs.length) {
    const c = cases.find(x => x.input === inputs[0])!;
    const op = await prisma.apiOperation.findUnique({ where: { id: opId } });
    const viaApi = await runArtifact(t.projectId, op!.flowId, { params: {}, query: {}, body: inputs[0] }, { draft: true });
    const apiBody = viaApi.output?.__apiResponse ? viaApi.output.body : viaApi.output;
    const direct = answers[0];
    const exp: any = c.expected || {};
    const expectedKeys = Object.keys(exp);
    const mismatches = expectedKeys.filter(k => String(apiBody?.[k]) !== String(exp[k]));
    check = { case: c.name, same: same(apiBody, direct), ms: viaApi.ms, error: viaApi.error, expectedChecked: expectedKeys.length, expectedMismatches: mismatches, response: apiBody };
  }

  let published = false; let publishError: string | undefined;
  if (body.publish !== false) {
    try { await specs.publish(specId, user, `Decision API for topic ${t.name}`); published = true; }
    catch (e: any) { publishError = e?.message || String(e); }
  }
  const { invalidateRoutes } = await import('../routes/gateway.routes.js');
  invalidateRoutes();
  const spec = await specs.get(specId, user);
  return { spec, operationId: opId, published, publishError, check,
    apiUrl: `${spec.url}${OP_PATH}`, openapiUrl: `/platform/specs/${specId}/openapi.json` };
}
