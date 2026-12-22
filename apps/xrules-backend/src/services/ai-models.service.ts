// Organization settings › AI models: model server connections and which one each AI use calls.
// Kept in workspace.settings.aiModels; API keys stored encrypted (same AES-GCM as Connections) and never sent back.
// Environment variables (LLM_BASE_URL / LLM_MODEL / LLM_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY) stay as a fallback.
import crypto from 'node:crypto';
import axios from 'axios';
import { prisma } from '../config/database.js';
import { ValidationError } from '../utils/errors.js';
import { assertOutbound, safeAgents } from '../utils/safe-fetch.js';
import { encrypt, decrypt } from './connections.service.js';

export const USES = ['assistant', 'explain_case', 'draft_rule', 'summarise_failures', 'ai_rules'] as const;
export type AiUse = typeof USES[number];
export const PROVIDERS = ['openai_compatible', 'anthropic', 'azure_openai'] as const;
type Provider = typeof PROVIDERS[number];
type Stored = { id: string; name: string; provider: Provider; baseUrl: string; model: string; apiVersion?: string; timeoutMs: number; maxTokens: number; keyEnc?: string | null; keyLast4?: string | null; updatedAt?: string; updatedBy?: string };
export type ModelConfig = { source: 'settings' | 'environment'; id?: string; name: string; provider: Provider; baseUrl: string; model: string; apiVersion?: string; apiKey: string; timeoutMs: number; maxTokens: number };

async function load(workspaceId: string) {
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const a = ((w?.settings as any) || {}).aiModels || {};
  return { settings: (w?.settings as any) || {}, connections: (a.connections || []) as Stored[], defaults: (a.defaults || {}) as Record<string, string> };
}

const view = (c: Stored) => ({ id: c.id, name: c.name, provider: c.provider, baseUrl: c.baseUrl, model: c.model, apiVersion: c.apiVersion || '', timeoutMs: c.timeoutMs, maxTokens: c.maxTokens,
  key: c.keyEnc ? `set · ${c.keyLast4 || '****'}` : 'not set', updatedAt: c.updatedAt || null, updatedBy: c.updatedBy || null });

function envFallback(): Omit<ModelConfig, 'apiKey'> & { keySet: boolean } | null {
  if (process.env.LLM_BASE_URL) return { source: 'environment', name: 'Environment (model server)', provider: 'openai_compatible', baseUrl: process.env.LLM_BASE_URL, model: process.env.LLM_MODEL || 'default', timeoutMs: 90000, maxTokens: 1500, keySet: !!process.env.LLM_API_KEY };
  if (process.env.ANTHROPIC_API_KEY) return { source: 'environment', name: 'Environment (Anthropic)', provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-4-5', timeoutMs: 60000, maxTokens: 1500, keySet: true };
  if (process.env.OPENAI_API_KEY) return { source: 'environment', name: 'Environment (OpenAI)', provider: 'openai_compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', timeoutMs: 60000, maxTokens: 1500, keySet: true };
  return null;
}

export async function get(workspaceId: string) {
  const { connections, defaults } = await load(workspaceId);
  const env = envFallback();
  return { connections: connections.map(view), defaults, uses: USES, providers: PROVIDERS, fallback: env ? { name: env.name, model: env.model, baseUrl: env.baseUrl } : null };
}

function clean(c: any, prev?: Stored): Stored {
  const name = String(c?.name || '').trim(); if (!name) throw new ValidationError('Each connection needs a name');
  const provider = String(c?.provider || 'openai_compatible') as Provider; if (!PROVIDERS.includes(provider)) throw new ValidationError(`Unknown provider ${provider}`);
  const baseUrl = String(c?.baseUrl || '').trim().replace(/\/$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) throw new ValidationError(`${name}: base URL must start with http:// or https://`);
  const model = String(c?.model || '').trim(); if (!model) throw new ValidationError(`${name}: model name is required`);
  const timeoutMs = Math.min(Math.max(Number(c?.timeoutMs) || 60000, 1000), 300000);
  const maxTokens = Math.min(Math.max(Math.round(Number(c?.maxTokens) || 1500), 16), 32000);
  return { id: prev?.id || String(c?.id || '') || 'ai' + crypto.randomBytes(6).toString('hex'), name, provider, baseUrl, model, apiVersion: String(c?.apiVersion || '').trim() || undefined, timeoutMs, maxTokens, keyEnc: prev?.keyEnc ?? null, keyLast4: prev?.keyLast4 ?? null };
}

/** Save the whole list. A connection's key changes only when apiKey is sent (or clearKey); the audit names fields, never the key. */
export async function save(workspaceId: string, userId: string, email: string, body: { connections?: any[]; defaults?: Record<string, string> }) {
  const cur = await load(workspaceId);
  const changes: any[] = []; const next: Stored[] = [];
  for (const c of body.connections || []) {
    const prev = cur.connections.find(p => p.id === c?.id);
    const n = clean(c, prev);
    if (typeof c?.apiKey === 'string' && c.apiKey.trim()) { n.keyEnc = encrypt(c.apiKey.trim()); n.keyLast4 = c.apiKey.trim().slice(-4); }
    if (c?.clearKey) { n.keyEnc = null; n.keyLast4 = null; }
    const fields = ['name', 'provider', 'baseUrl', 'model', 'apiVersion', 'timeoutMs', 'maxTokens'].filter(k => !prev || (prev as any)[k] !== (n as any)[k]);
    const keyChange = !prev ? (n.keyEnc ? 'set' : null) : n.keyEnc !== prev.keyEnc ? (n.keyEnc ? 'replaced' : 'cleared') : null;
    if (!prev || fields.length || keyChange) { n.updatedAt = new Date().toISOString(); n.updatedBy = email; changes.push({ connection: n.name, action: prev ? 'edited' : 'added', fields, ...(keyChange && { apiKey: keyChange }) }); }
    else { n.updatedAt = prev.updatedAt; n.updatedBy = prev.updatedBy; }
    next.push(n);
  }
  for (const p of cur.connections) if (!next.some(n => n.id === p.id)) changes.push({ connection: p.name, action: 'removed' });
  const defaults: Record<string, string> = {};
  for (const u of USES) { const id = body.defaults?.[u]; if (id && next.some(n => n.id === id)) defaults[u] = id; }
  for (const u of USES) if ((cur.defaults[u] || '') !== (defaults[u] || '')) changes.push({ use: u, from: cur.connections.find(c => c.id === cur.defaults[u])?.name || null, to: next.find(c => c.id === defaults[u])?.name || null });
  await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { ...cur.settings, aiModels: { connections: next, defaults } } as any } });
  if (changes.length) await prisma.auditLog.create({ data: { workspaceId, userId, action: 'tenant.ai_models.update', resource: 'member', resourceId: workspaceId, details: { changes } as any } }).catch(() => {});
  return get(workspaceId);
}

/** The model a use calls: the organization's choice for that use, else its assistant choice, else the environment. */
export async function resolve(workspaceId: string | null | undefined, use: AiUse): Promise<ModelConfig | null> {
  if (workspaceId) {
    const { connections, defaults } = await load(workspaceId);
    const c = connections.find(x => x.id === defaults[use]) || connections.find(x => x.id === defaults.assistant) || (connections.length === 1 ? connections[0] : undefined);
    if (c) return { source: 'settings', id: c.id, name: c.name, provider: c.provider, baseUrl: c.baseUrl, model: c.model, apiVersion: c.apiVersion, apiKey: c.keyEnc ? decrypt(c.keyEnc) : '', timeoutMs: c.timeoutMs, maxTokens: c.maxTokens };
  }
  const env = envFallback(); if (!env) return null;
  const apiKey = env.provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY || '' : env.baseUrl.includes('api.openai.com') ? process.env.OPENAI_API_KEY || '' : process.env.LLM_API_KEY || '';
  const { keySet: _k, ...rest } = env; return { ...rest, apiKey };
}

export async function workspaceOfProject(projectId?: string | null) {
  if (!projectId) return null;
  return (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))?.workspaceId || null;
}

/** One chat call in any provider's format; returns the text. */
export async function chat(cfg: ModelConfig, system: string, messages: { role: string; content: string }[], opts: { json?: boolean; temperature?: number } = {}): Promise<string> {
  const msgs = messages.filter(m => m.role !== 'system');
  // an address from an organization's settings is checked; the operator's own model server may be named there too
  const own = { allow: [URL.canParse(process.env.LLM_BASE_URL || '') ? new URL(process.env.LLM_BASE_URL!).hostname : undefined] };
  const guard = cfg.source === 'settings' ? safeAgents(own) : {};
  if (cfg.source === 'settings') await assertOutbound(cfg.baseUrl, own);
  if (cfg.provider === 'anthropic') {
    const r = await axios.post(`${cfg.baseUrl || 'https://api.anthropic.com/v1'}/messages`, { model: cfg.model, max_tokens: cfg.maxTokens, system, messages: msgs, temperature: opts.temperature ?? 0 },
      { headers: { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }, timeout: cfg.timeoutMs, ...guard });
    return String((r.data?.content || []).find((c: any) => c.type === 'text')?.text || '').trim();
  }
  const azure = cfg.provider === 'azure_openai';
  // Azure: base URL is https://<resource>.openai.azure.com, the model name is the deployment
  const url = azure ? `${cfg.baseUrl}/openai/deployments/${encodeURIComponent(cfg.model)}/chat/completions?api-version=${encodeURIComponent(cfg.apiVersion || '2024-06-01')}` : `${cfg.baseUrl}/chat/completions`;
  const headers: any = { 'Content-Type': 'application/json', ...(cfg.apiKey && (azure ? { 'api-key': cfg.apiKey } : { Authorization: `Bearer ${cfg.apiKey}` })) };
  const r = await axios.post(url, { ...(!azure && { model: cfg.model }), messages: [{ role: 'system', content: system }, ...msgs], temperature: opts.temperature ?? 0, max_tokens: cfg.maxTokens,
    ...(opts.json && { response_format: { type: 'json_object' } }) }, { headers, timeout: cfg.timeoutMs, ...guard });
  return String(r.data?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** Test a saved connection, or the unsaved form values (key from the form, else the saved one). */
export async function test(workspaceId: string, body: any) {
  const { connections } = await load(workspaceId);
  const prev = connections.find(c => c.id === body?.id);
  const n = clean({ ...body, name: body?.name || prev?.name || 'test' }, prev);
  const apiKey = typeof body?.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : n.keyEnc ? decrypt(n.keyEnc) : '';
  const t0 = Date.now();
  try {
    const reply = await chat({ source: 'settings', name: n.name, provider: n.provider, baseUrl: n.baseUrl, model: n.model, apiVersion: n.apiVersion, apiKey, timeoutMs: Math.min(n.timeoutMs, 60000), maxTokens: 30 },
      'Reply with one short sentence.', [{ role: 'user', content: 'Say that the connection works.' }]);
    return { ok: true, ms: Date.now() - t0, reply: reply.split('\n')[0].slice(0, 200) };
  } catch (e: any) {
    const s = e?.response?.status; const m = e?.response?.data?.error?.message || e?.response?.data?.message || e?.code || e?.message;
    return { ok: false, ms: Date.now() - t0, error: `${s ? s + ' ' : ''}${String(m || 'failed').slice(0, 200)}` };
  }
}
