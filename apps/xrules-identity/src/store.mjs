// @ts-check
/**
 * The IdP store: what oidc-provider keeps (sessions, interactions, grants, codes, tokens) and the IdP's own
 * models, on one of two backends with the same contract: adapter-pg.mjs (the table
 * xrules_identity.oidc_store, IDP_STORE=postgres) and adapter-memory.mjs (IDP_STORE=memory, one replica, lost at a
 * restart). Everything about how a row is written lives here, once, so the two backends cannot drift:
 *
 *   - every id is kept only as its sha256: the model's own id (a session cookie, a code, a token, an interaction uid,
 *     a grant id), and the grantId, the session uid and the sids that rows are looked up by;
 *   - the payload is sealed with AES-256-GCM under IDP_STORE_KEY (the row's model and id hash as associated
 *     data, so a payload cannot be moved to another row), without its jti (put back from the id on find; a session
 *     found by its uid gets a stand-in that names its row, hashedId) and without an Interaction's copy of the
 *     session cookie (oidc-provider never reads it back). So a dump of the table holds no cookie value, code,
 *     token, uid or sid, and even the sealed payloads hold no session cookie;
 *   - in the clear: the model, the hashes, the account id (the xRules user id, also every token's sub), when the row
 *     expires and when it was consumed (a code or a refresh token used once; a second use is how reuse is caught).
 *
 * The backend contract (both backends):
 *   put({ model, idHash, payload, grantHash, uidHash, accountId, sidHashes, expiresIn, consumed })   upsert
 *   get(model, idHash) / getByUid(model, uidHash)          -> Row | undefined, never an expired one
 *   consume(model, idHash) / remove(model, idHash) / removeByGrant(model, grantHash)
 *   sessionBySid(sidHash) -> Row | undefined               rowsByAccount(model, accountId) -> Row[]
 *   removeByAccount(models, accountId) -> number           sweep() -> number (expired rows deleted)
 *   ping() -> boolean       dump() -> Row[] (tests)        close()
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/** The models a person's sign-out everywhere removes . */
export const ACCOUNT_MODELS = Object.freeze(["Session", "Grant", "AccessToken", "RefreshToken", "AuthorizationCode", "Interaction"]);
const VERSION = 1;

/**
 * @typedef {{
 *   model: string, idHash: Buffer, payload: Buffer, grantHash: Buffer | null, uidHash: Buffer | null,
 *   accountId: string | null, sidHashes: Buffer[], expiresAt: number | null, consumedAt: number | null,
 * }} Row  expiresAt and consumedAt in ms
 * @typedef {{
 *   model: string, idHash: Buffer, payload: Buffer, grantHash: Buffer | null, uidHash: Buffer | null,
 *   accountId: string | null, sidHashes: Buffer[], expiresIn: number | null, consumed: number | null,
 * }} PutRow  expiresIn in seconds, consumed in unix seconds
 * @typedef {{
 *   kind: "memory" | "postgres",
 *   put(row: PutRow): Promise<void>,
 *   get(model: string, idHash: Buffer): Promise<Row | undefined>,
 *   getByUid(model: string, uidHash: Buffer): Promise<Row | undefined>,
 *   consume(model: string, idHash: Buffer): Promise<void>,
 *   remove(model: string, idHash: Buffer): Promise<void>,
 *   removeByGrant(model: string, grantHash: Buffer): Promise<void>,
 *   sessionBySid(sidHash: Buffer): Promise<Row | undefined>,
 *   rowsByAccount(model: string, accountId: string): Promise<Row[]>,
 *   removeByAccount(models: readonly string[], accountId: string): Promise<number>,
 *   sweep(): Promise<number>,
 *   ping(): Promise<boolean>,
 *   dump(): Promise<Row[]>,
 *   close(): Promise<void>,
 * }} Backend
 */

/** sha256 of an id, as stored. @param {string} id */
export const hashId = (id) => createHash("sha256").update(String(id), "utf8").digest();

/**
 * A session read back by its uid, sid or account has no id here (only its hash is stored, and the hash is not the
 * cookie). It gets this stand-in as its jti, which the adapter maps straight to the row, so oidc-provider can still
 * save or destroy it.
 */
const HASHED = "\u0000sha256:";
/** @param {Buffer} idHash */
export const hashedId = (idHash) => `${HASHED}${idHash.toString("hex")}`;
/** The stored hash of an id, or of a stand-in. @param {string} id */
export const idHashOf = (id) => (id.startsWith(HASHED) && /^[0-9a-f]{64}$/.test(id.slice(HASHED.length)) ? Buffer.from(id.slice(HASHED.length), "hex") : hashId(id));

/** The first 4 bytes of a key's sha256: which key sealed a payload. @param {Buffer} key */
const keyId = (key) => createHash("sha256").update(key).digest().subarray(0, 4);

/**
 * Seals and opens payloads: the newest key seals, every key opens (rotation: add the new key first, and drop the old
 * one once every row sealed with it has expired, at most a session long).
 * @param {Buffer[]} keys 32 bytes each, newest first
 */
export function payloadSeal(keys) {
  if (!keys.length) throw new Error("the store needs a payload key");
  for (const k of keys) if (!Buffer.isBuffer(k) || k.length !== 32) throw new Error("a payload key is 32 bytes");
  const byId = new Map(keys.map((k) => [keyId(k).toString("hex"), k]));
  const sealer = keys[0];
  const sealerId = keyId(sealer);
  return {
    /** @param {unknown} obj @param {Buffer} aad */
    seal(obj, aad) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", sealer, iv);
      c.setAAD(aad);
      const body = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
      return Buffer.concat([Buffer.from([VERSION]), sealerId, iv, body, c.getAuthTag()]);
    },
    /** @param {Buffer} sealed @param {Buffer} aad @returns {any} */
    open(sealed, aad) {
      if (!Buffer.isBuffer(sealed) || sealed.length < 1 + 4 + 12 + 16 || sealed[0] !== VERSION) throw new Error("not a sealed payload");
      const key = byId.get(sealed.subarray(1, 5).toString("hex"));
      if (!key) throw new Error("the payload was sealed with a key the IdP no longer has");
      const d = createDecipheriv("aes-256-gcm", key, sealed.subarray(5, 17));
      d.setAAD(aad);
      d.setAuthTag(sealed.subarray(sealed.length - 16));
      return JSON.parse(Buffer.concat([d.update(sealed.subarray(17, sealed.length - 16)), d.final()]).toString("utf8"));
    },
  };
}

/** @param {string} model @param {Buffer} idHash */
const aadFor = (model, idHash) => Buffer.concat([Buffer.from(`${model}\u0000`, "utf8"), idHash]);

/** The sids a session holds, one per app it signed in to. @param {any} payload @returns {string[]} */
export function sidsOf(payload) {
  const out = [];
  for (const a of Object.values(payload?.authorizations ?? {})) if (a && typeof a === "object" && typeof (/** @type {any} */ (a).sid) === "string") out.push(/** @type {any} */ (a).sid);
  return out;
}

/**
 * @typedef {{ idHash: Buffer, payload: any }} Stored  a row read back: its id hash and its payload (its jti the stand-in)
 */

/**
 * The store on a backend: the oidc-provider adapter and the IdP's own lookups.
 * @param {{ backend: Backend, keys: Buffer[], log?: (o: Record<string, unknown>) => void }} o
 */
export function createStore(o) {
  const { backend } = o;
  const box = payloadSeal(o.keys);
  const log = o.log ?? (() => {});

  /** @param {Row} row @returns {any} the payload, or undefined when it cannot be opened (logged) */
  function openRow(row) {
    try {
      const p = box.open(row.payload, aadFor(row.model, row.idHash));
      if (row.consumedAt !== null) p.consumed = Math.floor(row.consumedAt / 1000);
      return p;
    } catch (e) {
      log({ level: "warn", msg: "store: a row cannot be opened", model: row.model, reason: e instanceof Error ? e.message : "error" });
      return undefined;
    }
  }

  /**
   * One model's adapter (oidc-provider makes one per model name).
   * @param {string} model
   */
  function adapterFor(model) {
    return {
      /** @param {string} id @param {Record<string, any>} payload @param {number} [expiresIn] seconds */
      async upsert(id, payload, expiresIn) {
        const idHash = idHashOf(id);
        const p = { ...payload };
        delete p.jti;
        if (model === "Interaction" && p.session && typeof p.session === "object") {
          p.session = { ...p.session };
          delete p.session.cookie;
        }
        const consumed = typeof p.consumed === "number" ? p.consumed : null;
        delete p.consumed;
        await backend.put({
          model,
          idHash,
          payload: box.seal(p, aadFor(model, idHash)),
          grantHash: typeof p.grantId === "string" && p.grantId ? hashId(p.grantId) : null,
          uidHash: model === "Session" && typeof p.uid === "string" ? hashId(p.uid) : null,
          accountId: typeof p.accountId === "string" && p.accountId ? p.accountId : null,
          sidHashes: model === "Session" ? sidsOf(p).map(hashId) : [],
          // a lifetime of 0 or less still expires (at once); only a row saved without one never does
          expiresIn: typeof expiresIn === "number" && Number.isFinite(expiresIn) ? Math.max(1, Math.ceil(expiresIn)) : null,
          consumed,
        });
      },
      /** @param {string} id */
      async find(id) {
        if (typeof id !== "string" || !id) return undefined;
        const row = await backend.get(model, idHashOf(id));
        if (!row) return undefined;
        const p = openRow(row);
        if (p) p.jti = id;
        return p;
      },
      /** The session with this uid (oidc-provider calls it on Session only), its jti the stand-in. @param {string} uid */
      async findByUid(uid) {
        if (typeof uid !== "string" || !uid) return undefined;
        const row = await backend.getByUid(model, hashId(uid));
        if (!row) return undefined;
        const p = openRow(row);
        if (p) p.jti = hashedId(row.idHash);
        return p;
      },
      async findByUserCode() {
        return undefined; // the device flow is off
      },
      /** @param {string} id */
      async consume(id) {
        await backend.consume(model, idHashOf(id));
      },
      /** @param {string} id */
      async destroy(id) {
        await backend.remove(model, idHashOf(id));
      },
      /** @param {string} grantId */
      async revokeByGrantId(grantId) {
        await backend.removeByGrant(model, hashId(grantId));
      },
    };
  }

  /** @type {Map<string, ReturnType<typeof adapterFor>>} */
  const adapters = new Map();
  /** @param {string} model */
  const model = (model) => {
    let a = adapters.get(model);
    if (!a) {
      a = adapterFor(model);
      adapters.set(model, a);
    }
    return a;
  };

  /** @param {Row} row @returns {Stored | null} */
  const record = (row) => {
    const p = openRow(row);
    if (!p) return null;
    p.jti = hashedId(row.idHash);
    return { idHash: row.idHash, payload: p };
  };

  return {
    backend,
    kind: backend.kind,
    /** The adapter oidc-provider is configured with: a function of the model name. @param {string} name */
    adapter: (name) => model(name),
    model,
    /** The live session that holds this sid (any app's), or undefined. @param {string} sid @returns {Promise<Stored | undefined>} */
    async sessionBySid(sid) {
      const row = await backend.sessionBySid(hashId(sid));
      return (row && record(row)) || undefined;
    },
    /** Every live session of a person. @param {string} accountId @returns {Promise<Stored[]>} */
    async sessionsByAccount(accountId) {
      return (await backend.rowsByAccount("Session", accountId)).map(record).filter((r) => r !== null);
    },
    /** Removes a row by its id hash (a session read back by sid or account). @param {string} m @param {Buffer} idHash */
    removeHashed: (m, idHash) => backend.remove(m, idHash),
    /** Removes every session, grant, code, token and pending interaction of a person. @param {string} accountId */
    removeAccount: (accountId) => backend.removeByAccount(ACCOUNT_MODELS, accountId),
    sweep: () => backend.sweep(),
    ping: () => backend.ping(),
    dump: () => backend.dump(),
    close: () => backend.close(),
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
