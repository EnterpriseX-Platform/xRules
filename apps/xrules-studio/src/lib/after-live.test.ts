// npx tsx --test src/lib/after-live.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/react-query';
import { afterGoLive } from './after-live';

test('what is live and what comes next is read again, by id, by short name and for all projects; the rest is kept', () => {
  const qc = new QueryClient();
  const again = [['journey', 't1', 'x'], ['home'], ['releases', 'p1'], ['releases-page', 'loans', 'size=20'], ['environments', 'p1'], ['topic', 't1'], ['topics', '_all'], ['reviews', 'p1'], ['reviews', 'counts', '_all'], ['units', 'p1']];
  const kept = [['tenant'], ['vocab', 'p1'], ['ex-q', {}], ['topic-links', 't1', 'a']];
  for (const k of [...again, ...kept]) qc.setQueryData(k, 1);
  afterGoLive(qc, 'p1'); const stale = (k: unknown[]) => qc.getQueryState(k)?.isInvalidated;
  assert.deepEqual(again.filter(k => !stale(k)), []); assert.deepEqual(kept.filter(stale), []); qc.clear();
});
