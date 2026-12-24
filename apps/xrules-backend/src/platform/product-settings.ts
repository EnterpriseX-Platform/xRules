// Settings tables: rows are settings (max DSR (bureau hit), min RI, min credit line), columns are products.
// A decision line or a calculation reads "<setting> of this product"; the run fills in the value for the product
// it runs for (the topic's product, or `product` in the API input).
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertNotWaiting, assertProjectAccess } from '../services/_access.js';
import { mayViewProducts } from '../services/view.js';
import { assertRuleChange } from '../services/edit-any.js';
import { assertNotFrozen } from '../services/freeze.js';
import { approvedHere, calledWith, keepLive, keptNote, settingRows } from './product-live.js';
import type { AuthUser } from '../middleware/auth.js';

export const OF_THIS = ' of this product';

/** Proposed values for a dry run (live parameter impact): setting name (lower case) → product → value. */
export const settingOverrides = new AsyncLocalStorage<Record<string, Record<string, any>>>();
function applyOverrides(rows: { name: string; values: any }[]) {
  const o = settingOverrides.getStore(); if (!o) return rows;
  return rows.map(r => { const x = o[r.name.toLowerCase()]; return x ? { ...r, values: { ...((r.values as any) || {}), ...x } } : r; });
}
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function productsOf(projectId: string) {
  const topics = await prisma.topic.findMany({ where: { projectId, deletedAt: null, product: { not: null } }, select: { product: true }, orderBy: { createdAt: 'asc' } });
  return Array.from(new Set(topics.map(t => String(t.product)).filter(Boolean)));
}

/** The table with the columns of the products this person may see; `hidden` = values a row has for the others. */
export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); const may = await mayViewProducts(p.id, user);
  const rows = await prisma.productSetting.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] });
  const products = await productsOf(p.id);
  for (const r of rows) for (const k of Object.keys((r.values as any) || {})) if (!products.includes(k)) products.push(k);
  const seen = (v: any) => Object.fromEntries(Object.entries(v || {}).filter(([k]) => may(k))); const hidden = (v: any) => Object.keys(v || {}).filter(k => !may(k)).length;
  return { products: products.filter(may), rows: rows.map(r => ({ id: r.id, name: r.name, values: seen(r.values), tunable: !!(r as any).tunable, ...(hidden(r.values) && { hidden: hidden(r.values) }) })) };
}

const clean = (v: any) => { if (v === null || v === undefined) return null; const s = String(v).trim(); if (!s) return null; const n = Number(s.replace(/,/g, '')); return isNaN(n) ? s : n; };

type ValueChange = { product: string; from: any; to: any };
/** The product columns where two rows of values differ. */
function changedValues(before: any, after: any): ValueChange[] {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...keys].map(k => ({ product: k, from: clean(before?.[k]), to: clean(after?.[k]) })).filter(c => String(c.from ?? '') !== String(c.to ?? ''));
}
/** A column belongs to its product's team. A setting that is tuned live changes through Live settings, where somebody else approves
 *  the new value (platform/ops.ts writes it on the agreed date): only a first value, for a product that has none, is given here. */
async function assertValues(projectId: string, s: { name: string; tunable?: boolean }, changes: ValueChange[], user: AuthUser) {
  for (const c of changes) await assertEdit(projectId, user, 'products', { product: c.product });
  await assertNotWaiting({ projectId, products: changes.map(c => c.product) });                  // what it waits with stays as it was sent
  const live = s.tunable ? changes.find(c => c.from !== null) : null;
  if (live && await (await import('../services/governance.service.js')).reviewRequired(projectId))
    throw new AppError('LIVE_SETTING', `"${s.name}" is a live setting: its value for ${live.product} is not changed here. Ask for the change in Live settings, where it is approved first.`, 409);
}
const log = async (projectId: string, user: AuthUser, action: string, id: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'setting', id, meta);

/** Save the sheet: every row given (new ones without id), the removed ones stamped. */
export async function save(data: { projectId: string; rows: { id?: string; name: string; values: Record<string, any> }[]; removed?: string[] }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'products'); await assertNotFrozen(p.id, user);
  const names = new Set<string>();
  for (const r of data.rows || []) {
    const n = String(r.name || '').trim(); if (!n) throw new ValidationError('Every setting needs a name');
    if (/[{}"]/.test(n)) throw new ValidationError(`"${n}": a setting name cannot hold braces or quotes`);
    if (names.has(n.toLowerCase())) throw new ValidationError(`"${n}" is in the table twice`); names.add(n.toLowerCase());
  }
  const before = await prisma.productSetting.findMany({ where: { projectId: p.id, deletedAt: null } });
  const gone = before.filter(e => (data.removed || []).includes(e.id)), existing = before.filter(e => !gone.includes(e));
  // everything is checked first: a sheet is saved whole or not at all
  for (const g of gone) await assertValues(p.id, g, changedValues(g.values, {}), user);
  const plan = []; const may = await mayViewProducts(p.id, user);
  for (const [i, r] of (data.rows || []).entries()) {
    const values: Record<string, any> = {}; for (const [k, v] of Object.entries(r.values || {})) { const c = clean(v); if (c !== null && k.trim()) values[k.trim()] = c; }
    const hit = (r.id && existing.find(e => e.id === r.id)) || existing.find(e => e.name.toLowerCase() === String(r.name).trim().toLowerCase());
    // a column the person does not get to see is not in the sheet they send back: it stays as it is
    for (const [k, v] of Object.entries((hit?.values as any) || {})) if (!(k in (r.values || {})) && !may(k)) values[k] = v;
    const name = String(r.name).trim(); const changes = changedValues(hit?.values, values);
    await assertValues(p.id, hit || { name }, changes, user);
    // another name changes what every product with a value reads
    if (hit && hit.name !== name) { for (const product of Object.keys((hit.values as any) || {})) await assertEdit(p.id, user, 'products', { product }); await assertNotWaiting({ projectId: p.id, products: Object.keys((hit.values as any) || {}) }); }
    const was = before.find(e => (e as any).tunable && e.id !== hit?.id && e.name.toLowerCase() === name.toLowerCase());
    if (was) throw new ValidationError(`"${was.name}" is the name of a live setting: rename that one first, then save, or pick another name`);
    plan.push({ hit, name, values, changes, position: i });
  }
  // a live product finds a live setting by its name: that name does not go away under it
  const { assertSettingNames } = await import('./live-use.js'); await assertSettingNames(p.id, gone as any[], 'remove');
  await assertSettingNames(p.id, plan.filter(x => x.hit && x.hit.name.toLowerCase() !== x.name.toLowerCase()).map(x => ({ name: x.hit!.name, tunable: !!x.hit!.tunable })));
  await keepLive(p.id);                                                        // live products go on with the values they were approved with
  if (gone.length) await prisma.productSetting.updateMany({ where: { id: { in: gone.map(g => g.id) } }, data: { deletedAt: new Date(), deletedBy: user.userId } });
  for (const g of gone) await log(p.id, user, 'setting.remove', g.id, { name: g.name, values: g.values });
  for (const { hit, name, values, changes, position } of plan) {
    const row = hit ? await prisma.productSetting.update({ where: { id: hit.id }, data: { name, values, position } }) : await prisma.productSetting.create({ data: { projectId: p.id, name, values, position } });
    if (!hit) await log(p.id, user, 'setting.create', row.id, { name, values });
    else if (changes.length || hit.name !== name) await log(p.id, user, 'setting.update', row.id, { name, ...(hit.name !== name && { renamedFrom: hit.name }), changes });
  }
  return { ...(await list(p.id, user)), note: await keptNote(p.id) };
}

export async function remove(ids: string[], user: AuthUser) {
  const rows = await prisma.productSetting.findMany({ where: { id: { in: ids || [] }, deletedAt: null } });
  for (const pid of new Set(rows.map(r => r.projectId))) { await assertEdit(pid, user, 'products'); await assertNotFrozen(pid, user); }
  for (const r of rows) await assertValues(r.projectId, r, changedValues(r.values, {}), user);
  for (const pid of new Set(rows.map(r => r.projectId))) await (await import('./live-use.js')).assertSettingNames(pid, rows.filter(r => r.projectId === pid) as any[], 'remove');
  for (const pid of new Set(rows.map(r => r.projectId))) await keepLive(pid);
  await prisma.productSetting.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { deletedAt: new Date(), deletedBy: user.userId } });
  for (const r of rows) await log(r.projectId, user, 'setting.remove', r.id, { name: r.name, values: r.values });
  return { count: rows.length };
}

export async function restore(ids: string[], user: AuthUser) {
  const rows = await prisma.productSetting.findMany({ where: { id: { in: ids || [] }, deletedAt: { not: null } } });
  for (const pid of new Set(rows.map(r => r.projectId))) { await assertEdit(pid, user, 'products'); await assertNotFrozen(pid, user); }
  for (const r of rows) {
    for (const product of Object.keys((r.values as any) || {})) await assertEdit(r.projectId, user, 'products', { product });
    await assertNotWaiting({ projectId: r.projectId, products: Object.keys((r.values as any) || {}) });
    if (await prisma.productSetting.findFirst({ where: { projectId: r.projectId, deletedAt: null, name: { equals: r.name, mode: 'insensitive' } } })) throw new ValidationError(`There is a setting named "${r.name}" now: rename or remove it first`);
  }
  for (const pid of new Set(rows.map(r => r.projectId))) await keepLive(pid);
  await prisma.productSetting.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { deletedAt: null, deletedBy: null } });
  for (const r of rows) await log(r.projectId, user, 'setting.restore', r.id, { name: r.name, values: r.values });
  return { count: rows.length };
}

/** The settings a template brings, with a value for its product. A setting that is there already keeps its values and its live mark; only an empty column is filled. */
export async function startSettings(projectId: string, product: string, settings: { name: string; value: any; tunable?: boolean }[], user: AuthUser) {
  const p = await assertEdit(projectId, user, 'products', { product }); await assertNotFrozen(p.id, user);
  const rows = await prisma.productSetting.findMany({ where: { projectId: p.id, deletedAt: null } }); let position = rows.length;
  for (const s of settings) {
    const hit = rows.find(r => r.name.toLowerCase() === s.name.toLowerCase());
    if (hit && clean(valueFor(hit.values, product)) !== null) continue;
    const values = { ...((hit?.values as any) || {}), [product]: s.value };
    if (hit) { await prisma.productSetting.update({ where: { id: hit.id }, data: { values } }); await log(p.id, user, 'setting.update', hit.id, { name: hit.name, changes: changedValues(hit.values, values) }); }
    else { const row = await prisma.productSetting.create({ data: { projectId: p.id, name: s.name, values, tunable: !!s.tunable, position: position++ } }); await log(p.id, user, 'setting.create', row.id, { name: s.name, values }); }
  }
}

/** Copy one product's column to a new product (New product from …). Asks no right: newProduct did, for the new product, and only its empty column is filled. */
export async function copyColumn(projectId: string, from: string, to: string) {
  const rows = await prisma.productSetting.findMany({ where: { projectId, deletedAt: null } });
  for (const r of rows) { const v: any = { ...((r.values as any) || {}) }; if (from in v && !(to in v)) { v[to] = v[from]; await prisma.productSetting.update({ where: { id: r.id }, data: { values: v } }); } }
  return rows.length;
}

/** A product gets another name: its settings go along, filled in where the new name has none (a call may still name the old one). A live
 *  setting that already has another value under the new name would change without the approval of Live settings. */
export async function renameColumn(projectId: string, from: string, to: string, live: boolean) {
  if (live) for (const r of await prisma.productSetting.findMany({ where: { projectId, deletedAt: null, tunable: true } })) {
    const v: any = r.values || {}; const a = clean(v[from]), b = clean(v[to]);
    if (a !== null && b !== null && String(a) !== String(b)) throw new AppError('LIVE_SETTING', `"${r.name}" is a live setting with another value for ${to} (${b}) than for ${from} (${a}). Ask in Live settings for the same value first, then rename the product.`, 409);
  }
  return copyColumn(projectId, from, to);
}

/** A product's column in a setting: by its name, else by its API code (the gateway sends "personal-loan" for "Personal loan"). */
export function valueFor(values: any, product: string | null) {
  if (!product || !values) return undefined;
  if (product in values) return values[product];
  const code = codeOf(product); const hits = code ? Object.keys(values).filter(k => codeOf(k) === code) : [];
  return hits.length === 1 ? values[hits[0]] : undefined;
}
const codeOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Fill "<setting> of this product" in a definition with the values for one product. */
export function fillSettings(definition: any, rows: { name: string; values: any }[], product: string | null) {
  if (!definition || !rows.length) return definition;
  let s = JSON.stringify(definition);
  if (!s.includes(OF_THIS)) return definition;
  // longest names first, so "min RI" never eats part of "min RI (thin file)"
  for (const r of [...rows].sort((a, b) => b.name.length - a.name.length)) {
    const re = new RegExp(`${esc(r.name)}${esc(OF_THIS)}`, 'gi');
    if (!re.test(s)) continue;
    const v = valueFor(r.values, product);
    if (v === undefined || v === null || v === '') throw new ValidationError(`${r.name} has no value for ${product ? `product ${product}` : 'this run: say which product'}`);
    s = s.replace(re, String(v).replace(/"/g, '\\"'));
  }
  return keepNumbers(definition, JSON.parse(s), rows);
}
/** In a table that asks for it (settingNumbers), a result cell that is only a setting, in a column of numbers, gives the number and not its text: 15.5,
 *  as the number written in the cell would. Any other table answers the text, as its callers have always got it. */
function keepNumbers(was: any, filled: any, rows: { name: string }[]) {
  if (was?.settingNumbers !== true) return filled;
  const outs: any[] = Array.isArray(was.outputs) ? was.outputs : []; if (!Array.isArray(was.rules) || !outs.some(o => o?.type === 'number')) return filled;
  const settings = new Set(rows.map(r => `${r.name}${OF_THIS}`.toLowerCase()));
  was.rules.forEach((r: any, i: number) => { if (Array.isArray(r?.outputs)) r.outputs.forEach((c: any, k: number) => {
    if (outs[k]?.type !== 'number' || typeof c !== 'string' || !settings.has(c.trim().toLowerCase())) return;
    const n = clean(filled.rules[i].outputs[k]); if (Number.isFinite(n)) filled.rules[i].outputs[k] = n;
  }); });
  return filled;
}

/** The rule as it runs for a product: settings filled in. Product from the input, else the rule's topic. */
export async function withSettings<T extends { definition: any; projectId: string; topicId?: string | null }>(rule: T, input?: any, product?: string | null, given?: { name: string; values: any }[]): Promise<T> {
  if (!rule?.definition || !JSON.stringify(rule.definition).includes(OF_THIS)) return rule;
  let prod = product ?? (typeof input?.product === 'string' && input.product.trim() ? input.product.trim() : null);
  if (!prod && rule.topicId) prod = (await prisma.topic.findFirst({ where: { id: rule.topicId }, select: { product: true } }))?.product || null;
  // a served run reads the approved values: of the product that answers, or those approved with a rule it calls
  const rows = given ?? await settingRows(rule.projectId, await calledWith(rule) ?? approvedHere(rule.projectId));
  return { ...rule, definition: fillSettings(rule.definition, applyOverrides(rows), prod) };
}

/** "Make it a setting": the number in a line becomes a setting row holding that value for every product. */
export async function makeSetting(data: { ruleId: string; line: number; from: number; to: number; name: string; field?: string; values?: Record<string, number> }, user: AuthUser) {
  const r = await prisma.rule.findUnique({ where: { id: data.ruleId } }); if (!r) throw new NotFoundError('Rule');
  await assertRuleChange(r, user);
  const name = String(data.name || '').trim(); if (!name) throw new ValidationError('Name the setting');
  if (/[{}"]/.test(name)) throw new ValidationError('A setting name cannot hold braces or quotes');
  const def: any = JSON.parse(JSON.stringify(r.definition || {}));
  const lines: any[] = r.type === 'FORMULA' ? def.lines || [] : def.rules || [];
  const line = lines[data.line]; if (!line) throw new ValidationError('That line is not there any more');
  // the text that holds the number: a calculation's formula, or one condition / result cell of a decision line
  const path = data.field || (r.type === 'FORMULA' ? 'expr' : '');
  const get = (o: any, p: string) => p.split('.').reduce((a, k) => a?.[k], o);
  const set = (o: any, p: string, v: any) => { const ks = p.split('.'); const last = ks.pop()!; const t = ks.reduce((a, k) => a[k], o); t[last] = v; };
  const raw = get(line, path); const text = String(raw ?? '');
  const num = text.slice(data.from, data.to);
  const value = Number(num.replace(/,/g, '')); if (!num || isNaN(value)) throw new ValidationError('Pick a number in the line');
  set(line, path, `${text.slice(0, data.from)}${name}${OF_THIS}${text.slice(data.to)}`);
  const products = await productsOf(r.projectId);
  const existing = await prisma.productSetting.findFirst({ where: { projectId: r.projectId, deletedAt: null, name: { equals: name, mode: 'insensitive' } } });
  // values named in the request are changes to those products. The number itself fills only the empty columns: a product without
  // a value could not run with this setting, so nothing that runs changes there.
  const own = { ...((existing?.values as any) || {}) };
  await assertValues(r.projectId, existing || { name }, changedValues(own, { ...own, ...(data.values || {}) }), user);
  await keepLive(r.projectId);
  if (existing) {
    const v: any = { ...own }; for (const p of products) if (!(p in v)) v[p] = value; Object.assign(v, data.values || {});
    await prisma.productSetting.update({ where: { id: existing.id }, data: { values: v } });
    await log(r.projectId, user, 'setting.update', existing.id, { name: existing.name, rule: r.name, changes: changedValues(own, v) });
  } else {
    const n = await prisma.productSetting.count({ where: { projectId: r.projectId, deletedAt: null } });
    const row = await prisma.productSetting.create({ data: { projectId: r.projectId, name, values: { ...Object.fromEntries(products.map(p => [p, value])), ...(data.values || {}) }, position: n } });
    await log(r.projectId, user, 'setting.create', row.id, { name, rule: r.name, values: row.values });
  }
  const { updateRule } = await import('../services/rules.service.js');
  await updateRule(r.id, { definition: def } as any, user);
  return { name, value, products };
}

/** The same line in two products, differing in one number: both read the new setting, each product keeps its own value. */
export async function makeSettingPair(data: { name: string; field: string; a: { ruleId: string; product: string; line: number; from: number; to: number; value: number }; b: { ruleId: string; product: string; line: number; from: number; to: number; value: number } }, user: AuthUser) {
  // both rules first: the line is changed in the two or in none
  for (const x of [data.a, data.b]) { const r = await prisma.rule.findUnique({ where: { id: x.ruleId } }); if (!r) throw new NotFoundError('Rule'); await assertRuleChange(r, user); }
  const values = { [data.a.product]: Number(data.a.value), [data.b.product]: Number(data.b.value) };
  await makeSetting({ ruleId: data.a.ruleId, line: data.a.line, from: data.a.from, to: data.a.to, field: data.field, name: data.name, values }, user);
  await makeSetting({ ruleId: data.b.ruleId, line: data.b.line, from: data.b.from, to: data.b.to, field: data.field, name: data.name, values }, user);
  return { name: data.name, values };
}
