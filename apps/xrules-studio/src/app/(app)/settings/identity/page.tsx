'use client';
// Organization settings > Identity provider: single sign-on through an OpenID Connect provider (the built-in xRules IdP by default, or AD FS, Keycloak, …).
// One setting for the whole installation; System Administrators change it. The client secret is write-only.
// Tab Connector (?tab=connector): sign-in with the organization's own portal, for platform operators.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';
import { useAddress } from '@/lib/address';

export default function IdentityPageWrapper() { return <Suspense><IdentityPage /></Suspense>; }

function IdentityPage() {
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const at = useAddress(); const slug = t?.slug || '';
  // the answer is refused to everyone but platform operators: then there is one page and no tabs
  const { data: connector } = useQuery({ ...connectorQuery(slug), enabled: !!slug });
  const tab = connector && at.get('tab') === 'connector' ? 'connector' : 'provider';
  const provider = useIdentity(); const portal = useConnector(slug, connector); const open = tab === 'connector' ? portal : provider;
  return (
    <PageContent>
      <OrgTabs actions={open.actions} primary={open.primary} {...(connector ? { tabs: [{ key: 'provider', label: 'Identity provider' }, { key: 'connector', label: 'Connector' }], tab, onTab: (k: string) => at.set({ tab: k === 'connector' ? k : null }) } : {})}>
        {/* both stay on the page, so what was typed in one is still there after a look at the other */}
        <div hidden={tab !== 'provider'}>{provider.body}</div>
        {connector && <div hidden={tab !== 'connector'}>{portal.body}</div>}
      </OrgTabs>
    </PageContent>
  );
}

/** One tab: its fields, and its buttons for the page head. */
type Part = { actions?: React.ReactNode; primary?: React.ReactNode; body: React.ReactNode };

type Form = { override?: boolean; enabled: boolean; label: string; issuer: string; clientId: string; scopes: string; groupsClaim: string; clientSecret: string; clearSecret?: boolean };

function Switch({ on, disabled, onChange }: { on: boolean; disabled?: boolean; onChange?: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label="Single sign-on" disabled={disabled} onClick={() => onChange?.(!on)}
      className={`h-6 w-11 relative shrink-0 ${on ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'} disabled:opacity-50`}>
      <span className={`absolute top-1 h-4 w-4 bg-white ${on ? 'left-6' : 'left-1'}`} />
    </button>
  );
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return <div><div className="text-[12px] text-[#525252] mb-1.5">{label}</div><div className="h-10 px-4 flex items-center bg-[#f4f4f4] border-b border-[#e0e0e0] font-mono text-[13px] text-[#525252] truncate">{value || '—'}</div></div>;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="grid grid-cols-[180px_minmax(0,1fr)] gap-3 py-2 border-b border-[#f4f4f4] text-[14px]"><div className="text-[#525252]">{k}</div><div className="font-mono text-[13px] break-words">{v}</div></div>;
}

function useIdentity(): Part {
  const qc = useQueryClient();
  const { data: s } = useQuery({ queryKey: ['sso-settings'], queryFn: () => api.get<any>('/auth/sso/settings') });
  const [f, setF] = useState<Form | null>(null);
  useEffect(() => { if (s) setF({ enabled: s.enabled, label: s.label, issuer: s.issuer, clientId: s.clientId, scopes: s.scopes, groupsClaim: s.groupsClaim, clientSecret: '' }); }, [s]);
  const test = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/auth/sso/test', {}) });
  const save = useMutation({ mutationFn: (b: Form) => api.put<any>('/auth/sso/settings', b), onSuccess: (d) => { qc.setQueryData(['sso-settings'], { ...d, canEdit: true }); } });
  if (!s || !f) return { body: null };
  const edit = !!s.canEdit;
  const eff = s.effective || {};
  // set by environment: nothing saved here (or saved off) while the environment turns it on, until an admin overrides
  const byEnv = eff.source === 'environment' && !f.override;
  const set = (p: Partial<Form>) => setF({ ...f, ...p });
  const dirty = f.enabled !== s.enabled || f.label !== s.label || f.issuer !== s.issuer || f.clientId !== s.clientId || f.scopes !== s.scopes || f.groupsClaim !== s.groupsClaim || !!f.clientSecret || !!f.clearSecret;
  return {
    actions: edit && <>
      <Btn kind="ghost" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? 'Testing' : 'Test sign-in'}</Btn>
      <Btn kind="ghost" disabled={!dirty || save.isPending} onClick={() => setF({ enabled: s.enabled, label: s.label, issuer: s.issuer, clientId: s.clientId, scopes: s.scopes, groupsClaim: s.groupsClaim, clientSecret: '' })}>Undo changes</Btn>
    </>,
    primary: edit && <Btn disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>Save</Btn>,
    body: (
    <div className="space-y-4">
      {test.data && <Notice kind={test.data.ok ? 'success' : 'error'}>{test.data.message} · local sign-in {test.data.localLogin ? 'on' : 'off'}</Notice>}
      <Panel title="Identity provider">
        {save.error && <div className="mb-3"><Notice kind="error">{(save.error as any).message}</Notice></div>}
        {save.isSuccess && !dirty && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}
        {byEnv ? (
          <>
            <div className="flex items-center justify-between gap-4 text-[14px] mb-4">
              <span>Single sign-on on the login page</span>
              <span className="flex items-center gap-3"><span className="text-[#525252]">{eff.on ? 'On (set by environment)' : 'Off (environment incomplete)'}</span><Switch on={eff.on} disabled /></span>
            </div>
            <div className="grid md:grid-cols-2 gap-4 mb-4">
              <ReadOnly label="Issuer" value={eff.issuer} />
              <ReadOnly label="Client ID" value={eff.clientId} />
              <ReadOnly label="Button label" value={eff.label} />
              <ReadOnly label="Client secret" value={s.environment?.secretSet ? 'set' : 'not set'} />
            </div>
            {edit && <Btn kind="tertiary" onClick={() => set({ enabled: true, issuer: f.issuer || eff.issuer, clientId: f.clientId || eff.clientId, label: f.label || eff.label, override: true })}>Override in settings</Btn>}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4 text-[14px] mb-4">
              <span>Single sign-on on the login page</span>
              <span className="flex items-center gap-3"><span className="text-[#525252]">{f.enabled ? 'On' : 'Off'}</span><Switch on={f.enabled} disabled={!edit} onChange={(v: boolean) => set({ enabled: v })} /></span>
            </div>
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
          </>
        )}
      </Panel>
      <Panel title="Register xRules at the provider">
        <Row k="Redirect URI" v={s.redirectUri} />
        <Row k="Post-logout URI" v={s.postLogoutUri} />
        <Row k="Grant" v="authorization_code · PKCE S256 · client_secret_basic" />
        <Row k="Users" v="Matched by e-mail · groups go to Teams › AD groups" />
        {s.environment && <Row k="Environment" v={`${s.environment.issuer} · ${s.environment.clientId} · secret ${s.environment.secretSet ? 'set' : 'not set'}`} />}
        {s.updatedAt && <Row k="Last changed" v={`${fmtTime(s.updatedAt)} · ${s.updatedBy || ''}`} />}
      </Panel>
    </div>),
  };
}

// ---- Sign-in connector (this organization): people signed in to the organization's portal open xRules with that
// sign-in. The portal token comes from the gateway and is checked against the portal's keys; roles map to xRules roles.
type CForm = { enabled: boolean; label: string; issuer: string; jwksUrl: string; allowedClients: string; emailClaim: string; nameClaim: string;
  rolesClaims: string; rolesUrl: string; rolesUrlPaths: string; roleMap: string; defaultRole: string; autoProvision: boolean; trustGateway: boolean; gatewayAuthUrl: string; portalLoginUrl: string; atRoot: boolean; studioUrl: string; apiUrl: string };
const toForm = (c: any): CForm => ({ ...c, allowedClients: (c.allowedClients || []).join(', '), rolesClaims: (c.rolesClaims || []).join(', '), rolesUrl: c.rolesUrl || '', rolesUrlPaths: (c.rolesUrlPaths || ['roles']).join(', '),
  roleMap: (c.roleMap || []).map((r: any) => `${r.match} = ${r.role}`).join('\n') });
const fromForm = (f: CForm) => ({ ...f, roleMap: f.roleMap.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [m, r] = l.split('='); return { match: (m || '').trim(), role: (r || '').trim().toUpperCase() }; }) });

function Check({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={on} onChange={e => onChange(e.target.checked)} />{label}</label>;
}

const connectorQuery = (tenant: string) => ({ queryKey: ['connector', tenant], retry: false, queryFn: () => api.get<any>(`/auth/connector/${tenant}/settings`) });

/** `s`: the answer of connectorQuery; there is none for who may not see and change it. */
function useConnector(tenant: string, s: any): Part {
  const qc = useQueryClient();
  const [f, setF] = useState<CForm | null>(null);
  useEffect(() => { if (s) setF(toForm(s.settings)); }, [s]);
  const test = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/auth/connector/${tenant}/test`, {}) });
  const save = useMutation({ mutationFn: (b: CForm) => api.put<any>(`/auth/connector/${tenant}/settings`, fromForm(b)), onSuccess: (d) => { qc.setQueryData(['connector', tenant], { ...s, saved: true, settings: d }); } });
  if (!s || !f) return { body: null }; // only platform operators see and change it
  const set = (p: Partial<CForm>) => setF({ ...f, ...p });
  const dirty = JSON.stringify(f) !== JSON.stringify(toForm(s.settings));
  return {
    actions: <>
      <Btn kind="ghost" disabled={test.isPending || !s.saved} onClick={() => test.mutate()}>{test.isPending ? 'Testing' : 'Test keys'}</Btn>
      <Btn kind="ghost" disabled={!dirty || save.isPending} onClick={() => setF(toForm(s.settings))}>Undo changes</Btn>
    </>,
    primary: <Btn disabled={!dirty || save.isPending} onClick={() => save.mutate(f)}>Save</Btn>,
    body: (
    <Panel title="Sign-in connector">
      {test.data && <div className="mb-3"><Notice kind={test.data.ok ? 'success' : 'error'}>{test.data.message}</Notice></div>}
      {save.error && <div className="mb-3"><Notice kind="error">{(save.error as any).message}</Notice></div>}
      {save.isSuccess && !dirty && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}
      <div className="flex items-center justify-between gap-4 text-[14px] mb-4">
        <span>Sign in with the organization portal</span>
        <span className="flex items-center gap-3"><span className="text-[#525252]">{f.enabled ? 'On' : 'Off'}</span><Switch on={f.enabled} onChange={(v: boolean) => set({ enabled: v })} /></span>
      </div>
      <div className="grid md:grid-cols-2 gap-4">
        <Input label="Issuer" id="cn-issuer" mono value={f.issuer} onChange={(v: string) => set({ issuer: v })} />
        <Input label="Keys address (JWKS)" id="cn-jwks" mono value={f.jwksUrl} onChange={(v: string) => set({ jwksUrl: v })} />
        <Input label="Allowed clients" id="cn-clients" mono value={f.allowedClients} onChange={(v: string) => set({ allowedClients: v })} />
        <Input label="Gateway sign-in check" id="cn-gw" mono value={f.gatewayAuthUrl} onChange={(v: string) => set({ gatewayAuthUrl: v })} />
        <Input label="Portal sign-in address ({return} = back to xRules)" id="cn-portal" mono value={f.portalLoginUrl} onChange={(v: string) => set({ portalLoginUrl: v })} />
        <Input label="Role claims" id="cn-rclaims" mono value={f.rolesClaims} onChange={(v: string) => set({ rolesClaims: v })} />
        <Input label="Roles address (optional, called with the sign-in token)" id="cn-rurl" mono value={f.rolesUrl} onChange={(v: string) => set({ rolesUrl: v })} />
        <Input label="Roles in that answer" id="cn-rpaths" mono value={f.rolesUrlPaths} onChange={(v: string) => set({ rolesUrlPaths: v })} />
        <Input label="E-mail claim" id="cn-email" mono value={f.emailClaim} onChange={(v: string) => set({ emailClaim: v })} />
        <Input label="Name claim" id="cn-name" mono value={f.nameClaim} onChange={(v: string) => set({ nameClaim: v })} />
        <div>
          <div className="text-[12px] text-[#525252] mb-1.5">Roles (one per line: portal role = ADMIN, INTEGRATOR, MEMBER or VIEWER)</div>
          <textarea id="cn-map" className="w-full min-h-[88px] px-4 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] font-mono text-[13px]" value={f.roleMap} onChange={e => set({ roleMap: e.target.value })} />
        </div>
        <Input label="Role when no line matches (empty = refuse)" id="cn-default" mono value={f.defaultRole} onChange={(v: string) => set({ defaultRole: v })} />
        <Input label="Studio address (empty = server setting)" id="cn-studio" mono value={f.studioUrl} onChange={(v: string) => set({ studioUrl: v })} />
        <Input label="API address (empty = server setting)" id="cn-api" mono value={f.apiUrl} onChange={(v: string) => set({ apiUrl: v })} />
        <Input label="Button label" id="cn-label" value={f.label} onChange={(v: string) => set({ label: v })} />
        <div className="space-y-2 pt-6">
          <Check label="Create the account at first sign-in" on={f.autoProvision} onChange={v => set({ autoProvision: v })} />
          <Check label="Trust the token the gateway forwards" on={f.trustGateway} onChange={v => set({ trustGateway: v })} />
          <Check label="Use for the address without an organization" on={f.atRoot} onChange={v => set({ atRoot: v })} />
        </div>
      </div>
      <div className="mt-4"><Row k="Sign-in address" v={s.loginStart} />{s.settings.updatedAt && <Row k="Last changed" v={`${fmtTime(s.settings.updatedAt)} · ${s.settings.updatedBy || ''}`} />}</div>
    </Panel>),
  };
}
