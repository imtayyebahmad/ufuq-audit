import type { Metadata } from 'next';
import { getProjectSettings } from '@/lib/project-settings';
import { SettingsForm } from '@/components/settings/settings-form';
import { ApiKeysPanel } from '@/components/settings/api-keys-panel';

export const metadata: Metadata = { title: 'Project Settings — UfuqAudit' };
export const dynamic = 'force-dynamic';

export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const settings = await getProjectSettings(projectId);

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      {settings.source === 'MOCK' && (
        <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-blue-300/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-900 dark:text-blue-200">
          <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
            Sample data
          </span>
          <span>{settings.fallbackReason}</span>
        </div>
      )}

      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[var(--muted)]">Project Settings</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight">{settings.projectName}</h1>
      <p className="mt-1 text-sm text-[var(--muted)]">
        {settings.domains.map((d) => d.hostname).join(', ') || 'No domains configured yet.'}
      </p>

      <div className="mt-6">
        <SettingsForm settings={settings} />
      </div>

      <div className="mt-6">
        <ApiKeysPanel projectId={settings.projectId} apiKeys={settings.apiKeys} />
      </div>
    </main>
  );
}
