// @ts-check
/**
 * The memory backend of the IdP store (store.mjs): the same contract and the same rows as adapter-pg.mjs, in this
 * process. Allowed only with IDP_STORE=memory said outright (server.mjs logs a warning at start): a restart
 * forgets every sign-in, code and refresh token, so it runs with one replica and is for local runs and tests. A sid
 * it never saw is "unknown" to sessions/check, never "ended",.
 */

/** @typedef {import("./store.mjs").Row} Row @typedef {import("./store.mjs").Backend} Backend */

/** @param {string} model @param {Buffer} idHash */
const keyOf = (model, idHash) => `${model}\u0000${idHash.toString("hex")}`;

/**
 * @param {{ now?: () => number }} [o] now in ms (tests)
 * @returns {Backend}
 */
export function memoryBackend(o = {}) {
  const now = o.now ?? Date.now;
  /** @type {Map<string, Row>} */
  const rows = new Map();
  /** @param {Row | undefined} r */
  const live = (r) => (r && (r.expiresAt === null || r.expiresAt > now()) ? r : undefined);
  /** @param {Row} r */
  const copy = (r) => ({ ...r, sidHashes: [...r.sidHashes] });

  return {
    kind: "memory",
    async put(r) {
      rows.set(keyOf(r.model, r.idHash), {
        model: r.model,
        idHash: Buffer.from(r.idHash),
        payload: Buffer.from(r.payload),
        grantHash: r.grantHash ? Buffer.from(r.grantHash) : null,
        uidHash: r.uidHash ? Buffer.from(r.uidHash) : null,
        accountId: r.accountId,
        sidHashes: r.sidHashes.map((h) => Buffer.from(h)),
        expiresAt: r.expiresIn === null ? null : now() + r.expiresIn * 1000,
        consumedAt: r.consumed === null ? null : r.consumed * 1000,
      });
    },
    async get(model, idHash) {
      const r = live(rows.get(keyOf(model, idHash)));
      return r && copy(r);
    },
    async getByUid(model, uidHash) {
      for (const r of rows.values()) if (r.model === model && r.uidHash?.equals(uidHash) && live(r)) return copy(r);
      return undefined;
    },
    async consume(model, idHash) {
      const r = rows.get(keyOf(model, idHash));
      if (r && r.consumedAt === null) r.consumedAt = now();
    },
    async remove(model, idHash) {
      rows.delete(keyOf(model, idHash));
    },
    async removeByGrant(model, grantHash) {
      for (const [k, r] of rows) if (r.model === model && r.grantHash?.equals(grantHash)) rows.delete(k);
    },
    async sessionBySid(sidHash) {
      for (const r of rows.values()) if (r.model === "Session" && live(r) && r.sidHashes.some((h) => h.equals(sidHash))) return copy(r);
      return undefined;
    },
    async rowsByAccount(model, accountId) {
      return [...rows.values()].filter((r) => r.model === model && r.accountId === accountId && live(r)).map(copy);
    },
    async removeByAccount(models, accountId) {
      let n = 0;
      for (const [k, r] of rows) {
        if (models.includes(r.model) && r.accountId === accountId) {
          rows.delete(k);
          n++;
        }
      }
      return n;
    },
    async sweep() {
      let n = 0;
      const t = now();
      for (const [k, r] of rows) {
        if (r.expiresAt !== null && r.expiresAt <= t) {
          rows.delete(k);
          n++;
        }
      }
      return n;
    },
    async ping() {
      return true;
    },
    async dump() {
      return [...rows.values()].map(copy);
    },
    async close() {
      rows.clear();
    },
  };
}
