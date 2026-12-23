import { Logo } from '@/components/ui/Logo';

/** The sign-in look (the same as the IdP's page, apps/xrules-identity/static/idp.css): product name above one white card. */
export function SignInFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[#f4f4f4] flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-[400px]">
        <div className="flex items-center gap-3 mb-6 text-[28px] leading-9 font-normal text-[#161616]"><Logo className="h-8 w-8" />xRules</div>
        <div className="panel-box p-6 space-y-5">
          <h1 className="text-[20px] leading-7 font-normal text-[#161616]">{title}</h1>
          {children}
        </div>
      </div>
    </div>
  );
}
export const SignInError = ({ children }: { children: React.ReactNode }) =>
  <p role="alert" className="px-4 py-3 rounded text-[14px] bg-[#fff1f1] text-[#a2191f] shadow-[inset_3px_0_0_#da1e28]">{children}</p>;
