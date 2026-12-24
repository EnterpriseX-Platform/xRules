// The secrets of an installation. Values that stand in this repository are known to everybody, so with NODE_ENV=production they
// are looked for: an installation that runs is told about them and keeps running, a new one is not made with them
// (src/install/database.ts). XRULES_STRICT_SECRETS=true refuses them everywhere. Findings name the setting, never its value.

export type SecretFinding = { name: string; problem: 'missing' | 'published' | 'short' };

/** Texts of this repository, today and in earlier versions of it: defaults of the code, examples, manifests and guides. */
const PUBLISHED = new Set([
  'xrules-shared-secret-key-change-in-production-min32', 'xrules-refresh-secret-key-change-in-production', 'dev-only-key-replace-in-production',
  'replace-with-a-fresh-32-byte-random-secret', 'replace-with-another-32-byte-random-secret',
  'your-super-secret-jwt-key-change-in-production', 'your-super-secret-refresh-key-change-in-production', 'your-super-secret-key-min-32-chars',
  'your-32-byte-encryption-key!', 'conn-encryption-key-32-bytes!', 'dev-jwt-secret-not-for-production', 'staging-jwt-secret-change-me',
  'ci-jwt-secret-must-be-32-characters-long', 'ci-conn-key-must-be-32-characters-long',
  'xrules_secret', 'dev_password', 'staging_db_password', 'postgres', 'admin123', 'changeme', 'secret', 'password',
]);
const EXAMPLE = /change[-_ ]?(me|this)|change[-_ ]in[-_ ]production|replace[-_ ]with/i;
export const isPublished = (value: string) => PUBLISHED.has(value) || EXAMPLE.test(value);

const SHORT = 32;
type Settings = Record<string, string | undefined>;

/** The password inside a database address; null when there is none or the address cannot be read. */
function databasePassword(url: string | undefined): string | null {
  try { return decodeURIComponent(new URL(url || '').password) || null; } catch { return null; }
}

/** What is wrong with the secrets of these settings; nothing is looked for outside production. */
export function checkSecrets(env: Settings): SecretFinding[] {
  if (env.NODE_ENV !== 'production') return [];
  const out: SecretFinding[] = [];
  const look = (name: string, value: string | undefined | null, o: { needed?: boolean; long?: boolean }) => {
    if (!value) { if (o.needed) out.push({ name, problem: 'missing' }); return; }
    if (isPublished(value)) out.push({ name, problem: 'published' });
    else if (o.long && value.length < SHORT) out.push({ name, problem: 'short' });
  };
  look('JWT_SECRET', env.JWT_SECRET, { needed: true, long: true });
  look('JWT_REFRESH_SECRET', env.JWT_REFRESH_SECRET, { long: true });        // not set: made from JWT_SECRET (config/env.ts)
  look('CONNECTION_ENC_KEY', env.CONNECTION_ENC_KEY, { needed: true, long: true });
  look('the password in DATABASE_URL', databasePassword(env.DATABASE_URL), {});
  look('ADMIN_PASSWORD', env.ADMIN_PASSWORD, {});
  return out;
}

/** Everybody can know this one: a new installation is not made with it. A short one of your own only gets a warning. */
export const isOpen = (f: SecretFinding) => f.problem !== 'short';

const SAYS: Record<SecretFinding['problem'], string> = {
  missing: 'is not set, so a value published with the source code is used',
  published: 'is a value published with the source code or its guides',
  short: `is shorter than ${SHORT} characters`,
};
export const secretText = (f: SecretFinding) => `${f.name} ${SAYS[f.problem]}`;

export const strictSecrets = (env: Settings) => /^(1|true|yes|on)$/i.test(env.XRULES_STRICT_SECRETS || '');

/** Called when the API starts. Tells what is wrong; true = do not start (only where XRULES_STRICT_SECRETS asks for it). */
export function reportSecrets(env: Settings = process.env, say: (line: string) => void = line => console.warn(line)): boolean {
  const found = checkSecrets(env); const stop = strictSecrets(env) && found.some(isOpen);
  for (const f of found) say(`[secrets] ${secretText(f)}. See docs/self-hosting.md, "Secrets".`);
  if (stop) say('[secrets] XRULES_STRICT_SECRETS is on: the API does not start with these.');
  return stop;
}
