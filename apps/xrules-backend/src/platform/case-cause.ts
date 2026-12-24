// Why a test case that passed before fails now: what is another one since then, of all that is kept with its last pass and its last result
// (case-parts.ts). Only what is kept is compared, nothing is run again. It is certain in two cases: the expected values of the last pass still
// pass, so only what is expected changed; or everything the answer can depend on is among the parts, exactly one of them is another one, and
// nothing is read beside it that the last pass did not read: that has no mark of then to be compared with, so it may have been edited as well.
// In every other case it is likely. No database here; who changed it and when: case-changes.ts.
import { partOf, type Kept, type PartKind, type Parts } from './case-parts.js';

/** TestCase.lastPass. input: its mark. app: the program that ran it. */
export type LastPass = { at: string; input: string; expectations: any[]; parts?: Kept; app?: string | null };
/** The last result, which failed. exact: it is a wrong value, and not an error, a step that failed or an answer that took too long. */
export type NowFails = { input: string; expectations: any[]; parts?: Kept; app?: string | null; exact: boolean };
export type How = 'changed' | 'new' | 'gone';
/** aspect: of a product, its steps, its settings or its day. products: of a setting, whose value it is ("" = every product). live: of a flow, its published copy, which a call runs. names: of expected values, their paths.
 *  other: a mark differs and none of the parts says why. */
export type Changed = { kind: Exclude<PartKind, 'names'> | 'input' | 'expected' | 'program' | 'other'; how: How; projectId?: string; id?: string; aspect?: string; products?: string[]; live?: true; names?: string[]; from?: string; to?: string };
export type Cause = { since: string; certain: boolean; items: Changed[] };

const LOGIC = new Set<string>(['rule', 'flow', 'product']), READ = new Set<string>(['setting', 'word', 'list', 'reason', 'reasons', 'model', 'dataset']);
/** The order they are told in. */
const ORDER = ['input', 'expected', 'rule', 'flow', 'product', 'limit', 'lines', 'setting', 'list', 'word', 'reason', 'reasons', 'model', 'dataset', 'missing', 'day', 'program', 'other'];
const same = (a: any, b: any) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const known = (app?: string | null): boolean => !!app && !/(?:^|-)dev$/.test(app);

/** The expected values that are others, by their path; a check without one by its kind. */
export function expectedChanges(was: any[], now: any[]): string[] {
  const nameOf = (e: any) => (e?.kind === 'equals' ? String(e.path ?? '').replace(/^\$\.?/, '') : e?.kind === 'max_ms' ? 'time' : e?.code ? String(e.code) : String(e?.kind ?? ''));
  const by = (l: any[]) => { const m = new Map<string, any[]>(); for (const e of l || []) { const k = `${e?.kind}|${nameOf(e)}`; m.set(k, [...(m.get(k) || []), [e?.value ?? null, e?.severity ?? null]]); } return m; };
  const [a, b] = [by(was), by(now)]; return [...new Set([...a.keys(), ...b.keys()])].filter(k => !same(a.get(k), b.get(k))).map(k => k.slice(k.indexOf('|') + 1)).filter((x, i, l) => l.indexOf(x) === i);
}

type Side = How | 'same'; type Part = Changed & { sides: Set<Side> };
/** The parts with what became of each of their sides (a list and its groups, a data field read by name and by path), and the projects in which a name stands for something else or for nothing now. */
function compared(was: Parts, now: Parts): { parts: Part[]; renamed: Set<string> } {
  const by = new Map<string, Part>(), renamed = new Set<string>();
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    const { kind, projectId, id, aspect } = partOf(key), side: Side = !(key in was) ? 'new' : !(key in now) ? 'gone' : was[key] === now[key] ? 'same' : 'changed';
    if (kind === 'names') { if (side === 'changed') renamed.add(projectId); continue; }
    const own = kind === 'product' || kind === 'missing' ? aspect : undefined, at = JSON.stringify([kind, projectId, id, own ?? null]); let x = by.get(at);
    if (!x) by.set(at, x = { kind, how: 'changed', projectId, id, ...(own && { aspect: own }), sides: new Set() });
    x.sides.add(side); if (kind === 'setting' && side !== 'same') x.products = [...(x.products || []), aspect ?? ''];
    if (kind === 'flow' && aspect === 'live' && side !== 'same') x.live = true;
    if (kind === 'day' && side === 'changed') { x.from = dayOf(was[key]); x.to = dayOf(now[key]); }
  }
  return { parts: [...by.values()], renamed };
}
const dayOf = (time: string) => new Date(Number(time)).toISOString().slice(0, 10);
const bare = ({ sides: _sides, ...x }: Part, how: How): Changed => ({ ...x, how });

/** What differs between two runs, and whether something may differ that cannot be told from an edit beside it. */
function changedParts(was: Parts, now: Parts, otherInput: boolean): { items: Changed[]; hidden: boolean } {
  const { parts, renamed } = compared(was, now); const items = parts.filter(x => x.sides.has('changed')).map(x => bare(x, 'changed')); let hidden = false;
  // what came or went with an edit that is told already, or with another input, did not change itself
  const edits = otherInput || items.some(x => LOGIC.has(x.kind) || READ.has(x.kind));
  const there = new Set(parts.filter(x => x.kind === 'product' && (x.sides.has('same') || x.sides.has('changed'))).map(x => x.id)), said = new Set<string>();
  for (const x of parts) {
    if (x.sides.has('changed') || (x.sides.size === 1 && x.sides.has('same'))) continue;
    if (edits && x.sides.has('new')) hidden = true;
    const mixed = x.sides.size > 1, how: How = x.sides.has('new') ? 'new' : 'gone', other = renamed.has(x.projectId!);
    // read in another way: the part itself is another one only where names changed
    if (mixed) { if (other && edits) hidden = true; else if (other) items.push(bare(x, 'changed')); continue; }
    if (x.kind === 'product') { if (there.has(x.id) || said.has(x.id!)) continue; said.add(x.id!); const { aspect: _aspect, ...product } = bare(x, how); items.push(product); continue; }
    if ((READ.has(x.kind) && edits && !other) || (x.kind === 'day' && edits)) continue;
    items.push(bare(x, how));
  }
  // which of its lines held is told of a rule that is still the same one: beside an edit the days may count as well
  const rules = new Set(items.filter(x => x.kind === 'rule').map(x => x.id)), left = items.filter(x => !(x.kind === 'lines' && rules.has(x.id)));
  return { items: left, hidden: hidden || left.length < items.length };
}

/** stillPass: the expected values of the last pass, judged on the result of now, pass. null = it never passed since this is kept, so nothing is said. */
export function causeOf(was: LastPass | null | undefined, now: NowFails, stillPass: boolean): Cause | null {
  if (!was?.at) return null; const since = was.at, otherInput = was.input !== now.input, names = expectedChanges(was.expectations, now.expectations);
  const expected: Changed[] = names.length ? [{ kind: 'expected', how: 'changed', names }] : [], input: Changed[] = otherInput ? [{ kind: 'input', how: 'changed' }] : [];
  if (!otherInput && names.length && stillPass) return { since, certain: true, items: expected };   // the product answers what it did, whatever else changed
  const program: Changed[] = was.app && now.app && was.app !== now.app ? [{ kind: 'program', how: 'changed', from: was.app, to: now.app }] : [];
  if (!was.parts || !now.parts) return { since, certain: false, items: [...input, ...expected, ...program] };

  const { items, hidden } = changedParts(was.parts.marks, now.parts.marks, otherInput), other: Changed[] = !items.length && !otherInput && was.parts.whole !== now.parts.whole ? [{ kind: 'other', how: 'changed' }] : [];
  const all = [...input, ...expected, ...items, ...program, ...other];
  // a rule that runs now, or no longer, is part of the edit that says so
  const logic = items.some(x => LOGIC.has(x.kind) && x.how === 'changed'), counts = all.filter(x => !(logic && LOGIC.has(x.kind) && x.how !== 'changed')).length;
  // the values of the last pass do not come either, on parts that are all the same: what made them others is none of these
  const onlyExpected = all.every(x => x.kind === 'expected');
  const certain = counts === 1 && !hidden && !onlyExpected && !program.length && !other.length && now.exact && known(was.app) && known(now.app) && was.parts.all && now.parts.all;
  return { since, certain, items: inOrder(all) };
}
/** What was changed first, then what only came or went. */
const inOrder = (l: Changed[]) => [...l].sort((a, b) => Number(a.how !== 'changed') - Number(b.how !== 'changed') || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
