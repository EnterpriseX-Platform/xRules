// The data fields of type date in a compiled formula (expr.ts). JavaScript cannot tell a blank date from a blank number, nor 20250301 from an
// amount, so what depends on the type is written into the code, where the types are known:
//   __days(a, b)   for "a - b" of two dates: the days between them, and no number (blank for a caller) when either is not there;
//   __date("w")    for the word itself, in a condition or a result of a table: its text stays a day, 20250301 is no number. Not beside a "+",
//                  which would join two texts where it added numbers before.
// The simulation in Rust is sent the same code (src/sim/expr.rs), and an engine that does not know these names refuses the plan. The preview of
// a calculation in the Studio does the same for "-" (lib/expr.ts `dateDays`).
const GET = String.raw`__get\("(?:[^"\\]|\\.)*"\)`;
/** A date: a word, or DATE() of one. */
const DATE_IN = String.raw`(?:${GET}|DATE\(\s*${GET}\s*\))`;
// taken only where "a - b" stands by itself: not after another minus, nor beside anything that binds tighter
const PAIR = new RegExp(String.raw`(^|[(,?:[&|<>=])(\s*)(${DATE_IN})\s*-\s*(${DATE_IN})(?=\s*(?:$|[),?:\]&|<>=!+-]))`, 'g');
const WORD = /(?<!\+\s*)__get\(("(?:[^"\\]|\\.)*")\)(?!\s*\+)/g;

/** Compiled code with its dates written as above. cell: a condition or a result of a table; a calculation reads its words by their type already. */
export function dateWords(code: string, isDate: (word: string) => boolean, cell = false): string {
  const isWord = (get: string) => isDate(JSON.parse(get.slice('__get('.length, -1)));
  const is = (x: string) => x.startsWith('DATE') || isWord(x);
  const out = code.includes('-') ? code.replace(PAIR, (all, before, gap, a, b) => (is(a) && is(b) ? `${before}${gap}__days(${a}, ${b})` : all)) : code;
  return cell ? out.replace(WORD, get => (isWord(get) ? get.replace('__get', '__date') : get)) : out;
}
