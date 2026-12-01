// A small XML reader for import files (DMN, strategy design exports). Elements, attributes, text, CDATA and the five
// predefined entities plus numeric references; comments, processing instructions and DOCTYPE are skipped.
// Namespace prefixes are kept on the raw name and stripped in `local`.
export type XNode = { name: string; local: string; attrs: Record<string, string>; children: XNode[]; text: string; parent?: XNode };

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
const localOf = (n: string) => (n.includes(':') ? n.slice(n.indexOf(':') + 1) : n);

export function parseXml(src: string): XNode {
  const root: XNode = { name: '#doc', local: '#doc', attrs: {}, children: [], text: '' };
  let cur = root; let i = 0; const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { cur.text += decode(src.slice(i)); break; }
    if (lt > i) cur.text += decode(src.slice(i, lt));
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt); cur.text += src.slice(lt + 9, e < 0 ? n : e); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<?', lt)) { const e = src.indexOf('?>', lt); i = e < 0 ? n : e + 2; continue; }
    if (src.startsWith('<!', lt)) { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
    if (src[lt + 1] === '/') {
      const e = src.indexOf('>', lt); const name = src.slice(lt + 2, e).trim();
      // close up to the matching element (tolerates a stray close tag)
      let c: XNode | undefined = cur; while (c && c.name !== name) c = c.parent;
      if (c && c.parent) cur = c.parent;
      i = e + 1; continue;
    }
    // start tag: scan to '>' outside quotes
    let j = lt + 1; let q = '';
    for (; j < n; j++) { const ch = src[j]; if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
    let body = src.slice(lt + 1, j); const selfClose = body.endsWith('/'); if (selfClose) body = body.slice(0, -1);
    const m = body.match(/^([^\s/>]+)/); const name = m ? m[1] : '';
    const attrs: Record<string, string> = {};
    const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g; let a: RegExpExecArray | null;
    const rest = body.slice(name.length);
    while ((a = re.exec(rest))) attrs[a[1]] = decode(a[3] ?? a[4] ?? '');
    const node: XNode = { name, local: localOf(name), attrs, children: [], text: '', parent: cur };
    cur.children.push(node);
    if (!selfClose) cur = node;
    i = j + 1;
  }
  return root;
}

export const kids = (e: XNode | undefined, local?: string) => (e ? e.children.filter(c => !local || c.local === local) : []);
export const kid = (e: XNode | undefined, local: string) => e?.children.find(c => c.local === local);
export const txt = (e: XNode | undefined) => (e ? e.text.trim() : '');
export function* walk(e: XNode): Generator<XNode> { yield e; for (const c of e.children) yield* walk(c); }
export const all = (e: XNode, local: string) => { const out: XNode[] = []; for (const x of walk(e)) if (x.local === local) out.push(x); return out; };
export const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
