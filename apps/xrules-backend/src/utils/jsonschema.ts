// JSON Schema helpers for the field-level API spec: shared components ($ref), flattening to field rows, the diff between
// two versions with breaking changes marked, and the error list a 400 answer carries.

export type Field = { path: string; type?: string; format?: string; required: boolean; nullable: boolean; enum?: any[]; minimum?: number; maximum?: number;
  minLength?: number; maxLength?: number; pattern?: string; default?: any; deprecated?: boolean; description?: string; example?: any };

const REF = '#/components/schemas/';

/** Resolve one $ref against the API's components (one level at a time). */
export function deref(s: any, components: any): any {
  let x = s; let n = 0;
  while (x && typeof x === 'object' && typeof x.$ref === 'string' && x.$ref.startsWith(REF) && n++ < 10) x = components?.[x.$ref.slice(REF.length)] ?? {};
  return x || {};
}

/** A schema ready for Ajv: components moved under $defs, refs pointed there, OpenAPI 3.0 `nullable` turned into type lists. */
export function forAjv(schema: any, components: any): any {
  const fix = (v: any): any => {
    if (Array.isArray(v)) return v.map(fix);
    if (!v || typeof v !== 'object') return v;
    const o: any = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === '$ref' && typeof x === 'string' && x.startsWith(REF)) o.$ref = `#/$defs/${x.slice(REF.length)}`;
      else if (k === 'example' || k === 'nullable' || k.startsWith('x-')) continue;
      else o[k] = fix(x);
    }
    if (v.nullable === true && typeof o.type === 'string') o.type = [o.type, 'null'];
    if (v.nullable === true && Array.isArray(o.enum) && !o.enum.includes(null)) o.enum = [...o.enum, null];
    return o;
  };
  const out = fix(schema || {});
  const defs = Object.fromEntries(Object.entries(components || {}).map(([k, v]) => [k, fix(v)]));
  return Object.keys(defs).length ? { ...out, $defs: { ...(out.$defs || {}), ...defs } } : out;
}

/** OpenAPI 3.1 form of a schema (nullable → type list, example → examples; refs stay as #/components/schemas/…). */
export function to31(v: any): any {
  if (Array.isArray(v)) return v.map(to31);
  if (!v || typeof v !== 'object') return v;
  const o: any = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === 'nullable') continue;
    if (k === 'example') { o.examples = [x]; continue; }
    if (k === 'x-range' || k === 'x-values' || k === 'x-body') continue;
    o[k] = to31(x);
  }
  if (v.nullable === true && typeof o.type === 'string') o.type = [o.type, 'null'];
  return o;
}

const typeOf = (s: any) => (Array.isArray(s.type) ? s.type.filter((t: string) => t !== 'null')[0] : s.type) || (s.anyOf || s.oneOf ? 'any' : s.properties ? 'object' : s.items ? 'array' : undefined);
const nullableOf = (s: any) => s.nullable === true || (Array.isArray(s.type) && s.type.includes('null'));

/** Every field of a schema as a row: path uses dots for objects and [] for array items. */
export function flatten(schema: any, components: any = {}, prefix = '', required = true): Field[] {
  const s = deref(schema, components);
  const out: Field[] = [];
  const walk = (node: any, path: string, req: boolean) => {
    const n = deref(node, components);
    const t = typeOf(n);
    if (path) out.push({ path, type: t, format: n.format, required: req, nullable: nullableOf(n), enum: n.enum, minimum: n.minimum, maximum: n.maximum,
      minLength: n.minLength, maxLength: n.maxLength, pattern: n.pattern, default: n.default, deprecated: n.deprecated, description: n.description,
      example: n.example ?? (Array.isArray(n.examples) ? n.examples[0] : undefined) });
    if (n.properties) for (const [k, v] of Object.entries(n.properties)) walk(v, path ? `${path}.${k}` : k, (n.required || []).includes(k));
    if (t === 'array' && n.items) walk(n.items, `${path}[]`, true);
  };
  walk(s, prefix, required);
  return out;
}

export type Change = { side: 'request' | 'response'; op: string; path: string; change: string; breaking: boolean };

/** What changed between two versions of an operation's schemas; breaking = a caller that worked before may now fail. */
export function diff(op: string, before: { request?: any; response?: any; components?: any }, after: { request?: any; response?: any; components?: any }): Change[] {
  const out: Change[] = [];
  for (const side of ['request', 'response'] as const) {
    if (side === 'request' && before.request?.['x-body'] !== after.request?.['x-body']) out.push({ side, op, path: '(body)', change: after.request?.['x-body'] ? 'may be sent flat or nested' : 'must be sent in the shape shown', breaking: !after.request?.['x-body'] });
    const a = new Map(flatten(before[side] || {}, before.components).map(f => [f.path, f]));
    const b = new Map(flatten(after[side] || {}, after.components).map(f => [f.path, f]));
    const add = (path: string, change: string, breaking: boolean) => out.push({ side, op, path, change, breaking });
    for (const [p, f] of a) {
      const g = b.get(p);
      if (!g) { add(p, 'removed', side === 'response' || f.required); continue; }
      if ((f.type || '') !== (g.type || '')) add(p, `type ${f.type || 'any'} → ${g.type || 'any'}`, true);
      if (f.required !== g.required) add(p, g.required ? 'now required' : 'now optional', side === 'request' ? g.required : !g.required);
      if (f.nullable !== g.nullable) add(p, g.nullable ? 'may now be null' : 'may no longer be null', side === 'request' ? !g.nullable : g.nullable);
      if (JSON.stringify(f.enum || null) !== JSON.stringify(g.enum || null)) {
        const lost = (f.enum || []).filter((x: any) => !(g.enum || []).includes(x)); const gained = (g.enum || []).filter((x: any) => !(f.enum || []).includes(x));
        add(p, `values${lost.length ? ` − ${lost.join(', ')}` : ''}${gained.length ? ` + ${gained.join(', ')}` : ''}`, side === 'request' ? lost.length > 0 || (!f.enum && !!g.enum) : gained.length > 0);
      }
      const tighter = (k: 'minimum' | 'minLength', K: 'maximum' | 'maxLength') => (g[k] ?? -Infinity) > (f[k] ?? -Infinity) || (g[K] ?? Infinity) < (f[K] ?? Infinity);
      if (f.minimum !== g.minimum || f.maximum !== g.maximum) add(p, `range ${f.minimum ?? '…'}–${f.maximum ?? '…'} → ${g.minimum ?? '…'}–${g.maximum ?? '…'}`, side === 'request' && tighter('minimum', 'maximum'));
      if (f.minLength !== g.minLength || f.maxLength !== g.maxLength) add(p, `length ${f.minLength ?? '…'}–${f.maxLength ?? '…'} → ${g.minLength ?? '…'}–${g.maxLength ?? '…'}`, side === 'request' && tighter('minLength', 'maxLength'));
      if ((f.pattern || '') !== (g.pattern || '')) add(p, 'pattern changed', side === 'request' && !!g.pattern);
      if ((f.format || '') !== (g.format || '')) add(p, `format ${f.format || '—'} → ${g.format || '—'}`, side === 'request' && !!g.format);
      if (!f.deprecated && g.deprecated) add(p, 'deprecated', false);
      if ((f.description || '') !== (g.description || '') || JSON.stringify(f.example) !== JSON.stringify(g.example) || JSON.stringify(f.default) !== JSON.stringify(g.default)) add(p, 'description, example or default', false);
    }
    for (const [p, g] of b) if (!a.has(p)) add(p, g.required ? 'added (required)' : 'added', side === 'request' && g.required);
  }
  return out;
}

/** Ajv errors as one row per field: { field, message, expected }. */
export function fieldErrors(errors: any[] | null | undefined) {
  return (errors || []).map((e: any) => {
    const base = String(e.instancePath || '').replace(/^\//, '').replace(/\/(\d+)(?=\/|$)/g, '[$1]').replace(/\//g, '.');
    const field = e.keyword === 'required' ? (base ? `${base}.` : '') + e.params?.missingProperty : base || '(body)';
    const message = e.keyword === 'required' ? 'is required'
      : e.keyword === 'type' ? `must be ${e.params?.type}`
      : e.keyword === 'enum' ? `must be one of ${(e.params?.allowedValues || []).map((x: any) => JSON.stringify(x)).join(', ')}`
      : e.keyword === 'additionalProperties' ? `has an unknown field ${e.params?.additionalProperty}` : e.message;
    return { field, message, keyword: e.keyword };
  });
}
