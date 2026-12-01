// @ts-check
// Time-based one-time codes (RFC 6238: HMAC-SHA1, 30 s, 6 digits) for platform operators, and the sealing of
// secrets and short-lived step tokens with the IdP's store key (AES-256-GCM). No library: the algorithm is small.
import crypto from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** @param {Buffer} buf */
export function base32(buf) {
  let bits = 0, value = 0, out = "";
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
/** @param {string} s */
function unbase32(s) {
  let bits = 0, value = 0; const out = [];
  for (const c of s.replace(/=+$/, "").toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; value = (value << 5) | i; bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export const newSecret = () => base32(crypto.randomBytes(20));
/** @param {string} secret @param {number} counter */
function code(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}
/** One step either side is accepted (clock drift). @param {string} secret @param {string} given */
export function verify(secret, given) {
  const g = String(given || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(g)) return false;
  const t = Math.floor(Date.now() / 30_000);
  return [-1, 0, 1].some(d => crypto.timingSafeEqual(Buffer.from(code(secret, t + d)), Buffer.from(g)));
}
/** @param {string} secret @param {string} email */
export const otpauth = (secret, email) => `otpauth://totp/${encodeURIComponent(`xRules platform:${email}`)}?secret=${secret}&issuer=${encodeURIComponent("xRules platform")}&algorithm=SHA1&digits=6&period=30`;

/** @param {Buffer} key @param {any} obj */
export function seal(key, obj) {
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64url");
}
/** @param {Buffer} key @param {string} s */
export function unseal(key, s) {
  try {
    const b = Buffer.from(String(s || ""), "base64url"); const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
  } catch { return null; }
}
