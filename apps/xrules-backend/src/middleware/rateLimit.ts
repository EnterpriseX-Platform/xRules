// Calls a minute per API key: one fixed window per key (in-process; Redis when scaled out), the same count for every public route.
import type { Request, Response } from 'express';

/** What a key without a limit of its own gets: the default of the api_keys table. */
export const DEFAULT_PER_MIN = 600;
export type Allowed = { ok: boolean; left: number; limit: number; reset: number };

const windows = new Map<string, { m: number; n: number }>();
export function allow(id: string, limit: number): Allowed {
  const now = Date.now(); const m = Math.floor(now / 60_000);
  let w = windows.get(id);
  if (!w || w.m !== m) windows.set(id, w = { m, n: 0 });
  w.n++;
  return { ok: w.n <= limit, left: Math.max(0, limit - w.n), limit, reset: Math.ceil(((m + 1) * 60_000 - now) / 1000) };
}

/** RateLimit-* on every answer and Retry-After on a refusal. With two limits on one call the headers tell about the one that ends first. */
export function tellLimit(res: Response, a: Allowed): Allowed {
  const said = res.getHeader('RateLimit-Remaining');
  if (said === undefined || a.left < Number(said)) {
    res.setHeader('RateLimit-Limit', String(a.limit)); res.setHeader('RateLimit-Remaining', String(a.left)); res.setHeader('RateLimit-Reset', String(a.reset));
    res.setHeader('X-RateLimit-Remaining', String(a.left));                    // the name used before
  }
  if (!a.ok) res.setHeader('Retry-After', String(a.reset));
  return a;
}

export const RATE_LIMITED = { code: 'RATE_LIMITED', message: 'Too many requests, try again next minute' };
const counted = new WeakSet<object>();
/** Counts this request for its key, once however many routes it passes. True = over the limit: answer 429. */
export function overLimit(req: Request, res: Response, key: { keyId: string; rateLimitPerMin?: number | null }): boolean {
  if (counted.has(req)) return false;
  counted.add(req);
  return !tellLimit(res, allow(key.keyId, key.rateLimitPerMin || DEFAULT_PER_MIN)).ok;
}
