// @ts-check
/**
 * The Postgres backend of the IdP store (store.mjs): one table, xrules_identity.oidc_store, in the xRules database
 * (its own schema; created at start from migrations/001_store.sql). Times are the database's: a row's expires_at is
 * now() + its lifetime when it is written, and a read never returns an expired row. Every query is parameterised;
 * nothing here logs a value.
 */
import pg from "pg";

/** @typedef {import("./store.mjs").Row} Row @typedef {import("./store.mjs").Backend} Backend */

const COLUMNS = "model, id_hash, payload, grant_hash, uid_hash, account_id, sid_hashes, expires_at, consumed_at";
const LIVE = "(expires_at is null or expires_at > now())";

/** @param {any} r @returns {Row} */
function rowOf(r) {
  return {
    model: r.model,
    idHash: r.id_hash,
    payload: r.payload,
    grantHash: r.grant_hash ?? null,
    uidHash: r.uid_hash ?? null,
    accountId: r.account_id ?? null,
    sidHashes: r.sid_hashes ?? [],
    expiresAt: r.expires_at ? new Date(r.expires_at).getTime() : null,
    consumedAt: r.consumed_at ? new Date(r.consumed_at).getTime() : null,
  };
}

/**
 * @param {{ connectionString?: string, pool?: import("pg").Pool, max?: number, statementTimeoutMs?: number, log?: (o: Record<string, unknown>) => void }} o
 * @returns {Backend}
 */
export function pgBackend(o) {
  const log = o.log ?? (() => {});
  const pool =
    o.pool ??
    new pg.Pool({
      connectionString: o.connectionString,
      max: o.max ?? 5,
      application_name: "xrules-identity",
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30_000,
      statement_timeout: o.statementTimeoutMs ?? 5000,
    });
  // An idle client that loses its connection must not take the process down; the next query reports it.
  pool.on("error", (e) => log({ level: "warn", msg: "store: a database connection was lost", error: e instanceof Error ? e.name : "error" }));
  /** @param {string} text @param {unknown[]} values */
  const q = (text, values) => pool.query(text, values);

  return {
    kind: "postgres",
    async put(r) {
      await q(
        `insert into xrules_identity.oidc_store (${COLUMNS})
         values ($1, $2, $3, $4, $5, $6, $7::bytea[],
                 case when $8::integer is null then null else now() + make_interval(secs => $8::integer) end,
                 case when $9::bigint is null then null else to_timestamp($9::bigint) end)
         on conflict (model, id_hash) do update set
           payload = excluded.payload, grant_hash = excluded.grant_hash, uid_hash = excluded.uid_hash,
           account_id = excluded.account_id, sid_hashes = excluded.sid_hashes, expires_at = excluded.expires_at,
           consumed_at = excluded.consumed_at`,
        [r.model, r.idHash, r.payload, r.grantHash, r.uidHash, r.accountId, r.sidHashes, r.expiresIn, r.consumed],
      );
    },
    async get(model, idHash) {
      const { rows } = await q(`select ${COLUMNS} from xrules_identity.oidc_store where model = $1 and id_hash = $2 and ${LIVE}`, [model, idHash]);
      return rows[0] ? rowOf(rows[0]) : undefined;
    },
    async getByUid(model, uidHash) {
      const { rows } = await q(`select ${COLUMNS} from xrules_identity.oidc_store where model = $1 and uid_hash = $2 and ${LIVE} limit 1`, [model, uidHash]);
      return rows[0] ? rowOf(rows[0]) : undefined;
    },
    async consume(model, idHash) {
      await q("update xrules_identity.oidc_store set consumed_at = coalesce(consumed_at, now()) where model = $1 and id_hash = $2", [model, idHash]);
    },
    async remove(model, idHash) {
      await q("delete from xrules_identity.oidc_store where model = $1 and id_hash = $2", [model, idHash]);
    },
    async removeByGrant(model, grantHash) {
      await q("delete from xrules_identity.oidc_store where model = $1 and grant_hash = $2", [model, grantHash]);
    },
    async sessionBySid(sidHash) {
      const { rows } = await q(`select ${COLUMNS} from xrules_identity.oidc_store where model = 'Session' and sid_hashes @> array[$1::bytea] and ${LIVE} limit 1`, [sidHash]);
      return rows[0] ? rowOf(rows[0]) : undefined;
    },
    async rowsByAccount(model, accountId) {
      const { rows } = await q(`select ${COLUMNS} from xrules_identity.oidc_store where model = $1 and account_id = $2 and ${LIVE}`, [model, accountId]);
      return rows.map(rowOf);
    },
    async removeByAccount(models, accountId) {
      const r = await q("delete from xrules_identity.oidc_store where model = any($1::text[]) and account_id = $2", [[...models], accountId]);
      return r.rowCount ?? 0;
    },
    async sweep() {
      const r = await q("delete from xrules_identity.oidc_store where expires_at is not null and expires_at <= now()", []);
      return r.rowCount ?? 0;
    },
    async ping() {
      try {
        await q("select 1 from xrules_identity.oidc_store limit 1", []);
        return true;
      } catch {
        return false;
      }
    },
    async dump() {
      const { rows } = await q(`select ${COLUMNS} from xrules_identity.oidc_store order by model, id_hash`, []);
      return rows.map(rowOf);
    },
    async close() {
      if (!o.pool) await pool.end();
    },
  };
}
