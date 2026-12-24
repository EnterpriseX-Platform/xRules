// What the condition of a limit reads, found when it is written and kept with it (limits-run.ts `Reads`), and the same condition as code for the
// rules engine. Compiled as a line of a calculation is (services/execute.service.ts runCalc), so a limit means what the formula means there.
import { ValidationError } from '../utils/errors.js';
import { compileExpr, copiedWord, textArgs } from '../services/expr.js';
import { dateWords } from '../services/date-words.js';
import { CALC_FUNCS, plainCalcError } from '../services/execute.service.js';
import { readExpression } from '../services/sandbox.service.js';
import { isFormulaArg } from '../services/table-eval.js';
import { OF_THIS } from './product-settings.js';
import { RUN_WORDS, sentAs, type OutcomeRow } from './topic-run.js';
import { inForce, needsOf, ranksOf, type Limit, type LimitContent, type Reads } from './limits-run.js';

const NAMES = [...Object.keys(CALC_FUNCS), 'ASSIGN', '__blank'];
/** The words of the answer itself. */
export const ANSWER = ['outcome', 'reason', 'reasons', 'reasonText', 'decisionResult'];
const TEXT = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g;

const codeOf = (when: string, paths: string[], types: Record<string, string>): string =>
  dateWords(compileExpr(when.replace(/\bISBLANK\(\s*(@?[A-Za-z_][\w.\- ]*?)\s*\)/g, (_m, w) => `__blank(${JSON.stringify(w)})`), paths, NAMES), w => types[w] === 'date');
/** The code, when the formula can be read and calls no function that is not there: a condition that fails would stop every decision. */
function checked(when: string, paths: string[], types: Record<string, string>): string {
  let code: string;
  try { code = codeOf(when, paths, types); readExpression(textArgs(code)); } catch (e: any) { throw new ValidationError(`Broken when: ${plainCalcError(e, when, 1).error}`); }
  for (const [, name] of code.replace(TEXT, '""').matchAll(/(?<![\w$.])([A-Za-z_$][\w$.]*)\s*\(/g))
    if (!NAMES.includes(name) && name !== '__get' && !name.startsWith('Math.')) throw new ValidationError(`Broken when: "${name}" is not a function`);
  return code;
}
const wordsIn = (code: string, how: string): string[] => [...new Set([...code.matchAll(new RegExp(`${how}\\(("(?:[^"\\\\]|\\\\.)*")\\)`, 'g'))].map(m => JSON.parse(m[1]) as string))];

type Known = string[] & { types?: Record<string, string>; project?: { aggs?: Record<string, any>; sets?: Record<string, { groups?: Record<string, any[]> }> } };
/** A total over a list is approved with the limit: how it is counted, and the groups its filters name. One that is compared with other data has no fixed meaning to approve. */
function totalOf(path: string, project: Known['project'], groups: Record<string, string[]>) {
  const a = project?.aggs?.[path]; const depends = () => new ValidationError(`Broken when: the total "${path.slice(1)}" is worked out from other data, so a limit cannot read it`);
  if (String(a.field ?? '').startsWith('@')) throw depends();
  for (const w of [a.where].flat().filter((x: any) => x?.field)) {
    const cell = String(w.cell ?? '').trim(), asked = cell.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/); if (String(w.field).startsWith('@') || (asked && !/^GROUP:/i.test(asked[2]) && isFormulaArg(asked[2], asked[1]))) throw depends();
    for (const [, name] of cell.matchAll(/GROUP:\s*([^,;\]"']+)/gi)) {
      const g = name.trim(), held = Object.values(project?.sets || {}).filter(s => s.groups?.[g]); if (!held.length) throw new ValidationError(`Broken when: the group "${g}" of the total "${path.slice(1)}" is in no list`);
      groups[g] = [...new Set(held.flatMap(s => (s.groups![g] || []).map(String)))];
    }
  }
  return a;
}

/** words: the data fields of the project (wordPaths); made: what the steps of the products work out. unknown: words that are neither. */
export function readsOf(when: string, words: Known, made: string[] = []): { reads: Reads; unknown: string[] } {
  if (!when.trim()) throw new ValidationError('Say when the limit is broken');
  if (when.toLowerCase().includes(OF_THIS)) throw new ValidationError(`Broken when: a limit cannot read a setting ("…${OF_THIS}"), because the people it limits can change it`);
  const plain = when.replace(TEXT, '""');
  for (const m of plain.matchAll(/@[\p{L}_][\p{L}\p{M}\w.-]*/gu)) if (!words.some(p => p[0] === '@' && plain.startsWith(p, m.index))) throw new ValidationError(`Broken when: "${m[0]}" is not a total of this project`);
  const all = words.types || {}, results = [...made, ...RUN_WORDS, ...ANSWER]; const code = checked(when, [...words, ...results], all);
  const read = wordsIn(code, '__get'), blanks = wordsIn(code, '__blank'), used = [...new Set([...read, ...blanks])]; if (!used.length) throw new ValidationError('Broken when: name a data field or a result');
  // a text or a date by itself says neither yes nor no, and an enforced limit that cannot be answered stops every decision
  const alone = copiedWord(code); if (alone !== null && ['text', 'date'].includes(all[alone])) throw new ValidationError(`Broken when: compare "${alone}" with a value`);
  const totals: Record<string, any> = {}, groups: Record<string, string[]> = {};
  for (const w of used) if (w.startsWith('@')) { if (words.project?.aggs?.[w]) totals[w] = totalOf(w, words.project, groups); else if (!words.includes(w)) throw new ValidationError(`Broken when: "${w}" is not a total of this project`); }
  const reads: Reads = { words: used, types: Object.fromEntries(used.filter(w => w in all).map(w => [w, all[w]])), blanks, ...(Object.keys(totals).length && { totals }), ...(Object.keys(groups).length && { groups }) };
  const known = new Set([...words, ...results]);
  return { reads, unknown: used.filter(w => !known.has(w) && !words.some(p => p.startsWith(`${w}.`) || w.startsWith(`${p}.`))) };
}
/** Asked again before it goes live: it is worked out with nothing but what is kept in it. */
export const assertReadable = (l: LimitContent) => { checked(l.when, l.reads.words, l.reads.types); };

/** The limits as the last step of a plan (sim-plan.ts). A step of a kind of its own: an engine from before it refuses the plan instead of leaving the limits out.
 *  The code is made with the words approved with the limit and no others, as for a live decision. */
export function limitsStep(limits: Limit[], o: { made?: string[]; outcomes: OutcomeRow[] | null; now?: Date }): { step?: any; why?: string } {
  const on = limits.filter(l => inForce(l, o.now)); if (!on.length) return {};
  const total = on.find(l => l.reads.totals); if (total) return { why: `the limit "${total.name}" uses a total over a list` };
  const ranks = ranksOf(o.outcomes);
  try {
    return { step: { kind: 'limits', name: 'Limits', ranks, limits: on.map(l => {
      const enforce = l.effect === 'enforce' && !!l.reason, r = l.reason;
      return { id: l.id, code: codeOf(l.when, l.reads.words, l.reads.types), types: l.reads.types, needs: needsOf(l, o.made), enforce,
        ...(enforce && r && { rank: ranks[r.outcome.trim().toLowerCase()] ?? 2, reason: r.code, text: r.text, outcome: r.outcome, sent: r.result || sentAs(o.outcomes, r.outcome), priority: r.priority }) };
    }) } };
  } catch (e: any) { return { why: `a limit cannot be read (${e?.message || e})` }; }
}
