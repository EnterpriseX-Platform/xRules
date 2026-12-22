import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
// /projects/{id} (breadcrumb target) opens the project's products.
export default function ProjectHome({ params }: { params: { projectId: string } }) {
  redirect(`${tenantPrefix()}/p/${params.projectId}/topics`);
}

/** /{tenant} of this request (the middleware passes it on), or nothing on an old un-prefixed URL. */
function tenantPrefix() { const t = headers().get('x-xr-tenant'); return t ? `/${t}` : ''; }
