// What a test case ran on, part by part: each rule and flow, the steps and settings of the product, every setting, data field, list and
// reason that is read, the models, data sets and enforced limits, the dated lines that held, and the day where something reads it. Kept with
// the result (TestCase.lastResult.parts, lastPass.parts), so that a case that passed before and fails now can say which part is another one
// (case-cause.ts). The parts are taken from the same answers as the marks of ran-on.ts and never change them: a mark says whether a
// result still counts, the parts say why it is another one.
import { OF_THIS } from './product-settings.js';
import { usesGroupsOrReasons } from '../services/table-eval.js';
import type { Body } from './live-use.js';

export type PartKind = 'rule' | 'flow' | 'product' | 'setting' | 'word' | 'list' | 'reason' | 'reasons' | 'model' | 'dataset' | 'limit' | 'lines' | 'missing' | 'day' | 'names';
/** A mark for each part, by partKey. */
export type Parts = Record<string, string>;
/** from: the moment before the content was read. all: everything the answer can depend on is among the parts. whole: one mark for all that the case ran on (ran-on.ts). */
export type Kept = { from: string; all: boolean; whole: string; marks: Parts };

/** aspect: a side of the part that has a mark of its own (the steps and the settings of a product; a list and each of its groups). */
export const partKey = (kind: PartKind, projectId: string, id: string, aspect?: string | null | false) => JSON.stringify([kind, projectId, id, ...(aspect ? [aspect] : [])]);
export function partOf(key: string): { kind: PartKind; projectId: string; id: string; aspect?: string } {
  const [kind, projectId, id, aspect] = JSON.parse(key); return { kind, projectId, id, ...(aspect && { aspect }) };
}

/** The settings that texts name, the longest name first as a run fills them in, and those that their values name in turn. */
export function settingsNamed<S extends { name: string; values: any }>(texts: string[], rows: S[]): S[] {
  const out: S[] = []; let left = rows;
  for (let t = JSON.stringify(texts).toLowerCase(); t;) {
    const hits = left.filter(s => { const k = `${s.name}${OF_THIS}`.toLowerCase(); if (!t.includes(k)) return false; t = t.split(k).join(' '); return true; });
    out.push(...hits); left = left.filter(s => !hits.includes(s)); t = hits.length ? JSON.stringify(hits.map(s => s.values ?? null)).toLowerCase() : '';
  }
  return out;
}

const UNIT = '(?:day|week|month|year)s?';
/** What reads the calendar: "today", "30 days ago", "in 2 months", "WITHIN 30 DAYS", "SINCE MONTH > 3", DAYS(), MONTHS(), YEARS(), pairs of codes with a time, and
 *  the clock of a script. Rather once too often: then the day is named beside what else changed, and never left out. */
const DAY = new RegExp(String.raw`\btoday\b|\b(?:days|months|years)\s*\(|\b${UNIT}\s+(?:ago|since)\b|\bin\s+\d+\s*${UNIT}\b|\b(?:since|within)\s+(?:${UNIT}|-?\d)|_PAIRS?\b|\bnew\s+Date\b|\bDate\s*\.\s*now\b`, 'i');
export const readsDay = (...content: any[]): boolean => content.some(x => DAY.test(JSON.stringify(x ?? null)));

/** A text that gives another answer each time it runs. DATE() of a formula is a function of its value. */
const RESTLESS = /\brandom\b|\bnew\s+Date\b|\bDate\s*[.(]|\bperformance\b/;
/** Does the answer of this one depend on nothing but its parts? A plain table is answered by the rules engine as well, a script, a flow and a model by programs or
 *  systems whose version is no part; a called flow runs another copy. `unset`: its content with the settings taken out of the cells. */
export function onlyParts(b: Body, unset: any): boolean {
  if (b.kind !== 'rule' || RESTLESS.test(JSON.stringify([b.content ?? null, b.vars ?? null]))) return false;
  switch (b.type) { case 'FORMULA': case 'SCORECARD': case 'LOOKUP': return true; case 'DECISION_TREE': return !!b.content?.root; case 'DECISION_TABLE': return usesGroupsOrReasons(unset); default: return false; }
}
