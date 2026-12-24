// A topic as a REST decision API: one POST operation whose flow is API input → topic → API response.
// Request and response schemas come from the topic's own test cases (their inputs, and the answer of a run),
// so the OpenAPI document shows the real fields the topic reads and returns.
import { publicOrigin } from '../utils/public-url.js';
import { prisma } from '../config/database.js';
import { keepChoice } from '../utils/body-shape.js';
import { NotFoundError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import * as specs from '../services/apispecs.service.js';
import { invalidateArtifacts, runArtifact } from './runner.js';
import { runTopic } from './topic-run.js';
import { withoutDecisions } from './decision-cases.js';


const DESCRIBED: Record<string, string> = {
  outcome: 'Final outcome (of the top reason, or the one a step set)',
  decisionResult: 'Code sent out for the final outcome',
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
  // a word that is a number in one answer and text in another: any value, the description says which kinds were seen
  if (kinds.size > 1) s = { description: `One of: ${[...kinds].join(', ')}` };
  else {
    const k = [...kinds][0];
    if (k === 'number') s = { type: 'number', example: xs[0], 'x-range': [Math.min(...xs), Math.max(...xs)] };
    else if (k === 'string' && xs.every(v => /^-?\d+(\.\d+)?$/.test(String(v).trim()))) {
      // test cases imported from a sheet keep numbers as text; the decision reads both, so the contract takes both
      const ns = xs.map(Number);
      s = { anyOf: [{ type: 'number' }, { type: 'string', pattern: '^-?\\d+(\\.\\d+)?$' }, ...(nullable ? [{ type: 'null' }] : [])], example: ns[0], 'x-range': [Math.min(...ns), Math.max(...ns)] };
    }
    else if (k === 'string') { const d = Array.from(new Set(xs)); s = { type: 'string', example: xs[0], ...(d.length <= 30 ? { 'x-values': d } : {}) }; }
    else if (k === 'boolean') s = { type: 'boolean' };
    else if (k === 'array') s = { type: 'array', items: schemaOf(xs.flat()) };
    else s = objectSchema(xs);
  }
  return nullable && s.type ? { ...s, nullable: true } : s;   // no type (any value) already takes null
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
  const ops = await prisma.apiOperation.findMany({ where: { spec: { projectId } }, include: { flow: true, spec: true }, orderBy: { spec: { version: 'desc' } } });
  return ops.find(o => ((o.flow?.graph as any)?.nodes || []).some((n: any) => n.type === 'topicCall' && n.data?.topicId === topicId));
}

/** Request and response schemas of a topic, from its test cases and their answers. */
export async function schemasFor(t: { id: string; name: string }) {
  const topicId = t.id;
  const cases = withoutDecisions(await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, orderBy: { createdAt: 'asc' } }));   // an example in the schema of an API is read by every caller
  const inputs = cases.map(c => c.input as any).filter(x => x && typeof x === 'object');
  const sample = inputs.slice(0, 200);   // every case's answer shapes the response schema
  const answers = [] as any[];
  for (const i of sample) answers.push((await runTopic(topicId, i)).output);
  const requestSchema = { ...objectSchema(inputs, true), title: `${t.name} request` };
  // only the decision fields are promised on every answer: other words appear when their step sets them (an experiment arm, a step that did not run)
  const resp = objectSchema(answers.length ? answers : [{ outcome: 'Approve', decisionResult: 'A', reasons: [], reason: null, reasonText: null }]);
  const responseSchema = { ...resp, required: Object.keys(DESCRIBED).filter(k => k in resp.properties), title: `${t.name} decision` };
  return { cases, inputs, answers, requestSchema, responseSchema };
}

/** Create (or refresh) the decision API for a topic, publish it when allowed, and check one case through it. */
export async function exposeTopic(topicId: string, body: { basePath?: string; name?: string; version?: number; operationPath?: string; publish?: boolean; mode?: 'gateway' | 'own' }, user: AuthUser) {
  // by default a product joins the common decision gateway; mode "own" (or an own address) gives it a flow of its own
  if (body.mode !== 'own' && !body.basePath && !body.operationPath && body.version === undefined) return (await import('./gateway-flow.js')).addToGateway(topicId, { publish: body.publish }, user);
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!t) throw new NotFoundError('Product');
  await assertEdit(t.projectId, user, 'integration');
  // what the user typed is checked as typed (lowercase, a-z 0-9 dashes); without it the topic name gives the default
  const OP_PATH = specs.checkOpPath(body.operationPath ? String(body.operationPath) : 'decide');
  const basePath = body.basePath ? specs.checkBasePath(String(body.basePath).trim()) : undefined;
  const version = body.version !== undefined ? Number(body.version) : undefined;

  const { cases, inputs, answers, requestSchema, responseSchema } = await schemasFor(t);

  // one row, evenly spaced, right port → left port
  const steps = Array.isArray(t.stages) ? (t.stages as any[]).length : undefined;
  const graph = { nodes: [
    { id: 'in', type: 'apiInput', position: { x: 40, y: 80 }, data: { label: `POST ${OP_PATH}`, api: body.name || `${t.name} decision API` } },
    { id: 'topic', type: 'topicCall', position: { x: 300, y: 80 }, data: { label: t.product || t.name, topicId: t.id, outputAs: 'decision', ...(steps != null ? { steps } : {}) } },
    { id: 'out', type: 'apiResponse', position: { x: 560, y: 80 }, data: { label: 'Decision', status: 200, from: 'decision' } }],
    edges: [{ id: 'e1', source: 'in', target: 'topic', sourceHandle: 'r', targetHandle: 'l' }, { id: 'e2', source: 'topic', target: 'out', sourceHandle: 'r', targetHandle: 'l' }] };

  const existing = await findExisting(t.projectId, topicId);
  let specId: string; let opId: string; let newVersionOf: string | undefined;
  if (existing) {
    specId = existing.specId; opId = existing.id;
    const live = existing.spec.status === 'PUBLISHED';
    // a live API keeps its address and stays live; its schemas follow the topic's answers again
    const request = keepChoice(requestSchema, existing.requestSchema);
    if (live) await prisma.apiOperation.update({ where: { id: opId }, data: { requestSchema: request as any, responseSchema: responseSchema as any } });
    else {
      await specs.updateOperation(opId, { requestSchema: request, responseSchema, summary: `Decide ${t.name}` }, user);
      await prisma.flow.update({ where: { id: existing.flowId }, data: { graph: graph as any } });
    }
    // a changed name / address: in place while draft, a new version beside a live API
    if (body.name || basePath || version !== undefined || body.operationPath) {
      const u: any = await specs.update(specId, { ...(body.name ? { name: body.name } : {}), ...(basePath ? { basePath } : {}), ...(version !== undefined ? { version } : {}), ...(body.operationPath ? { operationPath: OP_PATH, operationId: opId } : {}) }, user);
      if (u.newVersionOf) { newVersionOf = specId; specId = u.id; opId = u.operations.find((o: any) => o.method === 'POST' && o.path === OP_PATH)?.id || u.operations[0].id; }
    }
  } else {
    const ws = (await prisma.project.findUnique({ where: { id: t.projectId } }))!.workspaceId;
    let bp = basePath;
    if (!bp) { const base = generateSlug(t.name) || 'decision'; bp = base; let n = 1; while (await prisma.apiSpec.findFirst({ where: { basePath: bp, version: version || 1, workspaceId: ws } })) bp = `${base}-${++n}`; }
    const s = await specs.create({ projectId: t.projectId, name: body.name || `${t.name} decision API`, basePath: bp, version: version || 1, description: `Runs the product "${t.name}" on the applicant data and returns the decision.` }, user);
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
  if (body.publish !== false && !newVersionOf && !(existing && existing.spec.status === 'PUBLISHED' && specId === existing.specId)) {
    try { await specs.publish(specId, user, `Decision API of the product ${t.name}`); published = true; }
    catch (e: any) { publishError = e?.message || String(e); }
  }
  const { invalidateRoutes } = await import('../routes/gateway.routes.js');
  invalidateRoutes();
  const spec = await specs.get(specId, user);
  return { spec, operationId: opId, published: published || spec.status === 'published', publishError, check, newVersionOf,
    apiUrl: `${publicOrigin()}${spec.url}`, openapiUrl: `/platform/specs/${specId}/openapi.json` };
}
