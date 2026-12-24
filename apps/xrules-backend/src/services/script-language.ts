// The language a script rule is written in. A script always ran as JavaScript, whatever its definition said: a rule written in
// something else would answer wrongly or fail in front of a customer. What is not known is refused where a rule is stored.
import { ValidationError } from '../utils/errors.js';

/** no language, and a rule written as a sentence, are JavaScript as well */
const RUNS = new Set(['javascript', 'js', 'rule-sentence']);
const nameOf = (def: any) => String(def?.language ?? '').trim();
const known = (def: any) => !nameOf(def) || RUNS.has(nameOf(def).toLowerCase());

/** Refuses a script in a language that does not run here: on create, save, import and publish. */
export function assertScriptLanguage(type: any, definition: any, what = 'A script rule') {
  if (String(type || '').toUpperCase() === 'SCRIPT' && !known(definition)) throw new ValidationError(`${what} is written in ${nameOf(definition).slice(0, 40)}: only JavaScript runs here`);
}
/** When it runs: a name nobody checked before ran as JavaScript and still does; Python text is no JavaScript and is told as what it is. */
export function assertRuns(def: any) {
  if (/^python/i.test(nameOf(def))) throw new Error('This script is written in Python: only JavaScript runs here');
}
