import type { VitalReading, VitalStatus } from '@/lib/performance-data';

const STATUS_COLOR: Record<VitalStatus, string> = {
  GOOD: '#10B981',
  NEEDS_IMPROVEMENT: '#F59E0B',
  POOR: '#DC2626',
  UNKNOWN: '#94A3B8',
};

const STATUS_LABEL: Record<VitalStatus, string> = {
  GOOD: 'Good',
  NEEDS_IMPROVEMENT: 'Needs work',
  POOR: 'Poor',
  UNKNOWN: 'No data',
};

function formatValue(value: number | null, unit: VitalReading['unit']): string {
  if (value == null) return '—';
  if (unit === 'score') return value.toFixed(2);
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

function Reading({ label, value, unit, status }: { label: string; value: number | null; unit: VitalReading['unit']; status: VitalStatus }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className="text-lg font-bold tabular-nums" style={{ color: STATUS_COLOR[status] }}>
        {formatValue(value, unit)}
      </p>
      <p className="text-[11px]" style={{ color: STATUS_COLOR[status] }}>{STATUS_LABEL[status]}</p>
    </div>
  );
}

export function VitalCard({ reading }: { reading: VitalReading }) {
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--panel)] p-4">
      <h3 className="text-sm font-semibold">{reading.metric}</h3>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <Reading label="Lab" value={reading.lab} unit={reading.unit} status={reading.labStatus} />
        <Reading label="Field (CrUX)" value={reading.field} unit={reading.unit} status={reading.fieldStatus} />
      </div>
    </div>
  );
}
