'use client';
// Organization settings > Identity provider: single sign-on through an OpenID Connect provider (the built-in xRules IdP by default, or AD FS, Keycloak, …).
// One setting for the whole installation; System Administrators change it. The client secret is write-only.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

export default function IdentityPageWrapper() { return <Suspense><IdentityPage /></Suspense>; }

function IdentityPage() {
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  return <PageContent><OrgTabs title={t?.name}><Identity /></OrgTabs></PageContent>;
}

type Form = { enabled: boolean; label: string; issuer: string; clientId: string; scopes: string; groupsClaim: string; clientSecret: string; clearSecret?: boolean };

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="grid grid-cols-[180px_1fr] gap-3 py-2 border-b border-[#f4f4f4] text-[14px]"><div className="text-[#525252]">{k}</div><div className="font-mono text-[13px] break-all">{v}</div></div>;
}

function Identity() {
  const qc = useQueryClient();
  const { data: s } = useQuery({ queryKey: ['sso-settings'], queryFn: () => api.get<any>('/auth/sso/settings') });
  const [f, setF] = useState<Form | null>(null);
  useEffect(() => { if (s) setF({ enabled: s.enabled, label: s.label, issuer: s.issuer, clientId: s.clientId, scopes: s.scopes, groupsClaim: s.groupsClaim, clientSecret: '' }); }, [s]);
  const save = useMutation({ mutationFn: (b: Form) => api.put<any>('/auth/sso/settings', b), onSuccess: (d) => { qc.setQueryData(['sso-settings'], { ...d, canEdit: true }); } });
  if (!s || !f) return null;
  const edit = !!s.canEdit;
  const set = (p: Partial<Form>) => setF({ ...f, ...p });
  const dirty = f.enabled !== s.enabled || f.label !== s.label || f.issuer !== s.issuer || f.clientId !== s.clientId || f.scopes !== s.scopes || f.groupsClaim !== s.groupsClaim || !!f.clientSecret || !!f.clearSecret;
  return (
    <div className="space-y-4">
      <Panel title="Identity provider" actions={edit && <>
        <Btn kind="ghost" disabled={!dirty || save.isPending} onClick={() => setF({ enabled: s.enabled, label: s.label, issuer: s.issuer, clientId: s.clientId, scopes: s.scopes, groupsClaim: s.groupsClaim, clientSecret: '' })}>Undo changes</Btn>
        <Btn disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>Save</Btn>
      </>}>
        {save.error && <div className="mb-3"><Notice kind="error">{(save.error as any).message}</Notice></div>}
        {save.isSuccess && !dirty && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}
        <label className="flex items-center gap-2 text-[14px] mb-4">
          <input type="checkbox" checked={f.enabled} disabled={!edit} onChange={e => set({ enabled: e.target.checked })} />
          Single sign-on on the login page
        </label>
        <fieldset disabled={!edit} className="grid md:grid-cols-2 gap-4">
          <Input label="Button label" id="sso-label" value={f.label} onChange={(v: string) => set({ label: v })} />
          <Input label="Issuer" id="sso-issuer" mono value={f.issuer} placeholder="https://idp.example.com" onChange={(v: string) => set({ issuer: v })} />
          <Input label="Client ID" id="sso-client" mono value={f.clientId} onChange={(v: string) => set({ clientId: v })} />
          <div>
            <Input label={`Client secret (${f.clearSecret ? 'will be cleared' : s.secret})`} id="sso-secret" type="password" mono value={f.clientSecret} onChange={(v: string) => set({ clientSecret: v, clearSecret: false })} />
            {edit && s.secret !== 'not set' && !f.clientSecret && <button type="button" className="text-[12px] text-[#0f62fe] mt-1 hover:underline" onClick={() => set({ clearSecret: !f.clearSecret })}>{f.clearSecret ? 'Keep secret' : 'Clear secret'}</button>}
          </div>
          <Input label="Scopes" id="sso-scopes" mono value={f.scopes} onChange={(v: string) => set({ scopes: v })} />
          <Input label="Groups claim" id="sso-claim" mono value={f.groupsClaim} onChange={(v: string) => set({ groupsClaim: v })} />
        </fieldset>
      </Panel>
      <Panel title="Register xRules at the provider">
        <Row k="Redirect URI" v={s.redirectUri} />
        <Row k="Post-logout URI" v={s.postLogoutUri} />
        <Row k="Grant" v="authorization_code · PKCE S256 · client_secret_basic" />
        <Row k="Users" v="Matched by e-mail · groups go to Teams › AD groups" />
        {s.environment && <Row k="Environment" v={`${s.environment.issuer} · ${s.environment.clientId} · secret ${s.environment.secretSet ? 'set' : 'not set'}`} />}
        {s.updatedAt && <Row k="Last changed" v={`${fmtTime(s.updatedAt)} · ${s.updatedBy || ''}`} />}
      </Panel>
    </div>
  );
}
