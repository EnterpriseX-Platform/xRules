// npx tsx --test src/components/help/Guide.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { findSections, linksOf, marked, readGuide, slugOf } from '@/lib/guide';

const docs = join(__dirname, '../../../../../docs'); const md = readFileSync(join(docs, 'user-guide.md'), 'utf8');
const guide = readGuide(md);

test('every link of the guide leads to a heading of it, and the page draws every section', () => {
  const ids = guide.sections.map(s => s.id); assert.ok(ids.length >= 5); assert.equal(new Set(ids).size, ids.length);
  const links = linksOf(md); assert.ok(links.length >= ids.length);
  for (const l of links) assert.ok(l.startsWith('#') ? ids.includes(l.slice(1)) : /^https:\/\//.test(l), `${l} leads nowhere`);
  for (const id of ids) assert.ok(links.includes(`#${id}`), `${id} is not in the list at the top of the guide`);
  for (const s of guide.sections) assert.ok(s.text.length > 100, s.title);
});
test('nothing of the way the guide is written is left in what is shown', () => {
  const text = guide.sections.map(s => s.text).join(' '); assert.doesNotMatch(text, /`|\*\*|\]\(|---|^\s*#/m);
});
test('an address is made as the hosts of the file make it', () => { assert.equal(slugOf('When does a change reach callers?'), 'when-does-a-change-reach-callers'); });
test('a list keeps its numbers, its inner list and its bold text', () => {
  const g = readGuide('# G\nHello\n\n- [A](#a)\n\n## A\n\n1. One **bold**.\n   - in\n   - too\n2. Two\n\nAfter');
  assert.deepEqual(g.intro, [{ kind: 'p', bits: [{ text: 'Hello' }] }]);
  const [list, after] = g.sections[0].blocks as any[]; assert.equal(list.ordered, true); assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[0].bits, [{ text: 'One ' }, { text: 'bold', bold: true }, { text: '.' }]); assert.equal(list.items[0].under[0].items.length, 2); assert.equal(after.bits[0].text, 'After');
});
test('the search takes words in any order and any case, and characters as they are', () => {
  assert.deepEqual(findSections(guide.sections, 'LIVE release put').map(s => s.id).includes('put-a-release-live'), true); assert.deepEqual(findSections(guide.sections, 'zebra'), []);
  assert.deepEqual(marked('Roll back (now)', '('), [{ text: 'Roll back ', hit: false }, { text: '(', hit: true }, { text: 'now)', hit: false }]);
});

test('the page is made from the one file in docs', async () => {
  const { default: HelpPage, dynamic } = await import('@/app/(app)/help/page'); assert.equal((HelpPage() as any).props.text, md); assert.equal(dynamic, 'force-static');
});
test('every image of the Studio is built with the guide in it', () => {
  for (const f of ['apps/xrules-studio/Dockerfile', 'deploy/docker/studio.Dockerfile', 'deploy/uat/web.Dockerfile']) {
    const s = readFileSync(join(docs, '..', f), 'utf8'), copy = s.indexOf('COPY docs/user-guide.md ./docs/user-guide.md'); assert.ok(copy > 0 && copy < s.indexOf('npm run build'), f);
  }
});

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/acme/help#put-a-release-live' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
test('the page: contents, search, and a link to a section the search had hidden', async t => {
  const { createRoot } = await import('react-dom/client'); const { Guide } = await import('./Guide');
  const went: string[] = []; dom.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { went.push(this.id); };
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); dom.window.close(); });
  await act(async () => { root.render(<Guide text={md} />); });
  const all = (s: string) => Array.from(document.querySelectorAll(s)); const heads = () => all('section h2').map(x => x.id);
  assert.deepEqual(went, ['put-a-release-live']); assert.equal(document.querySelector('h1')!.textContent, 'Help');
  assert.deepEqual(all('nav a').map(a => a.getAttribute('href')), guide.sections.map(s => `#${s.id}`)); assert.deepEqual(heads(), guide.sections.map(s => s.id));
  const type = async (v: string) => act(async () => { const i = document.querySelector('input')!; Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(i, v); i.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
  await type('withdraw'); assert.deepEqual(heads(), ['decide-on-a-change']); assert.equal(document.querySelector('mark')!.textContent, 'Withdraw');
  await act(async () => { (document.querySelector('section a[href="#when-does-a-change-reach-callers"]') as HTMLElement).click(); });
  assert.equal(went[went.length - 1], 'when-does-a-change-reach-callers'); assert.equal(heads().length, guide.sections.length); assert.equal(dom.window.location.pathname + dom.window.location.hash, '/acme/help#when-does-a-change-reach-callers');
  await type('zebra'); assert.match(document.querySelector('nav')!.textContent!, /Nothing in the guide about "zebra"/); assert.deepEqual(heads(), []);
});
