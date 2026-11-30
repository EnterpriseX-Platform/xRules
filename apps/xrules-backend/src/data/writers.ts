// Write-back: put decision results and published rule bundles into a table of the client's database.
//
// Connections stay read-only unless their config lists `writeTargets` (e.g. ["DEMO.DECISION_RESULTS"]).
// Only those tables can be written, only with INSERT (or upsert on a key), and every value is a bind
// parameter, so a write-back can never run other SQL.
import pg from 'pg';
import type { ResolvedConfig } from './connectors.js';

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;
const COL = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertWritable(rc: ResolvedConfig, table: string) {
  if (!IDENT.test(table)) throw new Error(`"${table}" is not a valid table name`);
  if (!rc.writeTargets.length) throw new Error('This connection is read-only: add the table to its write targets');
  const t = table.toUpperCase();
  if (!rc.writeTargets.some(w => w === t || (!t.includes('.') && w.split('.').pop() === t)))
    throw new Error(`Table ${table} is not in this connection's write targets`);
}

const bindValue = (v: any) => (v === undefined ? null : v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v);
const quote = (n: string) => n.split('.').map(p => `"${p.toLowerCase()}"`).join('.');

/** Insert rows (all with the same columns); with `key`, rows that already exist are updated instead. Returns rows written. */
export async function writeRows(rc: ResolvedConfig, table: string, rows: Record<string, any>[], opts: { key?: string[] } = {}): Promise<number> {
  assertWritable(rc, table);
  if (!rows.length) return 0;
  const cols = Object.keys(rows[0]);
  for (const c of [...cols, ...(opts.key || [])]) if (!COL.test(c)) throw new Error(`"${c}" is not a valid column name`);
  for (const k of opts.key || []) if (!cols.includes(k)) throw new Error(`Key column ${k} has no value`);

  if (rc.type === 'postgres') {
    const c = new pg.Client(rc.cfg.url ? { connectionString: rc.cfg.url } : {
      host: rc.cfg.host, port: Number(rc.cfg.port || 5432), user: rc.cfg.user, password: rc.cfg.password, database: rc.cfg.database,
      ssl: rc.cfg.ssl ? { rejectUnauthorized: false } : undefined,
    });
    await c.connect();
    try {
      await c.query('BEGIN');
      const qc = cols.map(quote).join(', ');
      const upd = opts.key?.length
        ? ` ON CONFLICT (${opts.key.map(quote).join(', ')}) DO UPDATE SET ${cols.filter(x => !opts.key!.includes(x)).map(x => `${quote(x)} = EXCLUDED.${quote(x)}`).join(', ') || `${quote(opts.key[0])} = EXCLUDED.${quote(opts.key[0])}`}`
        : '';
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500);
        const params: any[] = [];
        const values = chunk.map(r => `(${cols.map(col => { params.push(bindValue(r[col])); return `$${params.length}`; }).join(', ')})`).join(', ');
        await c.query(`INSERT INTO ${quote(table)} (${qc}) VALUES ${values}${upd}`, params);
      }
      await c.query('COMMIT');
      return rows.length;
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { await c.end(); }
  }

  if (rc.type === 'oracle') {
    const oracledb: any = (await import('oracledb')).default;
    const connectString = rc.cfg.connectString || `${rc.cfg.host}:${rc.cfg.port || 1521}/${rc.cfg.serviceName || rc.cfg.service || rc.cfg.database}`;
    const c = await oracledb.getConnection({ user: rc.cfg.user, password: rc.cfg.password, connectString });
    try {
      const up = (s: string) => s.toUpperCase();
      const sql = opts.key?.length
        ? `MERGE INTO ${up(table)} t USING (SELECT ${cols.map(x => `:${x} ${up(x)}`).join(', ')} FROM DUAL) s ON (${opts.key.map(k => `t.${up(k)} = s.${up(k)}`).join(' AND ')})
           WHEN MATCHED THEN UPDATE SET ${cols.filter(x => !opts.key!.includes(x)).map(x => `t.${up(x)} = s.${up(x)}`).join(', ')}
           WHEN NOT MATCHED THEN INSERT (${cols.map(up).join(', ')}) VALUES (${cols.map(x => `s.${up(x)}`).join(', ')})`
        : `INSERT INTO ${up(table)} (${cols.map(up).join(', ')}) VALUES (${cols.map(x => `:${x}`).join(', ')})`;
      await c.executeMany(sql, rows.map(r => Object.fromEntries(cols.map(x => [x, bindValue(r[x])]))), { autoCommit: true });
      return rows.length;
    } finally { await c.close(); }
  }
  throw new Error(`Writing to ${rc.type} connections is not supported`);
}

/**
 * Column values for one decision. A spec is a literal or "{{path}}", where path is
 * input.<field>, output.<field>, or one of traceId, trace, runId, topic, version, decidedAt, status, error.
 * Field names may contain dots ("Application.AgeInYear"): the whole rest is tried as one key first.
 */
export function pick(src: any, path: string): any {
  if (src == null) return undefined;
  if (Object.prototype.hasOwnProperty.call(src, path)) return src[path];
  const i = path.indexOf('.');
  if (i < 0) return undefined;
  return pick(src[path.slice(0, i)], path.slice(i + 1));
}

export function renderColumns(columns: Record<string, any>, ctx: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [col, spec] of Object.entries(columns)) {
    const m = typeof spec === 'string' ? spec.match(/^\{\{\s*(.+?)\s*\}\}$/) : null;
    out[col] = m ? pick(ctx, m[1]) : spec;
  }
  return out;
}
