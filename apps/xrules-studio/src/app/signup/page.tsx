'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { SignInFrame, SignInError } from '@/components/auth/SignInFrame';
import { Btn, Input } from '@/components/pipeline/ui';
import { authApi } from '@/lib/api';
import { useAuth } from '@/lib/store';

export default function SignupPage() {
  const router = useRouter();
  const setAuth = useAuth((s) => s.setAuth);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await authApi.signup({ name, email, password, workspaceName });
      const tenant = res.user?.tenantId || 'default';
      setAuth(res.access_token || res.token, res.user, { id: '', slug: tenant, name: tenant });
      router.push(`/`);
    } catch (e: any) {
      setError(e.message || 'Signup failed');
    } finally {
      setLoading(false);
    }
  }

  const missing = !name.trim() || !workspaceName.trim() || !email.trim() || password.length < 8;
  return (
    <SignInFrame title="Create account">
      <form onSubmit={submit} className="space-y-4">
        <Input id="signup-name" label="Your name" autoComplete="name" autoFocus value={name} onChange={setName} />
        <Input id="signup-tenant" label="Organization name" value={workspaceName} onChange={setWorkspaceName} />
        <Input id="signup-email" label="E-mail" type="email" autoComplete="username" value={email} onChange={setEmail} />
        <Input id="signup-password" label="Password, 8 characters or more" type="password" autoComplete="new-password" value={password} onChange={setPassword} />
        {error && <SignInError>{error}</SignInError>}
        <Btn type="submit" disabled={loading || missing} className="w-full !h-12 !mt-6">Create account</Btn>
      </form>
      <div className="text-[14px] text-[#525252]">Already have an account? <Link href="/login" className="text-[#0f62fe] hover:underline">Sign in</Link></div>
    </SignInFrame>
  );
}
