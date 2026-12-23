// An address with no page behind it: said in the product's own look, with the way back.
import { BASE } from '@/lib/tenant-path';

export function NotFoundPage() {
  return (
    <main className="min-h-screen bg-[#f4f4f4] flex items-start justify-center px-6 pt-[20vh]">
      <div className="w-full max-w-[400px] bg-white border border-[#e0e0e0] p-6">
        <h1 className="m-0 text-[20px] leading-7 font-normal text-[#161616]">Page not found</h1>
        <p className="mt-2 mb-6 text-[14px] leading-5 text-[#525252]">The address is wrong, the item was deleted, or it belongs to another organization.</p>
        {/* a plain link: the start page works out where this person belongs */}
        <a href={`${BASE}/`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">Go to the start page</a>
      </div>
    </main>
  );
}
