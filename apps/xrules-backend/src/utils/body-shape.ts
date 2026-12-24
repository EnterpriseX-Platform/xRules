// A request body sent flat or nested, put into the shape the API declares. Only for an API that chose it (x-body in the request
// schema of its operation, so the choice is a change of the contract: drafted, approved, exported and compared like the fields).
//   declared: { Application: { Id }, Applicant: { Age } }
//   taken:    { "Application.Id": 1, "Applicant.Age": 30 }, { "Id": 1, "Age": 30 } and { input: { … any of these } }
// A name is taken as it is written. A name without its object works only when one place has it and the body names no object.
// What the API does not declare stays where it was sent, and the schema is checked afterwards as before.
import { isDeepStrictEqual } from 'node:util';
import { deref } from './jsonschema.js';

export const BODY_MARK = 'x-body';
const BOTH = 'flat-or-nested';
/** Does the request schema of an operation say that both shapes are taken? */
export const takesBoth = (requestSchema: any) => requestSchema?.[BODY_MARK] === BOTH;
/** A request schema that is made again (from the test cases of its product) keeps the choice that was made for the old one. */
export const keepChoice = <S extends object>(next: S, was: any): S => (takesBoth(was) ? { ...next, [BODY_MARK]: BOTH } : next);
/** What the API description says about it. */
export const BOTH_SAID = 'Send the fields as shown. Dotted names and nested objects are both accepted.';

type Path = string[];
export interface Shape { fields: Map<string, Path>; objects: Map<string, Path>; within: Set<string>; first: Set<string>; bare: Map<string, string[]> }
export type Problem = { field: string; message: string };
const isObj = (v: any): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Where each field of a request schema belongs; null when it declares none, or leaves the choice between several shapes. */
export function shapeOf(schema: any, components: any = {}): Shape | null {
  const s: Shape = { fields: new Map(), objects: new Map(), within: new Set(), first: new Set(), bare: new Map() };
  const open = (n: any) => isObj(n.properties) && !n.oneOf && !n.anyOf && !n.allOf;
  const walk = (node: any, path: Path, above: any[]) => {
    const n = deref(node, components); const name = path.join('.');
    if (!open(n) || above.includes(n) || path.length > 10) { if (!s.fields.has(name)) s.fields.set(name, path); return; }
    if (path.length) s.objects.set(name, path);
    for (const [k, v] of Object.entries<any>(n.properties)) if (k !== '__proto__') walk(v, [...path, k], [...above, n]);
  };
  const root = deref(schema, components); if (!open(root) || !Object.keys(root.properties).length) return null;
  walk(root, [], []);
  for (const name of [...s.fields.keys(), ...s.objects.keys()]) {
    const parts = name.split('.'); for (let i = 1; i < parts.length; i++) s.within.add(parts.slice(0, i).join('.'));
    if (parts.length > 1) { s.first.add(parts[0]); if (s.fields.has(name)) { const k = parts[parts.length - 1]; s.bare.set(k, [...(s.bare.get(k) || []), name]); } }
  }
  for (const [name, p] of s.objects) if (p.length === 1) s.first.add(name);
  return s;
}

/** The body as the API declares it, or what keeps it from being put there. The body that was given is not changed. `params`: names of the path, which may stand beside the fields. */
export function fitBody(shape: Shape, body: any, params: string[] = []): { body: any } | { problems: Problem[] } {
  if (body === undefined || body === null) return { body: {} };
  if (!isObj(body)) return { problems: [{ field: '(body)', message: 'must be an object' }] };
  // { input: { … } }, as rules are called: opened when `input` is no field of this API
  const wrapped = isObj(body.input) && !shape.fields.has('input') && !shape.objects.has('input') && !shape.within.has('input') && Object.keys(body).every(k => k === 'input' || params.includes(k));
  const parts: any[] = wrapped ? [body.input, Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'input'))] : [body];
  const byName = !parts.some(p => Object.keys(p).some(k => shape.first.has(k.split('.')[0])));
  const out: Record<string, any> = {}; const problems: Problem[] = [];
  const twice = (name: string) => { if (!problems.some(p => p.field === name)) problems.push({ field: name, message: 'was sent twice with different values' }); };
  /** The object at a place, made when it is not there; null when something else is. */
  const room = (path: Path): any => { let at: any = out; for (const k of path) { if (!has(at, k)) at[k] = {}; if (!isObj(at[k])) return null; at = at[k]; } return at; };
  const put = (path: Path, value: any, name: string) => {
    const at = room(path.slice(0, -1)), last = path[path.length - 1];
    if (at && !has(at, last)) at[last] = value; else if (!at || !isDeepStrictEqual(at[last], value)) twice(name);
  };
  const walk = (o: Record<string, any>, above: string, home: Path) => {
    for (const [k, v] of Object.entries(o)) {
      if (k === '__proto__') continue; const name = above ? `${above}.${k}` : k;
      const field = shape.fields.get(name); if (field) { put(field, v, name); continue; }
      const object = shape.objects.get(name);
      if (object || shape.within.has(name)) {
        if (!isObj(v)) { put(object || [...home, k], v, name); continue; }
        const place = object || [...home, k]; if (Object.keys(v).length) walk(v, name, place); else if (!room(place)) twice(name);
        continue;
      }
      const homes = !above && byName && !params.includes(k) ? shape.bare.get(k) || [] : [];
      if (homes.length > 1) problems.push({ field: k, message: `is in ${homes.map(h => h.slice(0, -k.length - 1)).join(' and ')}: write ${homes.join(' or ')}` });
      else put(homes.length ? shape.fields.get(homes[0])! : [...home, k], v, homes[0] || name);
    }
  };
  for (const p of parts) walk(p, '', []);
  return problems.length ? { problems } : { body: out };
}
