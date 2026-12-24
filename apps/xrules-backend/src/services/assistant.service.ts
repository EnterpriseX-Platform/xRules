// AI Assistant — chat endpoint that knows about the user's project context.
// Calls Anthropic by default (or OpenAI), with a system prompt that includes
// the project's rules / flows / models so the assistant can answer "what
// rule does X" or "generate a decision table for Y".
import axios from 'axios';
import { prisma } from '../config/database.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from './_access.js';
import { assertViewItem, mayViewIds, onlySeen } from './view.js';
import type { AuthUser } from '../middleware/auth.js';

interface ChatMessage { role: 'user' | 'assistant' | 'system'; content: string }

const SYSTEM_PROMPT_TEMPLATE = `You are the XRules Assistant — an expert on decision management, business rules, and the XRules platform itself.

You help users:
1. Design decision logic (decision tables, trees, scorecards, AI agents).
2. Author rule definitions in XRules' JSON format.
3. Diagnose problems with rule executions.
4. Explain XRules concepts (rules, flows, test suites, releases, environments).

Key XRules rule types:
- DECISION_TABLE: { columns: [{name, type, kind}], rules: [{inputs:[{op,value}], outputs:[{value}]}], hitPolicy: 'FIRST'|'UNIQUE'|'ALL' }
- DECISION_TREE: { root: { condition, then: TreeNode, else: TreeNode } } (recursive nodes with leaf 'output')
- SCORECARD: { attributes: [{name, bands:[{match:{eq?,lt?,...}, points}]}], thresholds:[{score, decision}] }
- FORMULA / SCRIPT: { source: '...JavaScript expression returning value...' }
- LOOKUP: { primaryKey, columns:[{name,type}], rows:[{...}] }
- AI_AGENT: { model, prompt, annotations:[{field, type, description}], explainable }

When asked to author a rule, return a SINGLE JSON definition that can be pasted into the Definition tab. Use the project's existing input/output schemas if they exist.

Project context:
{{PROJECT_CONTEXT}}

Be concise. When you produce JSON, wrap it in a fenced \`\`\`json block.`;

export async function chat(
  projectId: string,
  messages: ChatMessage[],
  user: AuthUser,
  opts: { provider?: 'anthropic' | 'openai' | 'local'; model?: string; topicId?: string } = {},
) {
  if (!projectId) throw new ValidationError('projectId required');
  await assertProjectAccess(projectId, user);
  if (!Array.isArray(messages) || messages.length === 0) throw new ValidationError('messages required');

  let ctx = await buildProjectContext(projectId, user);
  if (opts.topicId) { await assertViewItem('topic', opts.topicId, user); ctx += '\n\n' + await topicContext(opts.topicId, projectId, user); }
  const systemPrompt = SYSTEM_PROMPT_TEMPLATE.replace('{{PROJECT_CONTEXT}}', ctx);
  return complete(systemPrompt, messages, projectId, user, opts);
}

// The approved model path is the in-house OpenAI-compatible server (vLLM): LLM_BASE_URL + LLM_MODEL (+ LLM_API_KEY).
// Hosted providers stay as a fallback for installs without one.
export function llmProvider(override?: string): 'local' | 'anthropic' | 'openai' | null {
  if (override === 'local' || override === 'anthropic' || override === 'openai') return override;
  if (process.env.LLM_BASE_URL) return 'local';
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.OPENAI_API_KEY) return 'openai';
  return null;
}

async function complete(system: string, messages: ChatMessage[], projectId: string, user: AuthUser, opts: { provider?: string; model?: string; use?: string } = {}) {
  const ai = await import('./ai-models.service.js');
  const cfg = await ai.resolve(await ai.workspaceOfProject(projectId), (opts.use || 'assistant') as any);
  if (!cfg) throw new ForbiddenError('No AI model connected');
  // hosted Anthropic keeps the assistant's tool use (list/get/execute rules)
  if (cfg.provider === 'anthropic' && (!opts.use || opts.use === 'assistant')) return chatAnthropic(cfg.apiKey, cfg.model, system, messages, projectId, user);
  const reply = await ai.chat(cfg, system, messages);
  return { reply, provider: cfg.provider, model: cfg.model, connection: cfg.name };
}

// ---- Gen AI tasks on a topic: explain one case, draft a decision line from a policy sentence, summarise failing tests
const TASK_SYSTEM = `You help business users (credit risk analysts) who build decisions in xRules without code.
Write plain business English. No code, no JSON unless asked. Use the names of data fields and the reason codes exactly as given. Say data field, outcome and product, never word, decision for an outcome, or topic.
Never invent numbers, codes or rules that are not in the context; say what is missing instead.

Context:
{{CTX}}`;

export async function task(
  data: { projectId: string; topicId: string; task: 'explain_case' | 'draft_rule' | 'summarise_failures'; text?: string; provider?: string; model?: string },
  user: AuthUser,
) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } });
  if (!t) throw new ValidationError('Product not found');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  let ctx = await topicContext(t.id, t.projectId, user);
  let ask = ''; const left = new Set<string>();
  if (data.task === 'explain_case') {
    const q = String(data.text || '').trim();
    if (!q) throw new ValidationError('Type the case name, for example New12');
    const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: t.id }, select: { id: true, name: true, input: true, lastResult: true, source: true } });
    const c = cases.find(x => x.name.toLowerCase() === q.toLowerCase()) || cases.find(x => x.name.toLowerCase().includes(q.toLowerCase()));
    if (!c) throw new ValidationError(`No case named '${q}' in this product`);
    if ((await import('../platform/decision-cases.js')).fromDecision(c)) throw new ValidationError('This case holds a recorded decision, and those are not sent to the AI model');
    const { runTopic } = await import('../platform/topic-run.js'); const { rehearse } = await import('../platform/reach-out.js');
    const r = await rehearse(left, () => runTopic(t.id, c.input || {}, { run: { projectId: t.projectId, userId: user.userId } }));   // looking at a case sends nothing
    const failed = (((c.lastResult as any)?.checks) || []).filter((x: any) => !x.ok).map((x: any) => x.message);
    const steps = r.trace.map((s: any) => {
      const bits = [s.name];
      if (s.error) bits.push(`error: ${s.error}`);
      if (s.added?.length) bits.push(`raised ${s.added.join(', ')}`);
      if (s.cleared?.length) bits.push(`cleared ${s.cleared.join(', ')}`);
      if (s.decision) bits.push(`set outcome ${s.decision}`);
      const vals = s.output && typeof s.output === 'object' ? Object.entries(s.output).filter(([k, v]) => !['reasons', 'lines', '_match', 'clear', '_errors'].includes(k) && (typeof v !== 'object' || v === null)).slice(0, 12).map(([k, v]) => `${k}=${v}`) : [];
      if (vals.length) bits.push(vals.join(', '));
      return '- ' + bits.join(' · ');
    }).join('\n');
    const reasons = await prisma.reasonCode.findMany({ where: { projectId: t.projectId, code: { in: r.output.reasons || [] }, deletedAt: null }, select: { code: true, text: true } });
    ctx += `\n\nCase ${c.name}\nResult: outcome ${r.output.outcome}; top reason ${r.output.reason ?? 'none'} ${r.output.reasonText ?? ''}; all reasons ${(r.output.reasons || []).join(', ') || 'none'}\n`
      + `Reason texts: ${reasons.map(x => `${x.code} ${x.text}`).join('; ') || 'none'}\nSteps in order:\n${steps}`
      + (failed.length ? `\nDifferences from the expected result in the last test run: ${failed.join('; ')}` : '');
    ask = `Explain in plain words, for an applicant file note, why case ${c.name} got this result. Start with the outcome and the main reason in one sentence, then up to five short bullet points naming the step and the value that mattered. If the case differs from its expected result, add one line saying which field differs.`;
  } else if (data.task === 'draft_rule') {
    const policy = String(data.text || '').trim();
    if (!policy) throw new ValidationError('Type the policy sentence');
    ask = `Policy sentence: "${policy}"\n\nDraft the rule lines a business user would add to this product. Reply in three parts:\n1. Step: which existing step it belongs in.\n2. Lines: one line per rule as "If <data field> <is|is at least|is below|contains> <value> [and ...] then <action>", where action is "raise <reason code>", "clear <reason code>" or "<data field> = <formula>". Use existing data fields and reason codes; if one does not exist yet, list it under "New data" or "New reason codes" with a one-line meaning.\n3. Cases: two or three test cases (input values and expected outcome) that prove the lines.`;
  } else if (data.task === 'summarise_failures') {
    ask = `Summarise the last test run of this product for the risk team: one sentence with the pass count, then group the failing cases by the field that differs and the likely cause (for example the same step or reason code), largest group first, with the case names. End with the two changes that would fix the most cases. Only use the run results given.`;
  } else throw new ValidationError('Unknown task');
  const system = TASK_SYSTEM.replace('{{CTX}}', ctx);
  const out = await complete(system, [{ role: 'user', content: ask }], t.projectId, user, { use: data.task });
  return { ...out, task: data.task, ...(left.size && { notPerformed: [...left] }) };
}

/** Steps, decisions (with their lines in short form), reason codes and the last test run of a topic. */
async function topicContext(topicId: string, projectId: string, user: AuthUser): Promise<string> {
  const t = await prisma.topic.findFirst({ where: { id: topicId, projectId, deletedAt: null } });
  if (!t) return '';
  const rules = await prisma.rule.findMany({ where: { topicId, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, type: true, definition: true } });
  const may = await mayViewIds('rule', rules.map(r => r.id), user);           // a step of another area goes in by name only
  const stages: any[] = Array.isArray(t.stages) ? (t.stages as any[]) : [];
  const byId = new Map(rules.map(r => [r.id, r]));
  const lines: string[] = [`Product: ${t.name}${t.goal ? ` (goal: ${t.goal})` : ''}`];
  const shown = new Set<string>();
  const describe = (r: any) => { shown.add(r.id); return `  - ${r.name} [${String(r.type).toLowerCase()}]: ${may(r.id) ? shortDefinition(r.definition).slice(0, 2000) : 'not shown to this user'}`; };
  for (const s of stages) {
    lines.push(`Step ${s.name}:`);
    for (const id of s.items || []) { const r = byId.get(String(id)); if (r) lines.push(describe(r)); }
  }
  const rest = rules.filter(r => !shown.has(r.id));
  if (rest.length) { lines.push('Not in a step:'); rest.forEach(r => lines.push(describe(r))); }
  const reasons = await prisma.reasonCode.findMany({ where: { projectId, deletedAt: null }, select: { code: true, text: true, outcome: true }, orderBy: { priority: 'asc' }, take: 120 });
  if (reasons.length) lines.push('Reason codes: ' + reasons.map(r => `${r.code} ${r.text} (${r.outcome})`).join('; '));
  const run = await prisma.auditLog.findFirst({ where: { action: 'topic.cases.run', resourceId: topicId }, orderBy: { createdAt: 'desc' } });
  const d: any = run?.details;
  if (d) {
    lines.push(`Last test run ${d.finishedAt || run!.createdAt}: ${d.passed} of ${d.total} cases pass.`);
    if (d.fields) lines.push('Fields matched: ' + Object.entries(d.fields).map(([k, v]: any) => `${k} ${v[0]}/${v[1]}`).join(', '));
    const fails = (d.results || []).filter((x: any) => !x.pass).slice(0, 40);
    if (fails.length) lines.push('Failing cases:\n' + fails.map((x: any) => `  - ${x.name}: ${(x.checks || []).join('; ').slice(0, 300)}`).join('\n'));
  }
  return lines.join('\n');
}

function shortDefinition(def: any): string {
  if (!def || typeof def !== 'object') return '';
  if (Array.isArray(def.rules)) {
    const cols: any[] = Array.isArray(def.inputs) ? def.inputs : def.columns || [];
    const outCols: any[] = Array.isArray(def.outputs) ? def.outputs : [];
    return def.rules.slice(0, 30).map((row: any, i: number) => {
      const cell = (c: any) => (typeof c === 'string' ? c : c?.value !== undefined ? `${c.op || '='} ${c.value}` : '');
      const ins = (row.inputs || []).map((c: any, j: number) => { const v = cell(c).trim(); return v && v !== '-' ? `${cols[j]?.label || cols[j]?.name || 'col' + j} ${v}` : null; }).filter(Boolean).join(' and ');
      const acts: string[] = [];
      (row.outputs || []).forEach((v: any, j: number) => { if (v !== '' && v !== null && v !== undefined && v !== '-') acts.push(`${outCols[j]?.label || outCols[j]?.name || 'out' + j} = ${typeof v === 'object' ? JSON.stringify(v) : v}`); });
      if (row.reasons?.length) acts.push(`raise ${row.reasons.join(', ')}`);
      if (row.clear?.length) acts.push(`clear ${row.clear.join(', ')}`);
      if (row.setDecision) acts.push(`outcome ${row.setDecision}`);
      return `line ${i + 1}: if ${ins || 'always'} then ${acts.join('; ') || 'nothing'}${row.validFrom ? `, valid from ${row.validFrom}` : ''}${row.validTo ? `${row.validFrom ? '' : ', valid'} until ${row.validTo}` : ''}`;
    }).join(' | ');
  }
  if (Array.isArray(def.lines)) return def.lines.slice(0, 40).map((l: any) => `${l.name ?? ''} = ${String(l.expr ?? l.formula ?? '').slice(0, 160)}`).join(' | ');
  if (typeof def.source === 'string') return def.source;
  return JSON.stringify(def).slice(0, 700);
}

/** The rules and flows of the project this person may view. */
async function buildProjectContext(projectId: string, user: AuthUser): Promise<string> {
  const [project, allRules, allFlows] = await Promise.all([
    prisma.project.findUnique({ where: { id: projectId }, select: { name: true, slug: true } }),
    prisma.rule.findMany({
      where: { projectId },
      select: { id: true, projectId: true, name: true, slug: true, alias: true, type: true, status: true, version: true, inputSchema: true, outputSchema: true },
      take: 200,
    }),
    prisma.flow.findMany({
      where: { projectId },
      select: { id: true, projectId: true, name: true, slug: true, kind: true },
      take: 50,
    }),
  ]);
  if (!project) return '(project not found)';
  const rules = await onlySeen('rule', allRules, user), flows = await onlySeen('flow', allFlows, user);

  const lines: string[] = [`Project: ${project.name} (${project.slug})`];
  if (rules.length > 0) {
    lines.push(`\nRules (${rules.length}):`);
    for (const r of rules.slice(0, 50)) {
      const sch = r.inputSchema ? ' [has schemas]' : '';
      lines.push(`  - ${r.name} (${r.slug}) [${r.type}, v${r.version}, ${r.status}]${sch}`);
    }
    if (rules.length > 50) lines.push(`  ... and ${rules.length - 50} more`);
  }
  if (flows.length > 0) {
    lines.push(`\nFlows (${flows.length}):`);
    for (const f of flows.slice(0, 20)) {
      lines.push(`  - ${f.name} (${f.slug}) [${f.kind}]`);
    }
  }
  return lines.join('\n');
}

// Tools the assistant can call on the user's behalf.
const ANTHROPIC_TOOLS = [
  {
    name: 'list_rules',
    description: 'List all rules in the current project. Returns name, slug, type, status, version.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_rule',
    description: 'Fetch a single rule by slug or id, including its definition and schemas. Use when the user asks "what does rule X do" or before generating a similar rule.',
    input_schema: {
      type: 'object',
      required: ['slug'],
      properties: { slug: { type: 'string', description: 'Rule slug or id' } },
    },
  },
  {
    name: 'execute_rule',
    description: 'Execute a rule with the given input and return the output. Use when the user asks "run X with these inputs" or to demo a rule.',
    input_schema: {
      type: 'object',
      required: ['slug', 'input'],
      properties: {
        slug: { type: 'string', description: 'Rule slug or id' },
        input: { type: 'object', description: 'Input JSON matching the rule input schema' },
      },
    },
  },
] as const;

async function runTool(name: string, args: any, projectId: string, user: AuthUser): Promise<any> {
  switch (name) {
    case 'list_rules': {
      const rules = await prisma.rule.findMany({
        where: { projectId },
        select: { id: true, projectId: true, name: true, slug: true, alias: true, type: true, status: true, version: true },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      });
      return (await onlySeen('rule', rules, user)).map(({ projectId: _p, ...r }) => ({ ...r, type: r.type.toLowerCase(), status: r.status.toLowerCase() }));
    }
    case 'get_rule': {
      const ref = String(args?.slug || '');
      const looksLikeId = /^[a-z0-9]{20,30}$/i.test(ref);
      const rule = looksLikeId
        ? await prisma.rule.findFirst({ where: { id: ref, projectId } })
        : await prisma.rule.findFirst({ where: { OR: [{ slug: ref }, { alias: ref }], projectId } });
      if (!rule || !(await mayViewIds('rule', [rule.id], user))(rule.id)) return { error: `Rule '${ref}' not found in project` };
      return {
        id: rule.id, name: rule.name, slug: rule.slug, alias: rule.alias,
        type: rule.type.toLowerCase(), status: rule.status.toLowerCase(), version: rule.version,
        description: rule.description,
        inputSchema: rule.inputSchema, outputSchema: rule.outputSchema,
        definition: rule.definition,
      };
    }
    case 'execute_rule': {
      const ref = String(args?.slug || '');
      const { executeRule } = await import('./execute.service.js');
      try {
        const result = await executeRule(ref, args?.input || {}, {}, user);
        return { success: true, output: (result as any).output, duration_ms: (result as any).duration };
      } catch (e: any) {
        return { success: false, error: String(e?.message || e) };
      }
    }
  }
  return { error: `Unknown tool: ${name}` };
}

async function chatAnthropic(apiKey: string, model: string, system: string, messages: ChatMessage[], projectId?: string, user?: AuthUser) {
  // Anthropic format: messages with alternating user/assistant; system separate.
  let workingMessages: any[] = messages.filter(m => m.role !== 'system').map(m => ({
    role: m.role,
    content: m.content,
  }));

  const enableTools = !!projectId && !!user;
  // Tool-use loop. Anthropic returns tool_use blocks; we run them and feed
  // results back as tool_result content. Loop up to 4 turns to avoid runaway.
  const trace: Array<{ tool: string; input: any; output: any }> = [];
  for (let turn = 0; turn < 4; turn++) {
    const body: any = { model, max_tokens: 2048, system, messages: workingMessages };
    if (enableTools) body.tools = ANTHROPIC_TOOLS;

    const resp = await axios.post(
      'https://api.anthropic.com/v1/messages',
      body,
      {
        headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        timeout: 60_000,
      },
    );
    const content = resp.data?.content || [];
    const stopReason = resp.data?.stop_reason;

    if (stopReason !== 'tool_use') {
      const text = content.find((c: any) => c.type === 'text')?.text || '';
      return { reply: text, provider: 'anthropic', model, trace };
    }

    // Append assistant turn (with tool_use) and run each tool
    workingMessages.push({ role: 'assistant', content });
    const toolResults: any[] = [];
    for (const block of content) {
      if (block.type !== 'tool_use') continue;
      const out = await runTool(block.name, block.input, projectId!, user!);
      trace.push({ tool: block.name, input: block.input, output: out });
      toolResults.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: JSON.stringify(out).slice(0, 8000), // cap size
      });
    }
    workingMessages.push({ role: 'user', content: toolResults });
  }
  return { reply: '(stopped after 4 tool-use turns)', provider: 'anthropic', model, trace };
}

