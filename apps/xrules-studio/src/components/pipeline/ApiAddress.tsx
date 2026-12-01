'use client';
// API address fields (name, base path, version, operation path) shared by "API from a topic" and the API settings.
// URLs are always lowercase: base path a-z 0-9 and single dashes; operation path the same per segment, {param} allowed.
import { Input } from '@/components/pipeline/ui';

export type ApiAddress = { name: string; basePath: string; version: string; operationPath: string };

export const slugOf = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function addressErrors(a: ApiAddress, withOp = true): Record<string, string> {
  const e: Record<string, string> = {};
  if (!a.name.trim()) e.name = 'Give the API a name';
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(a.basePath)) e.basePath = 'Lowercase letters, digits and single dashes only';
  else if (/^v\d+$|^(rules|flows|data|auth|health|metrics)$/.test(a.basePath)) e.basePath = 'This name is reserved';
  if (!/^[1-9]\d*$/.test(a.version)) e.version = 'A whole number from 1';
  const op = a.operationPath.replace(/^\/+|\/+$/g, '');
  if (withOp && op && !op.split('/').every(s => /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_]\w*\})$/.test(s))) e.operationPath = 'Lowercase letters, digits, dashes and {parameters} only';
  return e;
}

/** The full address a caller uses: public API host + /api/{tenant}/{base}/v{n}/{operation}. */
export function callUrl(path: string) {
  const b = (process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000').replace(/\/$/, '');
  const origin = b.startsWith('http') ? b : (typeof window !== 'undefined' ? window.location.origin : '') + b;
  return origin + path;
}

export function AddressFields({ value, onChange, tenant, withOp = true, taken }: { value: ApiAddress; onChange: (a: ApiAddress) => void; tenant?: string; withOp?: boolean; taken?: string | null }) {
  const err = addressErrors(value, withOp);
  const op = '/' + value.operationPath.replace(/^\/+/, '');
  const set = (k: keyof ApiAddress) => (v: string) => onChange({ ...value, [k]: k === 'name' ? v : v.toLowerCase() });
  const Err = ({ k }: { k: string }) => (err[k] ? <div className="mt-1 text-[12px] text-[#da1e28]">{err[k]}</div> : null);
  return (
    <div className="grid gap-4">
      <div><Input id="ad-name" label="API name" value={value.name} onChange={set('name')} /><Err k="name" /></div>
      <div className="grid gap-4 sm:grid-cols-[1fr_120px]">
        <div><Input id="ad-base" label="Base path" mono value={value.basePath} onChange={set('basePath')} /><Err k="basePath" /></div>
        <div><Input id="ad-ver" label="Version" mono value={value.version} onChange={set('version')} /><Err k="version" /></div>
      </div>
      {withOp && <div><Input id="ad-op" label="Operation path" mono value={value.operationPath} onChange={set('operationPath')} /><Err k="operationPath" /></div>}
      {taken && <div className="text-[12px] text-[#da1e28]">{taken}</div>}
      <div>
        <div className="text-[12px] text-[#525252] mb-1.5">Address</div>
        <div className="font-mono text-[13px] break-all bg-[#f4f4f4] px-3 py-2">POST {callUrl(`/api/${tenant ? tenant + '/' : ''}${value.basePath || '…'}/v${value.version || '…'}${withOp ? op : ''}`)}</div>
      </div>
    </div>
  );
}
