import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
// /projects/{id}/integrations (breadcrumb target) opens API Keys.
export default function IntegrationsHome({ params }: { params: { projectId: string } }) {
  redirect(`${tenantPrefix()}/p/${params.projectId}/integrations/api-keys`);
}

/** /{tenant} of this request (the middleware passes it on), or nothing on an old un-prefixed URL. */
function tenantPrefix() { const t = headers().get('x-xr-tenant'); return t ? `/${t}` : ''; }
