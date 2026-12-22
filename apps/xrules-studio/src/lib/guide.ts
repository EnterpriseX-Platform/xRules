// The user guide (docs/user-guide.md) as the Help page draws it. The guide is written with headings, paragraphs, lists one
// inside another, **bold** and links; nothing else is read, and what is not known stays as text.
export type Bit = { text: string; bold?: boolean; href?: string };
export type Block = { kind: 'p'; bits: Bit[] } | { kind: 'list'; ordered: boolean; items: { bits: Bit[]; under: Block[] }[] };
export type Section = { id: string; title: string; blocks: Block[]; /** all of it as plain text, for the search */ text: string };

/** The address of a heading, made as the hosts of the file make it: "When does it?" → when-does-it */
export const slugOf = (title: string) => title.trim().toLowerCase().replace(new RegExp('[^\\p{L}\\p{N}\\s_-]', 'gu'), '').replace(/\s/g, '-');

export function bitsOf(text: string): Bit[] {
  const out: Bit[] = []; let at = 0;
  for (const m of Array.from(text.matchAll(/\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g))) {
    if (m.index! > at) out.push({ text: text.slice(at, m.index) });
    out.push(m[1] !== undefined ? { text: m[1], bold: true } : { text: m[2], href: m[3] }); at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

const ITEM = /^(\s*)(-|\d+\.)\s+(.*)$/;
function blocksOf(lines: string[]): Block[] {
  const out: Block[] = []; let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim() || /^\s*---+\s*$/.test(lines[i])) { i++; continue; }
    const first = lines[i].match(ITEM);
    if (!first) { const p: string[] = []; while (i < lines.length && lines[i].trim() && !ITEM.test(lines[i])) p.push(lines[i++].trim()); out.push({ kind: 'p', bits: bitsOf(p.join(' ')) }); continue; }
    // a list: its items stand at one depth, and what is further in belongs to the item above it
    const depth = first[1].length, ordered = first[2] !== '-'; const items: { bits: Bit[]; under: Block[] }[] = [];
    while (i < lines.length) {
      const m = lines[i].match(ITEM); if (!m || m[1].length !== depth || (m[2] !== '-') !== ordered) break;
      const inner: string[] = []; i++;
      while (i < lines.length && lines[i].trim() && lines[i].match(/^\s*/)![0].length > depth) inner.push(lines[i++]);
      items.push({ bits: bitsOf(m[3]), under: blocksOf(inner) });
      let next = i; while (next < lines.length && !lines[next].trim()) next++;                 // empty lines between items do not end the list
      if (next > i && next < lines.length && lines[next].match(ITEM)?.[1].length === depth) i = next;
    }
    out.push({ kind: 'list', ordered, items });
  }
  return out;
}
const plain = (bits: Bit[]) => bits.map(b => b.text).join('');
const textOf = (blocks: Block[]): string => blocks.map(b => (b.kind === 'p' ? plain(b.bits) : b.items.map(x => `${plain(x.bits)} ${textOf(x.under)}`).join(' '))).join(' ');

/** `intro`: what stands before the first section. The list of sections in it is left out: the page has its own. */
export function readGuide(md: string): { title: string; intro: Block[]; sections: Section[] } {
  let title = ''; const parts: { title: string; lines: string[] }[] = [{ title: '', lines: [] }];
  for (const line of md.split(/\r?\n/)) {
    const h = line.match(/^(#{1,2})\s+(.*)$/);
    if (h && h[1] === '#') title = h[2].trim(); else if (h) parts.push({ title: h[2].trim(), lines: [] }); else parts[parts.length - 1].lines.push(line);
  }
  const [head, ...rest] = parts; const seen = new Map<string, number>();
  const sections = rest.map(p => { const s = slugOf(p.title), n = seen.get(s) ?? 0; seen.set(s, n + 1); const blocks = blocksOf(p.lines); return { id: n ? `${s}-${n}` : s, title: p.title, blocks, text: textOf(blocks) }; });
  const contents = (b: Block) => b.kind === 'list' && b.items.every(x => x.bits[0]?.href?.startsWith('#'));
  return { title, intro: blocksOf(head.lines).filter(b => !contents(b)), sections };
}

/** Every link of the guide, wherever it stands. */
export const linksOf = (md: string): string[] => Array.from(md.matchAll(/\]\(([^)\s]+)\)/g)).map(m => m[1]);
/** The sections that hold every word of what is typed. */
export function findSections(sections: Section[], q: string): Section[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? sections.filter(s => { const t = `${s.title} ${s.text}`.toLowerCase(); return words.every(w => t.includes(w)); }) : sections;
}
/** A text cut at what is typed, the found parts marked. */
export function marked(text: string, q: string): { text: string; hit: boolean }[] {
  const words = q.split(/\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')); if (!words.length) return [{ text, hit: false }];
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((t, i) => ({ text: t, hit: i % 2 === 1 })).filter(x => x.text);
}
