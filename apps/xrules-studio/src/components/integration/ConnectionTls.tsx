'use client';
// TLS of a connection: the authority it trusts, the certificate it shows, and for PostgreSQL whether the server is checked.
import { TextArea } from '@/components/pipeline/ui';

type Values = Record<string, any>;
const on = (v: any) => v === true || v === 'true';
/** Does the server check who answers? As the server works it out (utils/tls-settings.ts). `wasOn`: TLS was on when this was opened. */
export const checksServer = (v: Values, wasOn: boolean) => (v.verifyCert === undefined || v.verifyCert === null || v.verifyCert === '' ? !!v.ca || !!v.url || !wasOn : on(v.verifyCert));

export function ConnectionTls({ type, values, wasOn, keyStored, passStored, set }: { type: string; values: Values; wasOn: boolean; keyStored: boolean; passStored: boolean; set: (o: Values) => void }) {
  const pg = type === 'postgres'; const tls = !pg || !!values.url || !!values.ssl || !!values.ca || !!values.clientCert;
  const box = (label: string, checked: boolean, change: (v: boolean) => void) => <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={checked} onChange={e => change(e.target.checked)} /> {label}</label>;
  return (
    <>
      {pg && !values.url && box('Encrypt the connection (TLS)', tls, v => set(v ? { ssl: true } : { ssl: false, ca: '', clientCert: '' }))}
      {pg && tls && box('Check the certificate of the server', checksServer(values, wasOn), v => set({ verifyCert: v }))}
      {tls && <>
        <TextArea id="cn-ca" label="CA certificate (PEM)" rows={3} value={values.ca} onChange={(v: string) => set({ ca: v })} />
        <TextArea id="cn-cert" label="Client certificate (PEM)" rows={3} value={values.clientCert} onChange={(v: string) => set({ clientCert: v })} />
        {values.clientCert && <>
          <TextArea id="cn-key" label={keyStored && !values.privateKey ? 'Private key (PEM), stored' : 'Private key (PEM)'} rows={3} value={values.privateKey} onChange={(v: string) => set({ privateKey: v })} />
          <div><label htmlFor="cn-pass" className="block text-[12px] text-[#525252] mb-1.5">Passphrase of the private key</label>
            <input id="cn-pass" type="password" autoComplete="new-password" className="input w-full font-mono" placeholder={passStored ? 'Stored' : undefined} value={values.privateKeyPassphrase || ''} onChange={e => set({ privateKeyPassphrase: e.target.value })} /></div>
        </>}
      </>}
    </>
  );
}
