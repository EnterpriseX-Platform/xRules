'use client';
import Link from 'next/link';
import { appLocale } from '@/lib/locale';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams, usePathname } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Panel, Table, Td, Btn, Tabs, Input, Notice, Tag, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { tenantApi, api } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { SafetyConfirm, Switch } from '@/components/SafetyConfirm';

const ROLE_OPTS = [
  { value: 'OWNER', label: 'Owner', hint: 'full control' },
  { value: 'ADMIN', label: 'Admin', hint: 'members, all projects' },
  { value: 'INTEGRATOR', label: 'Integrator', hint: 'rules + Integration' },
  { value: 'MEMBER', label: 'Member', hint: 'rules and flows' },
  { value: 'VIEWER', label: 'Viewer', hint: 'read only' },
];
const roleLabel = (r: string) => ROLE_OPTS.find(o => o.value === r)?.label ?? r;

export default function TenantSettingsPageWrapper() {
  return <Suspense><TenantSettingsPage /></Suspense>;
}

function TenantSettingsPage() {
  const sp = useSearchParams();
  const path = usePathname() || '';
  const q = sp.get('tab');
  const tab = path.endsWith('/members') || q === 'Members' ? 'Members' : path.endsWith('/roles') || q === 'Roles' ? 'Roles' : 'General';
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = t && (t.role === 'OWNER' || t.role === 'ADMIN');
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
      <div>{t && (tab === 'General' ? <General t={t} admin={!!admin} /> : tab === 'Roles' ? <Roles /> : <Members me={t} admin={!!admin} />)}</div>
      </OrgTabs>
    </PageContent>
  );
}

function General({ t, admin }: { t: any; admin: boolean }) {
  const qc = useQueryClient();
  const setWorkspace = useAuth(s => s.setWorkspace);
  const [f, setF] = useState({ name: t.name, description: t.description ?? '' });
  useEffect(() => setF({ name: t.name, description: t.description ?? '' }), [t.name, t.description]);
  const save = useMutation({
    mutationFn: () => tenantApi.update(f),
    onSuccess: (u: any) => { setWorkspace({ id: u.id, slug: u.slug, name: u.name }); qc.invalidateQueries({ queryKey: ['tenant'] }); qc.invalidateQueries({ queryKey: ['tenants'] }); },
  });
  const [askApproval, setAskApproval] = useState(false);
  const approval = useMutation({ mutationFn: (on: boolean) => tenantApi.update({ requireApproval: on, confirm: true } as any), onSuccess: () => { setAskApproval(false); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  const dirty = f.name !== t.name || f.description !== (t.description ?? '');
  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,640px)_1fr] gap-4">
      <Panel title="Details">
        <div className="space-y-4">
          <Input label="Name" id="t-name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
          <Input label="Description" id="t-desc" value={f.description} onChange={(v: string) => setF({ ...f, description: v })} />
          <div>
            <div className="text-[12px] text-[#525252] mb-1">Slug</div>
            <div className="font-mono text-[14px]">{t.slug}</div>
          </div>
          {save.error && <Notice kind="error">{(save.error as any).message}</Notice>}
          {save.isSuccess && !dirty && <Notice kind="success">Saved</Notice>}
          {admin ? <Btn disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Save</Btn>
            : <Notice>Only owners and admins can change these details.</Notice>}
        </div>
      </Panel>
      <Panel title="Going live">
        <label className="flex items-center justify-between gap-4 text-[14px]">
          <span>Require approval from another person</span>
          <Switch label="Require approval from another person" on={t.requireApproval !== false} disabled={!admin || approval.isPending} onClick={() => setAskApproval(true)} />
        </label>
        {askApproval && <SafetyConfirm title={t.requireApproval !== false ? 'Stop requiring approval?' : 'Require approval?'} what={t.requireApproval !== false ? 'Changes will go live without a second person approving them.' : 'Every change will need another person to approve it before it goes live.'}
          busy={approval.isPending} error={approval.error ? String((approval.error as any).message) : null} onClose={() => setAskApproval(false)} onConfirm={() => approval.mutate(!(t.requireApproval !== false))} />}
      </Panel>
      <LocalePanel t={t} admin={admin} />
      <Panel title="Summary">
        <dl className="grid grid-cols-[160px_1fr] gap-y-3 text-[14px]">
          <dt className="text-[#525252]">Your role</dt><dd>{roleLabel(t.role)}</dd>
          <dt className="text-[#525252]">Projects</dt><dd className="tabular-nums">{t.projectCount}</dd>
          <dt className="text-[#525252]">Members</dt><dd className="tabular-nums">{t.memberCount}</dd>
          <dt className="text-[#525252]">API keys</dt><dd className="tabular-nums">{t.apiKeyCount}</dd>
          <dt className="text-[#525252]">API address</dt><dd className="font-mono text-[13px] break-all">/{t.slug}/v&#123;n&#125;/decisions/&#123;name&#125;</dd>
          <dt className="text-[#525252]">Created</dt><dd>{new Date(t.createdAt).toLocaleDateString(appLocale())}</dd>
        </dl>
      </Panel>
    </div>
  );
}

/** Dates and numbers (locale) and the currency money words use: the organization's own. */
function LocalePanel({ t, admin }: { t: any; admin: boolean }) {
  const qc = useQueryClient();
  const [loc, setLoc] = useState<string>(t.locale || 'en-GB'); const [cur, setCur] = useState<string>(t.currency || '');
  const m = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ locale: loc, currency: cur } as any), onSuccess: () => qc.invalidateQueries({ queryKey: ['tenant'] }) });
  const dirty = loc !== (t.locale || 'en-GB') || cur !== (t.currency || '');
  let sample = ''; try { sample = new Date().toLocaleString(loc, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' · ' + (12345.6).toLocaleString(loc); } catch { sample = 'Not a locale'; }
  return (
    <Panel title="Locale and currency">
      <div className="grid gap-4 sm:grid-cols-2 max-w-[640px]">
        <label className="block"><span className="block text-[12px] text-[#525252] mb-1.5">Locale (dates and numbers)</span><input disabled={!admin} value={loc} onChange={e => setLoc(e.target.value)} placeholder="th-TH" className="w-full h-10 px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none" /></label>
        <label className="block"><span className="block text-[12px] text-[#525252] mb-1.5">Currency (money words in templates)</span><input disabled={!admin} value={cur} onChange={e => setCur(e.target.value)} placeholder="THB" className="w-full h-10 px-3 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] outline-none" /></label>
      </div>
      <div className="mt-2 text-[13px] text-[#525252]">Shows as: {sample}</div>
      {m.error && <div className="mt-2 text-[13px] text-[#da1e28]">{String((m.error as any).message)}</div>}
      {admin && <button type="button" disabled={!dirty || m.isPending} onClick={() => m.mutate()} className="mt-3 h-10 px-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40">Save</button>}
    </Panel>
  );
}

function Members({ me, admin }: { me: any; admin: boolean }) {
  const qc = useQueryClient();
  const user = useAuth(s => s.user);
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const inv = () => { qc.invalidateQueries({ queryKey: ['tenant-members'] }); qc.invalidateQueries({ queryKey: ['tenant'] }); };
  const [add, setAdd] = useState({ email: '', role: 'MEMBER' });
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const onErr = (e: any) => setErr(e.message);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);
  const addM = useMutation({ mutationFn: () => tenantApi.addMember(add), onSuccess: (m: any) => { setIssued(m?.tempPassword ? { email: m.email, password: m.tempPassword } : null); setAdd({ email: '', role: 'MEMBER' }); setErr(null); setOpen(false); inv(); }, onError: onErr });
  const tuneM = useMutation({ mutationFn: (v: { userId: string; canTune: boolean }) => api.put(`/tenant/members/${v.userId}`, { canTune: v.canTune }), onSuccess: () => { setErr(null); inv(); }, onError: onErr });
  const approveM = useMutation({ mutationFn: (v: { userId: string; canApprove: boolean }) => api.put(`/tenant/members/${v.userId}`, { canApprove: v.canApprove }), onSuccess: () => { setErr(null); inv(); }, onError: onErr });
  const { data: accessCfg } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), retry: false });
  const teamsOn = !!(accessCfg as any)?.enabled;
  const teamsOf = (userId: string) => (((accessCfg as any)?.teams || []) as any[]).filter(t => (t.members || []).includes(userId)).map(t => t.name);
  const roleM = useMutation({ mutationFn: (v: { userId: string; role: string }) => tenantApi.setRole(v.userId, v.role), onSuccess: () => { setErr(null); inv(); }, onError: onErr });
  const delM = useMutation({ mutationFn: (userId: string) => tenantApi.removeMember(userId), onSuccess: () => { setErr(null); setRemoving(null); inv(); qc.invalidateQueries({ queryKey: ['tenant-removed'] }); }, onError: onErr });
  const [removing, setRemoving] = useState<any>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const { data: removed = [] } = useQuery({ queryKey: ['tenant-removed'], queryFn: () => api.get<any[]>('/tenant/members/removed'), enabled: admin });
  const restoreM = useMutation({ mutationFn: (id: string) => api.post(`/tenant/members/removed/${id}/restore`, {}), onSuccess: () => { setErr(null); inv(); qc.invalidateQueries({ queryKey: ['tenant-removed'] }); }, onError: onErr });
  const opts = me.role === 'OWNER' ? ROLE_OPTS : ROLE_OPTS.filter(o => o.value !== 'OWNER');

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <span className="text-[13px] text-[#525252] tabular-nums">{members.length} members</span>
        {admin && <Btn onClick={() => { setErr(null); setOpen(true); }}>Add member</Btn>}
      </div>
      {issued && (
        <div className="border-l-4 border-[#0f62fe] bg-[#edf5ff] px-4 py-3 text-[14px]">
          New account <span className="font-mono">{issued.email}</span> · temporary password <span className="font-mono font-semibold select-all">{issued.password}</span>
          <button type="button" className="ml-3 text-[#0f62fe] hover:underline" onClick={() => navigator.clipboard?.writeText(issued.password)}>Copy</button>
          <button type="button" className="ml-3 text-[#525252] hover:underline" onClick={() => setIssued(null)}>Hide</button>
        </div>
      )}
      {open && (
        <Modal title="Add member" onClose={() => setOpen(false)} onSubmit={() => addM.mutate()} submitLabel="Add" submitDisabled={!add.email.trim() || addM.isPending} error={err}>
          <Input label="Email" id="m-email" value={add.email} onChange={(v: string) => setAdd({ ...add, email: v })} placeholder="name@company.com" />
          <div>
            <div className="text-[12px] text-[#525252] mb-1">Role</div>
            <Dropdown id="m-role" value={add.role} options={opts} onChange={v => setAdd({ ...add, role: v })} />
          </div>
        </Modal>
      )}
      {removing && (
        <Modal title={removing.self ? 'Leave organization' : 'Remove member'} onClose={() => setRemoving(null)} danger
          onSubmit={() => delM.mutate(removing.userId)} submitLabel={removing.self ? 'Leave' : 'Remove'} submitDisabled={delM.isPending} error={err}>
          <div>{removing.name || removing.email} <span className="font-mono text-[13px] text-[#525252]">{removing.email}</span></div>
        </Modal>
      )}

      {err && !open && <Notice kind="error">{err}</Notice>}
      <div className="bg-white border border-[#e0e0e0]">
        {members.map((m: any) => {
          const self = m.userId === user?.id;
          const canEdit = admin && (me.role === 'OWNER' || m.role !== 'OWNER');
          const always = m.role === 'OWNER' || m.role === 'ADMIN';
          return (
            <div key={m.userId} className="grid grid-cols-[minmax(200px,1fr)_160px_110px_210px_90px] items-center gap-x-4 px-4 py-3 border-b border-[#e0e0e0] last:border-b-0 max-md:grid-cols-1 max-md:gap-y-2">
              <div className="min-w-0">
                <div className="text-[14px] text-[#161616]">{m.name || m.email}{self && <span className="ml-2 text-[12px] text-[#525252]">(you)</span>}</div>
                <div className="text-[12px] text-[#525252] font-mono truncate">{m.email}</div>
              </div>
              {teamsOn ? <div className="col-span-3 flex flex-wrap items-center gap-2 text-[13px]">
                {/* one permission model: rights come from teams (Settings › Teams); owners and admins keep everything */}
                {always && <span className="inline-flex h-6 px-2 items-center bg-[#e0e0e0]">{roleLabel(m.role)}</span>}
                {teamsOf(m.userId).map((t: string) => <span key={t} className="inline-flex h-6 px-2 items-center bg-[#e0e0e0]">{t}</span>)}
                {!always && !teamsOf(m.userId).length && <span className="text-[#525252]">No team</span>}
                <Link href="/settings/teams" className="text-[#0f62fe]">Teams</Link>
              </div> : <>
              <div>{canEdit && !self ? <Dropdown value={m.role} options={opts} onChange={v => v !== m.role && roleM.mutate({ userId: m.userId, role: v })} /> : <span className="block px-4 text-[14px]">{roleLabel(m.role)}</span>}</div>
              <div>{!always && (canEdit ? <label className="flex items-center gap-2 text-[13px] text-[#525252] cursor-pointer"><input type="checkbox" aria-label={`Approver ${m.email}`} checked={!!m.canApprove} onChange={e => approveM.mutate({ userId: m.userId, canApprove: e.target.checked })} />Approver</label>
                : m.canApprove ? <span className="text-[13px] text-[#525252]">Approver</span> : null)}</div>
              <div>{!always && (canEdit ? <label className="flex items-center gap-2 text-[13px] text-[#525252] cursor-pointer"><input type="checkbox" aria-label={`Can tune live parameters ${m.email}`} checked={!!m.canTune} onChange={e => tuneM.mutate({ userId: m.userId, canTune: e.target.checked })} />Can tune live parameters</label>
                : m.canTune ? <span className="text-[13px] text-[#525252]">Can tune live parameters</span> : null)}</div>
              </>}
              <div className="text-right">{(canEdit || self) && <Btn kind="ghost" onClick={() => { setErr(null); setRemoving({ ...m, self }); }}>{self ? 'Leave' : 'Remove'}</Btn>}</div>
            </div>
          );
        })}
      </div>
      {admin && (removed as any[]).length > 0 && (
        <div>
          <button type="button" className="h-8 text-[13px] text-[#0f62fe] hover:underline" onClick={() => setShowRemoved(v => !v)} aria-expanded={showRemoved}>
            {showRemoved ? '▾' : '▸'} Removed members ({(removed as any[]).length})
          </button>
          {showRemoved && (
            <div className="bg-white border border-[#e0e0e0]">
              {(removed as any[]).map((r: any) => (
                <div key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 border-b border-[#e0e0e0] last:border-b-0">
                  <div className="flex-1 min-w-[200px]">
                    <div className="text-[14px] text-[#525252]">{r.name || r.email}</div>
                    <div className="text-[12px] text-[#6f6f6f] font-mono truncate">{r.email}</div>
                  </div>
                  <span className="text-[13px] text-[#525252] w-[150px]">{roleLabel(r.role)}</span>
                  <span className="text-[12px] text-[#6f6f6f]">Removed {new Date(r.removedAt).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' })}{r.removedBy ? ` by ${r.removedBy}` : ''}</span>
                  <Btn kind="ghost" onClick={() => restoreM.mutate(r.id)}>Restore</Btn>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const CAN: [string, (boolean | 'flag')[]][] = [
  // Owner, Admin, Integrator, Member, Viewer
  ['View rules, flows and results',            [true, true, true, true, true]],
  ['Create and edit rules and flows',          [true, true, true, true, false]],
  ['Publish and release',                      [true, true, true, true, false]],
  ['Approve changes',                          [true, true, 'flag', 'flag', false]],
  ['REST APIs, triggers, data sets, connections', [true, true, true, false, false]],
  ['Projects and project access',              [true, true, false, false, false]],
  ['Members, API keys, webhooks',              [true, true, false, false, false]],
  ['Organization details, add owners',         [true, false, false, false, false]],
];
function Roles() {
  return (
    <div className="bg-white border border-[#e0e0e0] overflow-x-auto">
      <table className="w-full min-w-[520px] text-[14px]">
        <thead><tr className="h-11 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]">
          <th className="px-4 font-normal">Permission</th>
          {ROLE_OPTS.map(r => <th key={r.value} className="px-3 font-normal text-center w-[76px]">{r.label}</th>)}
        </tr></thead>
        <tbody>
          {CAN.map(([what, v]) => (
            <tr key={what} className="h-11 border-b border-[#f4f4f4]">
              <td className="px-4 text-[#161616]">{what}</td>
              {v.map((ok, i) => <td key={i} className="text-center">{ok === 'flag' ? <span className="text-[12px] text-[#525252]">if Approver</span> : ok ? <span className="text-[#161616]">✓</span> : <span className="text-[#c6c6c6]">—</span>}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
