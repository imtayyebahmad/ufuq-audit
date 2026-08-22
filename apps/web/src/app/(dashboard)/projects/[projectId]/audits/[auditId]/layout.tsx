import { SubNav } from '@/components/audit/sub-nav';

/**
 * Shared tab strip for every audit-scoped view (Overview, Issues, AEO, GEO,
 * Performance). One layout file so Next only mounts `SubNav` once per audit
 * and each tab switch is a normal client-side navigation, not a full remount.
 */
export default async function AuditLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string; auditId: string }>;
}) {
  const { projectId, auditId } = await params;
  return (
    <>
      <SubNav projectId={projectId} auditId={auditId} />
      {children}
    </>
  );
}
