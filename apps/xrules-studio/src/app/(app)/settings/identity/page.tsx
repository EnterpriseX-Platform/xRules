'use client';
// Admin > Sign-in: single sign-on through an OpenID Connect provider (the built-in xRules IdP by default, or AD FS, Keycloak, …).
// One setting for the whole installation; System Administrators change it. The client secret is write-only.
// Tab Connector (?tab=connector): sign-in with the organization's own portal, for platform operators.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { SettingRow } from '@/components/settings/SettingRow';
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

function ReadOnly({ label, value }: { label: string; value: string }) {
  return <div><div className="text-[12px] text-[#525252] mb-1.5">{label}</div><div className="h-10 px-4 flex items-center bg-[#f4f4f4] border-b border-[#e0e0e0] font-mono text-[13px] text-[#525252] truncate">{value || '—'}</div></div>;
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[180px_minmax(0,1fr)] gap-x-3 py-2 border-b border-[#f4f4f4] last:border-b-0 text-[14px]"><div className="text-[#525252]">{k}</div><div className="font-mono text-[13px] break-words">{v}</div></div>;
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
    <div className="max-w-[760px] space-y-4">
      {test.data && <Notice kind={test.data.ok ? 'success' : 'error'}>{test.data.message} · local sign-in {test.data.localLogin ? 'on' : 'off'}</Notice>}
      {save.error && <Notice kind="error">{(save.error as any).message}</Notice>}
      {save.isSuccess && !dirty && <Notice kind="success">Saved</Notice>}
      <Panel title="Single sign-on">
        <SettingRow label="Sign in with the company's identity provider" on={byEnv ? !!eff.on : f.enabled} disabled={byEnv || !edit} onClick={() => set({ enabled: !f.enabled })}
          now={byEnv ? (eff.on ? 'the login page has the button; set by the environment of the server' : 'the environment of the server sets only a part of the values, so the login page has no button')
            : f.enabled ? `the login page has the button "${f.label || 'Sign in with SSO'}"` : 'people sign in with a password of xRules'} />
      </Panel>
      <Panel title="Give these to the provider">
        <Row k="Redirect URI" v={s.redirectUri} />
        <Row k="Post-logout URI" v={s.postLogoutUri} />
        <Row k="Grant" v="authorization_code · PKCE S256 · client_secret_basic" />
      </Panel>
      <Panel title="What the provider gives you">
        {byEnv ? (
          <div className="space-y-4">
            <ReadOnly label="Issuer" value={eff.issuer} />
            <ReadOnly label="Client ID" value={eff.clientId} />
            <ReadOnly label="Client secret" value={s.environment?.secretSet ? 'set' : 'not set'} />
            <ReadOnly label="Button label" value={eff.label} />
            {edit && <Btn kind="tertiary" onClick={() => set({ enabled: true, issuer: f.issuer || eff.issuer, clientId: f.clientId || eff.clientId, label: f.label || eff.label, override: true })}>Set these here instead</Btn>}
          </div>
        ) : (
          <fieldset disabled={!edit} className="space-y-4">
            <Input label="Issuer" id="sso-issuer" mono value={f.issuer} placeholder="https://idp.example.com" onChange={(v: string) => set({ issuer: v })} />
            <Input label="Client ID" id="sso-client" mono value={f.clientId} onChange={(v: string) => set({ clientId: v })} />
            <div>
              <Input label={`Client secret (${f.clearSecret ? 'will be cleared' : s.secret})`} id="sso-secret" type="password" mono value={f.clientSecret} onChange={(v: string) => set({ clientSecret: v, clearSecret: false })} />
              {edit && s.secret !== 'not set' && !f.clientSecret && <button type="button" className="text-[12px] text-[#0f62fe] mt-1 hover:underline" onClick={() => set({ clearSecret: !f.clearSecret })}>{f.clearSecret ? 'Keep secret' : 'Clear secret'}</button>}
            </div>
            <MoreOptions>
              <Input label="Button label" id="sso-label" value={f.label} onChange={(v: string) => set({ label: v })} />
              <Input label="Scopes" id="sso-scopes" mono value={f.scopes} onChange={(v: string) => set({ scopes: v })} />
              <Input label="Groups claim (its groups are the directory groups of Teams)" id="sso-claim" mono value={f.groupsClaim} onChange={(v: string) => set({ groupsClaim: v })} />
            </MoreOptions>
          </fieldset>
        )}
      </Panel>
      {(s.updatedAt || (s.environment && !byEnv)) && <div className="text-[13px] text-[#525252] break-words">
        {s.updatedAt && <div>Last changed {fmtTime(s.updatedAt)}{s.updatedBy ? ` by ${s.updatedBy}` : ''}</div>}
        {s.environment && !byEnv && <div>The environment of the server also has values: {s.environment.issuer} · {s.environment.clientId} · secret {s.environment.secretSet ? 'set' : 'not set'}</div>}
      </div>}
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
    <div className="max-w-[760px] space-y-4">
      {test.data && <Notice kind={test.data.ok ? 'success' : 'error'}>{test.data.message}</Notice>}
      {save.error && <Notice kind="error">{(save.error as any).message}</Notice>}
      {save.isSuccess && !dirty && <Notice kind="success">Saved</Notice>}
      <Panel title="Sign-in connector">
        <SettingRow label="Sign in with the organization portal" on={f.enabled} onClick={() => set({ enabled: !f.enabled })}
          now={f.enabled ? 'people signed in to the portal open xRules with that sign-in' : 'being signed in to the portal does not open xRules'} />
        <div className="mt-4 border-t border-[#e0e0e0] pt-2"><Row k="Sign-in address" v={s.loginStart} /></div>
      </Panel>
      <Panel title="The portal"><div className="space-y-4">
        <Input label="Issuer" id="cn-issuer" mono value={f.issuer} onChange={(v: string) => set({ issuer: v })} />
        <Input label="Keys address (JWKS)" id="cn-jwks" mono value={f.jwksUrl} onChange={(v: string) => set({ jwksUrl: v })} />
        <Input label="Allowed clients" id="cn-clients" mono value={f.allowedClients} onChange={(v: string) => set({ allowedClients: v })} />
        <Input label="Portal sign-in address ({return} = back to xRules)" id="cn-portal" mono value={f.portalLoginUrl} onChange={(v: string) => set({ portalLoginUrl: v })} />
        <Input label="Gateway sign-in check" id="cn-gw" mono value={f.gatewayAuthUrl} onChange={(v: string) => set({ gatewayAuthUrl: v })} />
        <SettingRow label="Trust the token the gateway forwards" on={f.trustGateway} onClick={() => set({ trustGateway: !f.trustGateway })}
          now={f.trustGateway ? 'a token the gateway sends along is taken, after a check with the keys above' : 'the sign-in check above is asked each time'} />
      </div></Panel>
      <Panel title="Who gets in, and with which role"><div className="space-y-4">
        <SettingRow label="Create the account at first sign-in" on={f.autoProvision} onClick={() => set({ autoProvision: !f.autoProvision })}
          now={f.autoProvision ? 'a person without an account gets one' : 'only people who already have an account get in'} />
        <div>
          <label htmlFor="cn-map" className="block text-[12px] text-[#525252] mb-1.5">Roles (one per line: portal role = ADMIN, INTEGRATOR, MEMBER or VIEWER)</label>
          <textarea id="cn-map" className="w-full min-h-[88px] px-4 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] font-mono text-[13px]" value={f.roleMap} onChange={e => set({ roleMap: e.target.value })} />
        </div>
        <Input label="Role when no line matches (empty = refuse)" id="cn-default" mono value={f.defaultRole} onChange={(v: string) => set({ defaultRole: v })} />
      </div></Panel>
      <Panel><MoreOptions open={f.atRoot || !!(f.rolesUrl || f.studioUrl || f.apiUrl)}>
        <Input label="Role claims" id="cn-rclaims" mono value={f.rolesClaims} onChange={(v: string) => set({ rolesClaims: v })} />
        <Input label="Roles address (called with the sign-in token)" id="cn-rurl" mono value={f.rolesUrl} onChange={(v: string) => set({ rolesUrl: v })} />
        <Input label="Roles in that answer" id="cn-rpaths" mono value={f.rolesUrlPaths} onChange={(v: string) => set({ rolesUrlPaths: v })} />
        <Input label="E-mail claim" id="cn-email" mono value={f.emailClaim} onChange={(v: string) => set({ emailClaim: v })} />
        <Input label="Name claim" id="cn-name" mono value={f.nameClaim} onChange={(v: string) => set({ nameClaim: v })} />
        <Input label="Button label" id="cn-label" value={f.label} onChange={(v: string) => set({ label: v })} />
        <Input label="Studio address (empty = server setting)" id="cn-studio" mono value={f.studioUrl} onChange={(v: string) => set({ studioUrl: v })} />
        <Input label="API address (empty = server setting)" id="cn-api" mono value={f.apiUrl} onChange={(v: string) => set({ apiUrl: v })} />
        <SettingRow label="Use for the address without an organization" on={f.atRoot} onClick={() => set({ atRoot: !f.atRoot })}
          now={f.atRoot ? 'the address without an organization in it signs in to this organization' : 'this sign-in answers only at the address of this organization'} />
      </MoreOptions></Panel>
      {s.settings.updatedAt && <div className="text-[13px] text-[#525252]">Last changed {fmtTime(s.settings.updatedAt)}{s.settings.updatedBy ? ` by ${s.settings.updatedBy}` : ''}</div>}
    </div>),
  };
}
