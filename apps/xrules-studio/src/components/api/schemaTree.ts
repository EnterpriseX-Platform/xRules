// Editing a JSON Schema as a field table: rows from the tree, and pure updates by path (property names; '[]' = array items).
export type Row = { path: string[]; name: string; depth: number; node: any; required: boolean; resolved: any; ref?: string };
const REF = '#/components/schemas/';

export const deref = (n: any, comps: any) => { let x = n; let i = 0; while (x?.$ref?.startsWith?.(REF) && i++ < 10) x = comps?.[x.$ref.slice(REF.length)] || {}; return x || {}; };
export const typeOf = (n: any) => { const t = Array.isArray(n?.type) ? n.type.find((x: string) => x !== 'null') : n?.type; if (t === 'string' && (n.format === 'date' || n.format === 'date-time')) return n.format; if (Array.isArray(n?.enum) && (t === 'string' || !t)) return 'enum'; return t || (n?.properties ? 'object' : n?.items ? 'array' : n?.oneOf || n?.anyOf ? 'any' : 'any'); };
export const isNullable = (n: any) => n?.nullable === true || (Array.isArray(n?.type) && n.type.includes('null'));

export function rows(schema: any, comps: any): Row[] {
  const out: Row[] = [];
  const walk = (node: any, path: string[], depth: number, req: boolean) => {
    const r = deref(node, comps);
    if (path.length) out.push({ path, name: path[path.length - 1], depth, node, required: req, resolved: r, ref: node?.$ref?.startsWith?.(REF) ? node.$ref.slice(REF.length) : undefined });
    if (node?.$ref && path.length) return;                     // a shared schema is edited where it is defined
    for (const [k, v] of Object.entries<any>(r.properties || {})) walk(v, [...path, k], depth + 1, (r.required || []).includes(k));
    if (typeOf(r) === 'array' && r.items) walk(r.items, [...path, '[]'], depth + 1, true);
  };
  walk(schema || { type: 'object', properties: {} }, [], 0, true);
  return out;
}

const clone = (x: any) => JSON.parse(JSON.stringify(x ?? {}));
function parentOf(root: any, path: string[]) { let n = root; for (const k of path.slice(0, -1)) n = k === '[]' ? n.items : n.properties[k]; return n; }

export function getAt(root: any, path: string[]) { let n = root; for (const k of path) n = k === '[]' ? n?.items : n?.properties?.[k]; return n; }

export function setAt(root: any, path: string[], node: any) {
  const r = clone(root); const p = parentOf(r, path); const k = path[path.length - 1];
  if (k === '[]') p.items = node; else { p.properties = p.properties || {}; p.properties[k] = node; }
  return r;
}
export function setRequired(root: any, path: string[], on: boolean) {
  const r = clone(root); const p = parentOf(r, path); const k = path[path.length - 1]; if (k === '[]') return r;
  const req = new Set<string>(p.required || []); on ? req.add(k) : req.delete(k); p.required = Array.from(req); if (!p.required.length) delete p.required; return r;
}
export function remove(root: any, path: string[]) {
  const r = clone(root); const p = parentOf(r, path); const k = path[path.length - 1];
  if (k === '[]') delete p.items; else { delete p.properties[k]; if (p.required) { p.required = p.required.filter((x: string) => x !== k); if (!p.required.length) delete p.required; } }
  return r;
}
export function rename(root: any, path: string[], name: string) {
  const r = clone(root); const p = parentOf(r, path); const k = path[path.length - 1]; if (k === '[]' || !name || name === k || p.properties[name]) return r;
  p.properties = Object.fromEntries(Object.entries(p.properties).map(([a, b]) => [a === k ? name : a, b]));
  if (p.required) p.required = p.required.map((x: string) => (x === k ? name : x));
  return r;
}
export function move(root: any, path: string[], dir: -1 | 1) {
  const r = clone(root); const p = parentOf(r, path); const k = path[path.length - 1]; if (k === '[]') return r;
  const keys = Object.keys(p.properties); const i = keys.indexOf(k); const j = i + dir; if (j < 0 || j >= keys.length) return r;
  [keys[i], keys[j]] = [keys[j], keys[i]]; p.properties = Object.fromEntries(keys.map(x => [x, p.properties[x]])); return r;
}
export function addField(root: any, parentPath: string[], name: string) {
  const r = clone(root.type ? root : { type: 'object', ...root }); const p = parentPath.length ? getAt(r, parentPath) : r;
  if (!p) return r; if (typeOf(p) === 'array') { p.items = p.items || { type: 'object', properties: {} }; return addField(r, [...parentPath, '[]'], name); }
  p.type = p.type || 'object'; p.properties = p.properties || {}; let n = name, i = 1; while (p.properties[n]) n = `${name}${++i}`; p.properties[n] = { type: 'string' }; return r;
}
/** Change the kind of a field: string, integer, number, boolean, date, date-time, enum, object, array. */
export function withType(node: any, t: string) {
  const n = { ...node }; const nul = isNullable(n);
  delete n.format; delete n.enum; delete n.properties; delete n.items; delete n.$ref;
  if (t === 'date' || t === 'date-time') { n.type = 'string'; n.format = t; }
  else if (t === 'enum') { n.type = 'string'; n.enum = node.enum || ['A', 'B']; }
  else if (t === 'object') { n.type = 'object'; n.properties = node.properties || {}; }
  else if (t === 'array') { n.type = 'array'; n.items = node.items || { type: 'string' }; }
  else n.type = t;
  if (nul) n.type = [n.type, 'null'];
  return n;
}
export function withNullable(node: any, on: boolean) {
  const n = { ...node }; delete n.nullable; const t = Array.isArray(n.type) ? n.type.find((x: string) => x !== 'null') : n.type;
  if (t) n.type = on ? [t, 'null'] : t; return n;
}
export function constraints(n: any) {
  const c: string[] = [];
  if (n.minimum != null || n.maximum != null) c.push(`${n.minimum ?? '…'} to ${n.maximum ?? '…'}`);
  if (n.minLength != null || n.maxLength != null) c.push(`length ${n.minLength ?? 0}–${n.maxLength ?? '…'}`);
  if (n.pattern) c.push(`pattern ${n.pattern}`);
  if (Array.isArray(n.enum)) c.push(n.enum.filter((x: any) => x !== null).slice(0, 6).join(' | ') + (n.enum.length > 6 ? ` +${n.enum.length - 6}` : ''));
  if (n.default !== undefined) c.push(`default ${JSON.stringify(n.default)}`);
  return c.join(' · ');
}
