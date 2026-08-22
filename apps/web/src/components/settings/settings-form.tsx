'use client';

import { useState } from 'react';
import { updateProjectSettingsAction } from '@/app/actions/settings-actions';
import type { ProjectSettingsView } from '@/lib/project-settings';

export function SettingsForm({ settings }: { settings: ProjectSettingsView }) {
  const [maxPages, setMaxPages] = useState(settings.crawlConfig.maxPages);
  const [maxDepth, setMaxDepth] = useState(settings.crawlConfig.maxDepth);
  const [renderJs, setRenderJs] = useState(settings.crawlConfig.renderJs);
  const [scheduleActive, setScheduleActive] = useState(settings.schedule?.isActive ?? false);
  const [frequency, setFrequency] = useState<'WEEKLY' | 'MONTHLY'>(
    settings.schedule?.frequency === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY',
  );
  const [notifyEmails, setNotifyEmails] = useState(settings.schedule?.notifyEmails.join(', ') ?? '');
  const [webhookUrl, setWebhookUrl] = useState(settings.schedule?.webhookUrl ?? '');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ saved: boolean; message: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    const result = await updateProjectSettingsAction({
      projectId: settings.projectId, maxPages, maxDepth, renderJs,
      scheduleActive, frequency, notifyEmails, webhookUrl,
    });
    setFeedback(result);
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-semibold">Crawl settings</h2>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="text-xs font-medium">
            Max pages per audit
            <input
              type="number" min={1} max={5000} value={maxPages}
              onChange={(e) => setMaxPages(Number(e.target.value))}
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            Max crawl depth
            <input
              type="number" min={1} max={20} value={maxDepth}
              onChange={(e) => setMaxDepth(Number(e.target.value))}
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
            />
          </label>
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={renderJs} onChange={(e) => setRenderJs(e.target.checked)} className="h-4 w-4" />
          Enable JS-rendering escalation for SPA/JS-heavy pages
        </label>
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-semibold">Automated audits</h2>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={scheduleActive} onChange={(e) => setScheduleActive(e.target.checked)} className="h-4 w-4" />
          Run this project on a schedule
        </label>
        {scheduleActive && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Frequency
              <select
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as 'WEEKLY' | 'MONTHLY')}
                className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
              >
                <option value="WEEKLY">Weekly</option>
                <option value="MONTHLY">Monthly</option>
              </select>
            </label>
            {settings.schedule?.nextRunAt && (
              <p className="self-end text-xs text-[var(--muted)]">
                Next run: {new Date(settings.schedule.nextRunAt).toLocaleString()}
              </p>
            )}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-5">
        <h2 className="text-sm font-semibold">Alerts</h2>
        <div className="mt-3 grid gap-4">
          <label className="text-xs font-medium">
            Notify emails (comma-separated)
            <input
              value={notifyEmails} onChange={(e) => setNotifyEmails(e.target.value)}
              placeholder="team@agency.com, client@company.com"
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            Webhook URL
            <input
              value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://hooks.slack.com/..."
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-sm"
            />
          </label>
        </div>
      </section>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Save settings'}
        </button>
        {feedback && (
          <p className={`text-sm ${feedback.saved ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
            {feedback.message}
          </p>
        )}
      </div>
    </form>
  );
}
