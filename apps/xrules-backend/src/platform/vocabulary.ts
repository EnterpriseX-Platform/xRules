// Business-language rules. A small, strict English grammar so every sentence maps to exactly one
// executable rule and every rule can be read back as the same sentence. Terms (from the project's
// Vocabulary) may be written in any language.
//
//   IF <condition> (AND|OR <condition>)* THEN (WARN|FAIL) "<message>" [LEVEL ERROR|WARNING] [CODE <code>]
//   <condition> = <term> <operator> <value|term>  |  <term> (IS EMPTY|IS NOT EMPTY)
//   operators: IS, IS NOT, GREATER THAN, LESS THAN, AT MOST, AT LEAST, IN, NOT IN (or > < >= <= = !=)
//
// A term whose path starts with "item." makes the rule run once per line in input.items and report lineId.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertEditAny, RULE_AREAS } from '../services/edit-any.js';
import { assertNotFrozen } from '../services/freeze.js';
import { changesOf } from '../utils/changes.js';
import type { AuthUser } from '../middleware/auth.js';
import { keepLive, keptNote } from './product-live.js';
import { withoutDecisions } from './decision-cases.js';

export interface Term { term: string; path: string; type: string; values: string[] }
type Operand = { kind: 'term'; term: string; path: string } | { kind: 'value'; value: any } | { kind: 'list'; values: any[] };
export interface Cond { left: { term: string; path: string }; op: string; right?: Operand }
export interface Ast { conds: Cond[]; joins: ('AND' | 'OR')[]; action: { kind: 'warn' | 'fail'; message: string; severity: 'ERROR' | 'WARNING'; code?: string }; perItem: boolean }
export interface ParseError { at: number; message: string; suggestions?: string[] }

const OPS: Record<string, string> = { 'IS NOT EMPTY': 'notempty', 'IS EMPTY': 'empty', 'GREATER THAN': '>', 'LESS THAN': '<', 'AT LEAST': '>=', 'AT MOST': '<=', 'IS NOT': '!=', 'NOT IN': 'nin', 'IS': '==', 'IN': 'in' };
const OP_WORDS = Object.keys(OPS).sort((a, b) => b.length - a.length);
const OP_TEXT: Record<string, string> = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));

export function parse(sentence: string, terms: Term[]): { ast?: Ast; errors: ParseError[] } {
  const errors: ParseError[] = [];
  const src = sentence.replace(/\s+/g, ' ').trim();
  const m = src.match(/^IF\s+(.+?)\s+THEN\s+(.+)$/i);
  if (!m) return { errors: [{ at: 0, message: 'A rule must start with IF and contain THEN', suggestions: ['IF … THEN WARN "…"'] }] };
  const condText = m[1]; const actText = m[2];
  const byLen = [...terms].sort((a, b) => b.term.length - a.term.length);
  const parts = condText.split(/\s+(AND|OR)\s+/i);
  const conds: Cond[] = []; const joins: any[] = [];
  let at = src.indexOf(condText);
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) { joins.push(parts[i].toUpperCase()); at += parts[i].length + 2; continue; }
    const p = parts[i].trim();
    const left = byLen.find(t => p.toLowerCase().startsWith(t.term.toLowerCase()) && (p.length === t.term.length || p[t.term.length] === ' '));
    if (!left) { errors.push({ at, message: `Unknown term "${p.split(' ')[0]}"`, suggestions: closest(p.split(' ')[0], terms) }); at += p.length + 1; continue; }
    // symbols are accepted as shorthand: > < >= <= = != (≥ ≤ ≠ too)
    const SYM: Record<string, string> = { '>=': 'AT LEAST', '≥': 'AT LEAST', '<=': 'AT MOST', '≤': 'AT MOST', '!=': 'IS NOT', '≠': 'IS NOT', '==': 'IS', '=': 'IS', '>': 'GREATER THAN', '<': 'LESS THAN' };
    const rest = p.slice(left.term.length).trim().replace(/^(>=|<=|!=|==|≥|≤|≠|=|>|<)\s*/, (m, sym) => `${SYM[sym]} `);
    const opWord = OP_WORDS.find(w => rest.toUpperCase() === w || rest.toUpperCase().startsWith(w + ' '));
    if (!opWord) { errors.push({ at: at + left.term.length, message: `"${left.term}" must be followed by an operator`, suggestions: OP_WORDS }); at += p.length + 1; continue; }
    const op = OPS[opWord]; const rhs = rest.slice(opWord.length).trim();
    let right: Operand | undefined;
    if (op === 'empty' || op === 'notempty') { if (rhs) errors.push({ at, message: `"${opWord}" takes no value` }); }
    else if (!rhs) errors.push({ at, message: `"${opWord}" needs a value` });
    else if (op === 'in' || op === 'nin') right = { kind: 'list', values: rhs.split(/\s*,\s*/).map(lit) };
    else { const t = byLen.find(t => rhs.toLowerCase() === t.term.toLowerCase()); right = t ? { kind: 'term', term: t.term, path: t.path } : { kind: 'value', value: lit(rhs) }; }
    if (left.type === 'enum' && right?.kind === 'value' && left.values.length && !left.values.includes(String(right.value))) errors.push({ at, message: `"${right.value}" is not a value of ${left.term}`, suggestions: left.values });
    conds.push({ left: { term: left.term, path: left.path }, op, right });
    at += p.length + 1;
  }
  const am = actText.match(/^(WARN|FAIL)\s+"([^"]+)"(?:\s+LEVEL\s+(ERROR|WARNING))?(?:\s+CODE\s+(\S+))?\s*$/i);
  if (!am) errors.push({ at: src.indexOf(actText), message: 'After THEN write WARN "message" or FAIL "message", optionally followed by LEVEL and CODE', suggestions: ['THEN WARN "…" LEVEL WARNING CODE TOR-…', 'THEN FAIL "…" LEVEL ERROR CODE TOR-…'] });
  if (errors.length || !am) return { errors };
  const warn = am[1].toUpperCase() === 'WARN';
  const perItem = conds.some(c => c.left.path.startsWith('item.') || (c.right?.kind === 'term' && c.right.path.startsWith('item.')));
  return { ast: { conds, joins, perItem, action: { kind: warn ? 'warn' : 'fail', message: am[2], severity: ((am[3] || '').toUpperCase() as any) || (warn ? 'WARNING' : 'ERROR'), code: am[4] } }, errors: [] };
}

function lit(s: string): any {
  const t = s.trim().replace(/^"(.*)"$/, '$1');
  if (/^-?[\d,]+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
  if (/^true$/i.test(t)) return true; if (/^false$/i.test(t)) return false;
  return t;
}
function closest(word: string, terms: Term[]) {
  const d = (a: string, b: string) => { const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };
  return terms.map(t => ({ t: t.term, s: d(word, t.term) })).sort((a, b) => a.s - b.s).slice(0, 3).map(x => x.t);
}

/** Read the AST back as the canonical sentence. */
export function verbalize(ast: Ast): string {
  const val = (o?: Operand) => !o ? '' : o.kind === 'term' ? o.term : o.kind === 'list' ? o.values.map(v => typeof v === 'string' ? `"${v}"` : v).join(', ') : typeof o.value === 'string' ? `"${o.value}"` : Number(o.value).toLocaleString('en-US');
  const conds = ast.conds.map((c, i) => `${i ? ` ${ast.joins[i - 1]} ` : ''}${c.left.term} ${OP_TEXT[c.op]}${c.right ? ' ' + val(c.right) : ''}`).join('');
  return `IF ${conds} THEN ${ast.action.kind === 'warn' ? 'WARN' : 'FAIL'} "${ast.action.message}" LEVEL ${ast.action.severity}${ast.action.code ? ` CODE ${ast.action.code}` : ''}`;
}

/** Compile to the source of a SCRIPT rule that returns { findings }. Paths: item.* per line, other paths from input. */
export function compile(ast: Ast): string {
  const ref = (path: string) => path.startsWith('item.') ? `get(item, ${JSON.stringify(path.slice(5))})` : `get(input, ${JSON.stringify(path)})`;
  const opnd = (o?: Operand) => !o ? 'undefined' : o.kind === 'term' ? ref(o.path) : JSON.stringify(o.kind === 'list' ? o.values : o.value);
  const c = (x: Cond) => {
    const l = ref(x.left.path), r = opnd(x.right);
    switch (x.op) {
      case '==': return `(${l} == ${r})`; case '!=': return `(${l} != ${r})`;
      case '>': return `(Number(${l}) > Number(${r}))`; case '<': return `(Number(${l}) < Number(${r}))`;
      case '>=': return `(Number(${l}) >= Number(${r}))`; case '<=': return `(Number(${l}) <= Number(${r}))`;
      case 'in': return `(${r}.includes(${l}))`; case 'nin': return `(!${r}.includes(${l}))`;
      case 'empty': return `(${l} === undefined || ${l} === null || ${l} === '')`;
      case 'notempty': return `!(${l} === undefined || ${l} === null || ${l} === '')`;
    }
    return 'false';
  };
  const expr = ast.conds.map((x, i) => (i ? (ast.joins[i - 1] === 'AND' ? ' && ' : ' || ') : '') + c(x)).join('');
  const f = JSON.stringify({ ruleCode: ast.action.code, severity: ast.action.severity, message: ast.action.message });
  return [
    `// generated from a Vocabulary sentence — edit the sentence, not this code`,
    `const get = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);`,
    `const findings = [];`,
    ast.perItem
      ? `for (const item of (input.items || [])) { if (${expr}) findings.push({ ...${f}, lineId: item.lineId }); }`
      : `const item = undefined; if (${expr}) findings.push(${f});`,
    `return { findings, passed: !findings.some(x => x.severity === 'ERROR') };`,
  ].join('\n');
}

// ---------------------------------------------------------------- persistence
// Words belong to the data area: changing or removing one changes what every rule reads. A missing word (or a missing value of
// a list) is made while someone writes a rule, by the editor itself, so whoever may write rules may add it: without that a
// person with the right to a product could not write its rules.
const mayAdd = (projectId: string, user: AuthUser) => assertEditAny(projectId, user, ['data', ...RULE_AREAS]);
const log = async (projectId: string, user: AuthUser, action: string, id: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'word', id, meta);
const FIELDS = ['term', 'path', 'type', 'values', 'description', 'unit', 'valueSetId', 'aggregate'];
export async function terms(projectId: string): Promise<Term[]> {
  return (await prisma.vocabularyTerm.findMany({ where: { projectId, deletedAt: null } })).map(t => ({ term: t.term, path: t.path, type: t.type, values: t.values }));
}
export async function listTerms(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const [list, sets] = await Promise.all([
    prisma.vocabularyTerm.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { term: 'asc' } }),
    prisma.valueSet.findMany({ where: { projectId: p.id, deletedAt: null } }),
  ]);
  // a word on a value set offers the set's codes (labels shown) and its groups
  return list.map(t => {
    const vs = t.valueSetId ? sets.find(s => s.id === t.valueSetId) : null;
    if (!vs) return t;
    const rows = (vs.rows as any[]) || [];
    return { ...t, values: rows.map(r => String(r.code)), labels: Object.fromEntries(rows.map(r => [String(r.code), String(r.label ?? r.code)])),
      groups: Object.keys((vs.groups as any) || {}), valueSet: { id: vs.id, name: vs.name, columns: vs.columns } };
  });
}
/** The row a save writes: a total over a list is a number, and its path starts with @. */
export function wordRow(data: any): any {
  const fields: any = { term: String(data.term || '').trim(), path: String(data.path || '').trim(), type: data.type || 'text', values: data.values || [], description: data.description, unit: data.unit?.trim() || null };
  if ('valueSetId' in data) fields.valueSetId = data.valueSetId || null;
  if ('aggregate' in data) { fields.aggregate = data.aggregate || null; if (data.aggregate && !fields.path.startsWith('@')) fields.path = `@${fields.path}`; if (data.aggregate) fields.type = 'number'; }
  return fields;
}
export async function upsertTerm(data: { id?: string; projectId: string; term: string; path: string; type?: string; values?: string[]; description?: string; unit?: string; valueSetId?: string | null; aggregate?: any }, user: AuthUser) {
  if (!data.projectId) throw new ValidationError('projectId required');
  const p = await mayAdd(data.projectId, user);
  if (!data.term?.trim() || !data.path?.trim()) throw new ValidationError('term and path required');
  if (/[\s]/.test(data.path)) throw new ValidationError('path must not contain spaces');
  const fields = wordRow(data);
  const clash = await prisma.vocabularyTerm.findFirst({ where: { projectId: p.id, term: fields.term, deletedAt: null, ...(data.id ? { NOT: { id: data.id } } : {}) } });
  if (data.id || clash) { await assertEdit(p.id, user, 'data'); await assertNotFrozen(p.id, user); }   // an existing word changes
  // a new one is read by nothing yet, unless there is a word for the same data: its type, list and total are those of all its words
  else if (await prisma.vocabularyTerm.findFirst({ where: { projectId: p.id, path: fields.path, deletedAt: null }, select: { id: true } })) await assertNotFrozen(p.id, user);
  if (data.id) {
    if (clash) throw new ValidationError(`"${fields.term}" is already a term`);
    const t = await prisma.vocabularyTerm.findFirst({ where: { id: data.id, projectId: p.id, deletedAt: null } }); if (!t) throw new NotFoundError('Term');
    await keepLive(p.id);                                                      // live products go on with the word they were approved with
    // a removed term may still hold the name: free it
    await prisma.vocabularyTerm.updateMany({ where: { projectId: p.id, term: fields.term, NOT: { deletedAt: null } }, data: { term: `${fields.term} (removed ${Date.now()})` } });
    const out = await prisma.vocabularyTerm.update({ where: { id: t.id }, data: fields });
    await log(p.id, user, 'word.update', t.id, { name: out.term, changes: changesOf(t, out, FIELDS) });
    return out;
  }
  await keepLive(p.id);
  const out = await prisma.vocabularyTerm.upsert({ where: { projectId_term: { projectId: p.id, term: fields.term } }, create: { projectId: p.id, ...fields }, update: { ...fields, deletedAt: null } });
  await log(p.id, user, clash ? 'word.update' : 'word.create', out.id, { name: out.term, path: out.path, ...(clash && { changes: changesOf(clash, out, FIELDS) }) });
  return out;
}
/** Make sure every field a rule uses has a term; missing ones get the field name as a temporary term. */
export async function ensureTerms(data: { projectId: string; fields: { path: string; type?: string }[] }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const all = await prisma.vocabularyTerm.findMany({ where: { projectId: p.id } });
  const have = all.filter(t => !t.deletedAt);
  const typeOf = (t?: string) => t === 'number' || t === 'integer' ? 'number' : t === 'boolean' ? 'boolean' : t === 'date' ? 'date' : 'text';
  const missing = (data.fields || []).map(f => ({ ...f, path: String(f.path || '').trim() })).filter(f => f.path && !/\s/.test(f.path) && !have.some(t => t.path === f.path));
  if (missing.length) { await mayAdd(p.id, user); await keepLive(p.id); }
  for (const f of missing) {
    const path = f.path; if (have.some(t => t.path === path)) continue;
    let term = path, i = 2; while (all.some(t => t.term === term)) term = `${path} ${i++}`;
    const made = await prisma.vocabularyTerm.create({ data: { projectId: p.id, term, path, type: typeOf(f.type) } }); have.push(made); all.push(made);
  }
  if (missing.length) await log(p.id, user, 'word.create', p.id, { name: missing.map(f => f.path).join(', ').slice(0, 500), whileEditing: true });
  return have.sort((a, b) => a.term.localeCompare(b.term));
}
/** Removing a term stamps it; rules that use its path keep working and show the field name. */
export async function deleteTerm(id: string, user: AuthUser) {
  const t = await prisma.vocabularyTerm.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Term');
  await assertEdit(t.projectId, user, 'data'); await assertNotFrozen(t.projectId, user); await keepLive(t.projectId);
  await prisma.vocabularyTerm.update({ where: { id }, data: { deletedAt: new Date() } });
  await log(t.projectId, user, 'word.remove', id, { name: t.term, path: t.path });
}
/** Create or update many terms in one call (Import). Same rules as one term; a term name already used updates that term. */
export async function bulkTerms(data: { projectId: string; terms: { term: string; path: string; type?: string; values?: string[]; unit?: string; valueSetId?: string }[] }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'data');
  const list = (data.terms || []).map(t => ({ term: String(t.term || '').trim(), path: String(t.path || '').trim(), type: t.type || 'text', values: (t.values || []).map(String).slice(0, 50), unit: t.unit?.trim() || null, ...(t.valueSetId ? { valueSetId: t.valueSetId } : {}) }));
  const bad = list.filter(t => !t.term || !t.path || /\s/.test(t.path));
  if (bad.length) throw new ValidationError(`${bad.length} row${bad.length === 1 ? '' : 's'} need a term and a data path without spaces`);
  const names = new Set<string>(); for (const t of list) { if (names.has(t.term)) throw new ValidationError(`"${t.term}" is used twice`); names.add(t.term); }
  if (list.length > 2000) throw new ValidationError('At most 2,000 terms at once');
  // a frozen project takes new words, as one by one: a sheet of test cases brings the words of its columns along
  if (list.length && await prisma.vocabularyTerm.findFirst({ where: { projectId: p.id, deletedAt: null, OR: [{ term: { in: list.map(t => t.term) } }, { path: { in: list.map(t => t.path) } }] }, select: { id: true } })) await assertNotFrozen(p.id, user);
  await keepLive(p.id);
  const done = await prisma.$transaction(list.map(t => prisma.vocabularyTerm.upsert({ where: { projectId_term: { projectId: p.id, term: t.term } }, create: { projectId: p.id, ...t }, update: { ...t, deletedAt: null } })));
  await log(p.id, user, 'word.import', p.id, { count: done.length, words: list.slice(0, 50).map(t => t.term) });
  return { created: done.length, note: await keptNote(p.id) };
}
/** Suggest paths that have no term yet, from the inputs of test cases and recent executions. */
export async function suggest(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const known = new Set((await terms(p.id)).map(t => t.path));
  const samples = [
    ...withoutDecisions(await prisma.testCase.findMany({ where: { projectId: p.id }, take: 50, select: { input: true, source: true } })).map(x => x.input),   // the example is a value of the request
    ...(await prisma.execution.findMany({ where: { OR: [{ flow: { projectId: p.id } }, { projectId: p.id }], ...(await (await import('../services/view.js')).runsSeen([p.id], user)) }, take: 50, orderBy: { createdAt: 'desc' }, select: { input: true } })).map(x => x.input),
  ];
  const paths = new Map<string, any>();
  const walk = (o: any, pre: string) => {
    if (Array.isArray(o)) { if (pre === 'items' && o[0]) walk(o[0], 'item'); return; }
    if (o && typeof o === 'object') { for (const [k, v] of Object.entries(o)) walk(v, pre ? `${pre}.${k}` : k); return; }
    if (pre && !paths.has(pre)) paths.set(pre, o);
  };
  for (const s of samples) walk((s as any)?.body ?? s, '');
  return [...paths.entries()].filter(([path]) => !known.has(path)).map(([path, example]) => ({ path, example, type: typeof example === 'number' ? 'number' : 'text' }));
}

export async function check(projectIdOrSlug: string, sentence: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const r = parse(sentence, await terms(p.id));
  return r.ast ? { ok: true, ast: r.ast, canonical: verbalize(r.ast), source: compile(r.ast), errors: [] } : { ok: false, errors: r.errors };
}

/** Save a sentence as a (draft) SCRIPT rule. Re-saving the same name updates the draft. */
export async function saveRule(data: { projectId: string; name: string; sentence: string; description?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');   // the right on the rule is checked below, for the one it writes
  const r = parse(data.sentence, await terms(p.id));
  if (!r.ast) throw new ValidationError(r.errors.map(e => e.message).join(' · '));
  const definition = { language: 'rule-sentence', sentence: verbalize(r.ast), ast: r.ast, source: compile(r.ast) };
  const base = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `rule-${Date.now()}`; let slug = base;
  let existing = await prisma.rule.findFirst({ where: { projectId: p.id, slug } });
  // a name under which a live product calls a rule of another project is not taken here: this one gets a number, and is found by it the next time
  const { nameInUse } = await import('./live-use.js');
  for (let n = 2; !existing && await nameInUse(p.id, 'rule', slug); n++) { slug = `${base}-${n}`; existing = await prisma.rule.findFirst({ where: { projectId: p.id, slug, name: data.name } }); }
  const R = await import('../services/rules.service.js');
  if (existing) {
    // it goes through the same door as any edit: right on that rule, locks, a live rule keeps running while this is its draft
    await assertEditItem('rule', existing.id, user);
    if ((existing.definition as any)?.language !== 'rule-sentence') throw new ValidationError(`There is already a rule named "${existing.name}": give this one another name`);
    await R.updateRule(existing.id, { definition, description: data.description }, user);
    return prisma.rule.findUniqueOrThrow({ where: { id: existing.id } });
  }
  await R.assertNewRule(p.id, { type: 'SCRIPT' }, user); await assertNotFrozen(p.id, user);
  return prisma.rule.create({ data: { projectId: p.id, name: data.name, slug, type: 'SCRIPT', definition: definition as any, description: data.description, createdById: user.userId } as any });
}

/** A value typed in a rule that the word's list does not have yet: add it to the word's value set, else to its allowed values. */
export async function addValue(data: { projectId: string; path: string; value: string }, user: AuthUser) {
  const p = await mayAdd(data.projectId, user);
  const value = String(data.value ?? '').trim();
  if (!value) throw new ValidationError('A value is needed');
  if (value.length > 200) throw new ValidationError('A value is at most 200 characters');
  const t = await prisma.vocabularyTerm.findFirst({ where: { projectId: p.id, path: String(data.path || ''), deletedAt: null } });
  if (!t) throw new NotFoundError('Data');
  await assertNotFrozen(p.id, user);
  if (t.valueSetId) {
    const vs = await prisma.valueSet.findFirst({ where: { id: t.valueSetId, projectId: p.id, deletedAt: null } });
    if (!vs) throw new NotFoundError('List of values');
    const rows = ((vs.rows as any[]) || []);
    if (!rows.some(r => String(r.code) === value)) { await keepLive(p.id); await prisma.valueSet.update({ where: { id: vs.id }, data: { rows: [...rows, { code: value, label: value, extra: Object.fromEntries((vs.columns || []).map(c => [c, null])) }] as any, version: vs.version + 1 } }); }
    await log(p.id, user, 'word.value_add', t.id, { name: t.term, list: vs.name, value });
    return { added: value, list: vs.name, word: t.term, note: await keptNote(p.id) };
  }
  if (!t.values.includes(value)) await prisma.vocabularyTerm.update({ where: { id: t.id }, data: { values: [...t.values, value] } });
  await log(p.id, user, 'word.value_add', t.id, { name: t.term, value });
  return { added: value, list: t.term, word: t.term, note: await keptNote(p.id) };
}
