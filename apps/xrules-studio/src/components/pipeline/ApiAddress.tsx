'use client';
// API address fields shared by "API from a topic" and the API settings. The public address is
//   POST /{tenant}/v{version}/decisions/{name}      (name "decisions" = the tenant's gateway: POST /{tenant}/v{n}/decisions)
// URLs are always lowercase: name a-z 0-9 and single dashes. The operation path stays inside the API (not in the address).
import { useState } from 'react';
import { Input } from '@/components/pipeline/ui';
import { BASE } from '@/lib/tenant-path';

// The site root serves /{tenant}/v{n}/... only where the Studio is at the root. Under a sub-path (/xrules) the public API
// is behind the API's own prefix: /xrules-api/api/{tenant}/v{n}/...
const BACKEND = (process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000').replace(/\/$/, '');
const PUBLIC_BASE = BASE || /^https?:/.test(BACKEND) ? `${BACKEND}/api` : '';

export type ApiAddress = { name: string; basePath: string; version: string; operationPath: string };

export const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function addressErrors(a: ApiAddress, withOp = true): Record<string, string> {
  const e: Record<string, string> = {};
  if (!a.name.trim()) e.name = 'Give the API a name';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.basePath)) e.basePath = 'Lowercase letters, digits and single dashes only';
  else if (/^v\d+$|^(rules|flows|data|auth|health|metrics|scores|docs)$|^c[a-z0-9]{24}$/.test(a.basePath)) e.basePath = 'This name is reserved';
  if (!/^[1-9]\d*$/.test(a.version)) e.version = 'A whole number from 1';
  const op = a.operationPath.replace(/^\/+|\/+$/g, '');
  if (withOp && op && !op.split('/').every(s => /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_]\w*\})$/.test(s))) e.operationPath = 'Lowercase letters, digits, dashes and {parameters} only';
  return e;
}

/** Public path of an API: /{tenant}/v{n}/decisions[/{name}]. */
export const apiPath = (tenant: string, name: string, version: string | number) => `/${tenant}/v${version}/decisions${name === 'decisions' ? '' : `/${name}`}`;

/** The full address a caller uses, from a public path (/{tenant}/v{n}/...). */
export function callUrl(path: string) {
  return (/^https?:/.test(PUBLIC_BASE) || typeof window === 'undefined' ? '' : window.location.origin) + PUBLIC_BASE + path;
}

/** The full address in a box with Copy. */
export function UrlCopy({ url, method = 'POST' }: { url: string; method?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="flex items-stretch">
      <div className="flex-1 font-mono text-[13px] break-all bg-[#f4f4f4] px-3 py-2">{method} {url}</div>
      <button type="button" onClick={() => { navigator.clipboard?.writeText(url).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }).catch(() => {}); }}
        className="h-auto px-4 text-[14px] text-[#0f62fe] bg-[#f4f4f4] border-l border-[#e0e0e0] hover:bg-[#e8e8e8]">{done ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

export function AddressFields({ value, onChange, tenant, withOp = true, taken }: { value: ApiAddress; onChange: (a: ApiAddress) => void; tenant?: string; withOp?: boolean; taken?: string | null }) {
  const err = addressErrors(value, withOp);
  const set = (k: keyof ApiAddress) => (v: string) => onChange({ ...value, [k]: k === 'name' ? v : v.toLowerCase() });
  const Err = ({ k }: { k: string }) => (err[k] ? <div className="mt-1 text-[12px] text-[#da1e28]">{err[k]}</div> : null);
  return (
    <div className="grid gap-4">
      <div><Input id="ad-name" label="API name" value={value.name} onChange={set('name')} /><Err k="name" /></div>
      <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
        <div><Input id="ad-base" label="Name in the address" mono value={value.basePath} onChange={set('basePath')} /><Err k="basePath" /></div>
        <div><Input id="ad-ver" label="Version" mono value={value.version} onChange={set('version')} /><Err k="version" /></div>
      </div>
      {taken && <div className="text-[12px] text-[#da1e28]">{taken}</div>}
      <div>
        <div className="text-[12px] text-[#525252] mb-1.5">Address</div>
        <UrlCopy url={callUrl(apiPath(tenant || '…', value.basePath || '…', value.version || '…'))} />
      </div>
    </div>
  );
}
