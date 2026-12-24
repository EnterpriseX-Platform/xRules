// A sample of a data set, or of a file that was uploaded for a run, as a data set of its own: the first rows or any of them, all or those in a segment of the project.
// A sample of recorded decisions is one of them too: its rows keep their keys and what was answered, so the same people may read them and they go when the decisions do
// (decision-cases.ts, decision-cleanup.ts). A sample of rows that were worked out from decisions goes as a whole.
import crypto from 'node:crypto';
import { keyOf } from '../data/expr.js';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertEdit } from '../services/_access.js';
import { assertViewItem } from '../services/view.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { changeOrigin, originOf, productsOf, type SetOrigin } from './decision-cases.js';
import { goneOf } from './decision-cleanup.js';
import { behind, MAX_ROWS } from './decision-sets.js';
import { matches } from './segment-match.js';
import { named, readsPersonal, seesInputs, SMALLEST, tooFew } from './segments.js';

const ROWS = 5_000, PAGE = 5_000;
/** So many rows of the source are looked at, from the first on. */
const LOOKED = 1_000_000;
type Row = { idx: number; data: any; key?: string; answer?: any };

const blank = (v: any) => v === null || v === undefined || v === '';
function number(v: any, usual: number, what: string, most?: number) {
  if (blank(v)) return usual; const n = Number(v);
  if (!Number.isInteger(n) || (most !== undefined && (n < 1 || n > most))) throw new ValidationError(most === undefined ? `${what} must be a whole number` : `${what} must be between 1 and ${most.toLocaleString('en-US')}`);
  return n;
}
/** The rows of a data set as they are kept, with their keys and answers, or made on read. */
async function* rowsOf(snapshotId: string, stored: boolean, total: number): AsyncGenerator<Row[]> {
  const { readRows } = await import('./simulation.js');
  for (let at = 0; at < total; at += PAGE) {
    const to = Math.min(at + PAGE, total);
    yield stored ? await prisma.datasetRow.findMany({ where: { snapshotId, idx: { gte: at, lt: to } }, orderBy: { idx: 'asc' }, select: { idx: true, key: true, data: true, answer: true } }) : await readRows(snapshotId, at, to);
  }
}
function* cut(rows: any[]): Generator<Row[]> { for (let i = 0; i < rows.length; i += PAGE) yield rows.slice(i, i + PAGE).map((data, k) => ({ idx: i + k, data })); }

/** Takes rows page by page and keeps so many of those that fit. */
function sampler(fits: (data: any) => boolean, rows: number, random: boolean, seed: number, toTheEnd: boolean) {
  let kept: (Row & { by: string })[] = []; const s = { looked: 0, found: 0, more: false };
  const least = () => { kept = kept.sort((a, b) => (a.by < b.by ? -1 : 1)).slice(0, rows); };
  return {
    /** false = it has enough. */
    page(list: Row[]): boolean {
      for (const r of list) {
        s.looked++; if (!r.data || typeof r.data !== 'object' || !fits(r.data)) continue;
        s.found++; if (random) kept.push({ ...r, by: crypto.createHash('sha1').update(`${seed}|${r.idx}`).digest('hex') }); else if (kept.length < rows) kept.push({ ...r, by: '' });
      }
      if (random && kept.length > rows * 2 + PAGE) least();
      if (s.looked >= LOOKED || (!random && !toTheEnd && s.found > rows)) { s.more = true; return false; }
      return true;
    },
    /** In the order of the source; the same seed takes the same rows. */
    done(): typeof s & { chosen: Row[] } { if (random) least(); return { ...s, chosen: kept.sort((a, b) => a.idx - b.idx) }; },
  };
}

export async function sampleSet(body: any, user: AuthUser) {
  const p = await assertEdit(String(body?.projectId ?? ''), user, 'data'); const name = String(body?.name ?? '').trim().slice(0, 200); if (!name) throw new ValidationError('Name the data set');
  if (blank(body.dataset) === blank(body.fileId)) throw new ValidationError('Choose the data set or the file to take rows from');
  if (!blank(body.pick) && !['first', 'random'].includes(body.pick)) throw new ValidationError('pick must be first or random');
  const rows = number(body.rows, ROWS, 'Rows', MAX_ROWS), seed = number(body.seed, 42, 'The seed'), random = body.pick === 'random';
  const segment = blank(body.segment) ? undefined : (await named(p.id, [body.segment]))[0];

  const src = blank(body.dataset) ? null : await prisma.dataset.findFirst({ where: { projectId: p.id, slug: String(body.dataset) } });
  const file = blank(body.fileId) ? null : await prisma.simFile.findFirst({ where: { id: String(body.fileId), projectId: p.id }, select: { id: true, name: true, status: true } });
  if (!src && !file) throw new NotFoundError(blank(body.fileId) ? 'Data Set' : 'File'); if (src) await assertViewItem('dataset', src.id, user);
  if (file && file.status !== 'READY') throw new ValidationError('The file is not complete');

  const personal = !!segment && readsPersonal(segment.rules, src?.piiFields) && !(await seesInputs(p.id, user));
  const take = sampler(data => !segment || matches(segment.rules, data), rows, random, seed, personal);
  // asked before the rows are read: a decision that is deleted from now on is seen at the end
  const from = src ? await behind({ projectId: p.id, fromDataset: src.slug }) : null, was = originOf(src), active = src?.activeSnapshotId ?? null;
  const own = !!was && !!active && was.snapshotId === active;                    // the rows are the decisions themselves
  if (file) await (await import('./simulation.js')).streamSource(p.id, { kind: 'file', fileId: file.id }, PAGE, async (list, at) => take.page(list.map((data, k) => ({ idx: at + k, data }))));
  else if (active) {
    const stored = !((await prisma.datasetSnapshot.findUnique({ where: { id: active }, select: { qualityReport: true } }))?.qualityReport as any)?.virtual;
    for await (const list of rowsOf(active, stored, src!.rowCount)) if (!take.page(list)) break;
  } else for (const list of cut(Array.isArray(src?.inline) ? src!.inline as any[] : [])) if (!take.page(list)) break;
  const { chosen, found, looked, more } = take.done();
  if (personal && tooFew(found, looked)) throw new ForbiddenError(`${segment!.name} reads personal data, and fewer than ${SMALLEST} rows are in it or outside it. Somebody who may see the inputs of decisions can take this sample`);
  if (!chosen.length) throw new ValidationError(looked ? 'No row matches' : 'There are no rows to take');

  const base = generateSlug(name); let slug = base, n = 1; while (await prisma.dataset.findUnique({ where: { projectId_slug: { projectId: p.id, slug } } })) slug = `${base}-${n++}`;
  const asked = { ...(segment && { segment: { id: segment.id, name: segment.name } }), pick: random ? 'random' : 'first', ...(random && { seed }) }, days = own ? chosen.map(r => r.key!.split('|')[0]).sort() : [];
  /** What the sample says of its rows (decision-cases.ts, SetOrigin). A plain source is named by its id only: who reads the sample may not see the other one. */
  const origin = (snapshotId?: string): any => {
    if (!was || !from?.span) return { kind: src ? 'dataset' : 'file', ...(src ? { datasetId: src.id } : { file: file!.name }), ...asked, found };
    const of: SetOrigin = { kind: own ? 'decisions' : 'made', topicId: was.topicId, topic: was.topic, ...(productsOf(was).length > 1 && { with: productsOf(was).slice(1) }), datasetId: src!.id, ...asked, found };
    if (!snapshotId) return of;
    return own ? { ...of, snapshotId, oldest: days[0], newest: days[days.length - 1], rows: chosen.length, hidden: was.hidden ?? [], kept: was.kept ?? [] } : { ...of, made: { [snapshotId]: from.span } };
  };
  const ds = await prisma.dataset.create({ data: { projectId: p.id, slug, name, format: 'snapshot', keyFields: src?.keyFields ?? [], piiFields: src?.piiFields ?? [], createdBy: user.email || user.userId, origin: origin() } });
  try {
    const snap = await prisma.datasetSnapshot.create({ data: { datasetId: ds.id, status: 'RUNNING', qualityReport: { sample: true, ...(own && { decisions: true }) } } });
    if (was && from?.span) await changeOrigin(ds.id, () => origin(snap.id));       // before the first row: a server that stops here leaves rows that still go
    for (let i = 0; i < chosen.length; i += 500) await prisma.datasetRow.createMany({ data: chosen.slice(i, i + 500).map((r, k) => ({ snapshotId: snap.id, idx: i + k, key: r.key ?? keyOf(r.data, ds.keyFields), data: r.data, ...(r.answer != null && { answer: r.answer }) })) });
    await prisma.datasetSnapshot.update({ where: { id: snap.id }, data: { status: 'VALIDATED', rowCount: chosen.length } });
    if (was && ((await goneOf(own ? chosen.map(r => ({ id: r.key!.slice(r.key!.indexOf('|') + 1) })) : [])).length || !(await prisma.datasetSnapshot.count({ where: { id: active ?? '' } })) || (await prisma.datasetRow.count({ where: { snapshotId: snap.id } })) !== chosen.length))
      throw new AppError('CONFLICT', 'Some of the decisions behind these rows were deleted while the sample was taken. Take it again', 409);
    await (await import('../data/datasets-runtime.js')).activate(ds.id, snap.id);
    await (await import('../services/governance.service.js')).audit(p.id, user, 'dataset.sample', 'dataset', ds.id, { name, from: src?.name ?? file!.name, ...asked, rows: chosen.length, found });
    return { id: ds.id, slug, name, projectId: p.id, rows: chosen.length, found, looked, more };
  } catch (e) { await prisma.dataset.delete({ where: { id: ds.id } }).catch(() => {}); throw e; }   // none is left by half
}
