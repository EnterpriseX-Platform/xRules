// A decision tree read as an outline: one row per question and per answer. Every edit changes one place of the tree and
// leaves the rest of the definition as it was.
import { numberList, plainNum } from './plainValue';
export type Cond = { field: string; op: string; value?: any; value2?: any; [k: string]: any };
export type TreeNode = { type: string; conditions?: Cond[]; orGroups?: Cond[][]; then?: TreeNode | null; else?: TreeNode | null; outputs?: Record<string, any>; [k: string]: any };
export type Step = 'then' | 'else';
export type Path = Step[];

/** The comparisons the server knows for a tree (execute.service.ts, treeCondition), in words. */
export const TREE_OPS: { op: string; label: string; args: 0 | 1 | 2 }[] = [
  { op: '=', label: 'is', args: 1 }, { op: '!=', label: 'is not', args: 1 }, { op: 'IN', label: 'is any of', args: 1 }, { op: '!IN', label: 'is none of', args: 1 },
  { op: '>=', label: 'is at least', args: 1 }, { op: '>', label: 'is more than', args: 1 }, { op: '<=', label: 'is at most', args: 1 }, { op: '<', label: 'is less than', args: 1 },
  { op: 'BTW', label: 'is between', args: 2 }, { op: 'BTW LO', label: 'is over, up to', args: 2 }, { op: 'BTW RO', label: 'is from, up to but not including', args: 2 }, { op: '!BTW', label: 'is not between', args: 2 },
  { op: 'C TXT', label: 'contains the text', args: 1 }, { op: 'C IN', label: 'list has', args: 1 }, { op: '!C IN', label: 'list does not have', args: 1 }, { op: 'EQ ARR', label: 'list is exactly', args: 1 },
  { op: 'NULL', label: 'is empty', args: 0 }, { op: '!NULL', label: 'has a value', args: 0 }, { op: 'ANY', label: 'is any value', args: 0 },
];
/** The server compares "is at least", "is between" and the like as plain numbers. */
export const needsNumber = (op: any) => /^([<>]=?|!?BTW.*)$/i.test(String(op || ''));
/** A value typed for a comparison as it is stored: 15,000 without its comma, a list as it is. */
export const condValue = (op: any, t: string) => (/^(!?IN|EQ ARR)$/i.test(String(op || '')) ? numberList(t)?.join(', ') ?? t.trim() : plainNum(t));
export const newCond = (): Cond => ({ field: '', op: '=', value: '' });
export const newQuestion = (): TreeNode => ({ type: 'if', conditions: [newCond()], orGroups: [], then: null, else: null });
export const newAnswer = (): TreeNode => ({ type: 'then', outputs: {} });
export const isQuestion = (n?: TreeNode | null) => n?.type === 'if';
export const keyOf = (p: Path) => p.map(s => (s === 'then' ? 'y' : 'n')).join('') || '-';

export const nodeAt = (root: TreeNode | null | undefined, path: Path): TreeNode | null => path.reduce<TreeNode | null | undefined>((n, s) => (isQuestion(n) ? n![s] : null), root) || null;
/** The tree with the node at `path` replaced (null takes it out); the root itself is never empty. */
export function setNode(root: TreeNode, path: Path, node: TreeNode | null): TreeNode {
  if (!path.length) return node || newQuestion(); if (!isQuestion(root)) return root;
  const [s, ...rest] = path; const under = root[s];
  return { ...root, [s]: rest.length ? (under ? setNode(under, rest, node) : under) : node };
}
/** A node taken out, put back; null when the question it hung on is gone too. */
export const putNode = (root: TreeNode, path: Path, node: TreeNode): TreeNode | null => (!path.length || isQuestion(nodeAt(root, path.slice(0, -1))) ? setNode(root, path, node) : null);

export type Row = { path: Path; key: string; depth: number; node: TreeNode | null };
export function treeRows(root: TreeNode | null | undefined, closed: Set<string> = new Set()): Row[] {
  const out: Row[] = [];
  (function walk(node: TreeNode | null | undefined, path: Path) {
    const key = keyOf(path); out.push({ path, key, depth: path.length, node: node || null });
    if (isQuestion(node) && !closed.has(key)) { walk(node!.then, [...path, 'then']); walk(node!.else, [...path, 'else']); }
  })(root, []);
  return out;
}

/** More rows than this at once are too many to read, and slow to draw: a larger tree opens one question at a time. */
export const TREE_ROWS = 200;
/** The questions closed when a tree is first shown: none of a small one; of a large one those below the levels that fit. */
export function closedAtFirst(root: TreeNode | null | undefined): Set<string> {
  const rows = treeRows(root); if (rows.length <= TREE_ROWS) return new Set();
  const at: number[] = []; rows.forEach(r => { at[r.depth] = (at[r.depth] || 0) + 1; });
  let shown = 0, depth = 0; while (depth < at.length && shown + at[depth] <= TREE_ROWS) shown += at[depth++];
  return new Set(rows.filter(r => r.depth >= Math.max(1, depth - 1) && isQuestion(r.node)).map(r => r.key));
}

const num = (v: any) => (v !== '' && v !== null && v !== undefined && !/^-?0\d/.test(String(v)) && /^-?\d+(\.\d+)?$/.test(String(v)) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(v ?? ''));
export function condWords(c: Cond, label: (p: string) => string): string {
  const o = TREE_OPS.find(x => x.op === String(c.op || '=').toUpperCase()); const f = c.field ? label(c.field) : 'choose a field';
  const say = (v: any) => (v === '' || v === null || v === undefined ? '…' : Array.isArray(v) ? v.join(', ') : num(v));
  if (!o) return `${f} ${c.op} ${say(c.value)}`; if (!o.args) return `${f} ${o.label}`; if (o.args === 1) return `${f} ${o.label} ${say(c.value)}`;
  return `${f} ${({ 'BTW LO': 'is over', 'BTW RO': 'is from', '!BTW': 'is not between' } as Record<string, string>)[o.op] || 'is between'} ${say(c.value)} ${({ 'BTW LO': 'up to', 'BTW RO': 'to under' } as Record<string, string>)[o.op] || 'and'} ${say(c.value2)}`;
}
export function nodeWords(n: TreeNode | null, label: (p: string) => string): string {
  if (!n) return ''; if (!isQuestion(n)) return Object.entries(n.outputs || {}).map(([k, v]) => `${label(k)} = ${v && typeof v === 'object' ? JSON.stringify(v) : num(v)}`).join(', ') || 'Nothing set';
  const sets = [n.conditions || [], ...(n.orGroups || [])].filter(s => s.length).map(s => s.map(c => condWords(c, label)).join(' and '));
  return sets.length > 1 ? sets.map(s => `(${s})`).join(' or ') : sets[0] || 'Always';
}
/** Names of every value an answer sets, in the order they are met. */
export const answerNames = (root: TreeNode | null | undefined): string[] => Array.from(new Set(treeRows(root).flatMap(r => (r.node && !isQuestion(r.node) ? Object.keys(r.node.outputs || {}) : []))));

function holds(c: Cond, get: (p: string) => any): boolean {
  const v = get(String(c.field || '')); const n = (x: any) => (x === '' || x == null || isNaN(Number(x)) ? NaN : Number(x));
  const list = (x: any) => (Array.isArray(x) ? x : String(x ?? '').split(',')).map((s: any) => String(s).trim());
  const eq = (a: any, b: any) => (!isNaN(n(a)) && !isNaN(n(b)) ? n(a) === n(b) : String(a ?? '') === String(b ?? ''));
  const lo = n(c.value), hi = n(c.value2), x = n(v); const has = () => Array.isArray(v) && v.some(y => eq(y, c.value));
  switch (String(c.op || '=').toUpperCase()) {
    case 'ANY': case 'ELSE': return true; case '=': return eq(v, c.value); case '!=': return !eq(v, c.value);
    case 'IN': return list(c.value).some(y => eq(v, y)); case '!IN': return !list(c.value).some(y => eq(v, y));
    case '>': return x > lo; case '>=': return x >= lo; case '<': return x < lo; case '<=': return x <= lo;
    case 'BTW': return x >= lo && x <= hi; case 'BTW LO': return x > lo && x <= hi; case 'BTW RO': return x >= lo && x < hi; case '!BTW': return !(x >= lo && x <= hi);
    case 'NULL': return v == null || v === ''; case '!NULL': return !(v == null || v === ''); case 'C TXT': return String(v ?? '').includes(String(c.value ?? ''));
    case 'C IN': return has(); case '!C IN': return !has(); case 'EQ ARR': return Array.isArray(v) && JSON.stringify(v.map(String)) === JSON.stringify(list(c.value));
    default: throw new Error(`Unknown comparison ${c.op}`);
  }
}
/** The rows a case goes through, from the first question to its answer. Stops where the tree can't be read. */
export function pathOf(root: TreeNode | null | undefined, get: (p: string) => any): Set<string> {
  const out = new Set<string>(); let at = root; const path: Path = [];
  while (at) {
    out.add(keyOf(path)); if (!isQuestion(at)) break;
    const sets = [at.conditions || [], ...(at.orGroups || [])].filter(s => s.length); let yes: boolean;
    try { yes = !sets.length || sets.some(s => s.every(c => holds(c, get))); } catch { break; }
    const s: Step = yes ? 'then' : 'else'; path.push(s); at = at[s]; if (!at) out.add(keyOf(path));
  }
  return out;
}
