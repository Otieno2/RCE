import type { LedgerEvent } from '@rce/domain';

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function auditCsv(rows: (LedgerEvent & {
  authoredOrgId?: string;
  recordedBy?: string;
  applianceId?: string;
})[]): string {
  const header = [
    'event_id',
    'appliance_id',
    'event_type',
    'occurred_at',
    'quantity_lbs',
    'source',
    'authored_org_id',
    'recorded_by',
    'warnings',
    'amends_event_id',
    'amendment_kind',
  ].join(',');
  const lines = rows.map((r) =>
    [
      r.id,
      r.applianceId ?? '',
      r.event_type,
      r.occurred_at,
      r.quantity_lbs !== undefined ? r.quantity_lbs.toString() : '',
      'manual',
      r.authoredOrgId ?? '',
      r.recordedBy ?? '',
      r.warnings.join('|'),
      r.amends_event_id ?? '',
      r.amendment_kind ?? '',
    ]
      .map((v) => csvEscape(String(v)))
      .join(','),
  );
  return [header, ...lines].join('\n') + '\n';
}
