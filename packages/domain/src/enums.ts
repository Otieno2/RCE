export const SERVICE_EVENT_TYPES = [
  'refrigerant_add',
  'refrigerant_recover',
  'leak_inspection',
  'leak_repair',
  'verification_initial',
  'verification_followup',
  'charge_verification',
  'calc_method_change',
  'ald_audit',
  'mothball_start',
  'mothball_end',
  'purge_destroyed',
  'retirement',
  'note',
] as const;

export type ServiceEventType = (typeof SERVICE_EVENT_TYPES)[number];

export const APPLIANCE_TYPES = [
  'industrial_process_refrigeration',
  'commercial_refrigeration',
  'comfort_cooling',
  'refrigerated_transport',
  'other',
] as const;

export type ApplianceType = (typeof APPLIANCE_TYPES)[number];

export const LEAK_CALC_METHODS = ['annualizing', 'rolling_average'] as const;
export type LeakCalcMethod = (typeof LEAK_CALC_METHODS)[number];

export const LEAK_EVENT_STATUSES = [
  'repair_due',
  'verification_pending',
  'plan_required',
  'plan_active',
  'resolved_repaired',
  'resolved_retired',
  'resolved_relief',
  'void',
] as const;

export type LeakEventStatus = (typeof LEAK_EVENT_STATUSES)[number];

export const DEADLINE_KINDS = [
  'repair_due',
  'initial_verification_due',
  'followup_verification_due',
  'inspection_due',
  'plan_due',
  'retrofit_complete_due',
  'relief_window_ends',
  'extension_window_ends',
  'chronic_report_due',
  'ald_audit_due',
] as const;

export type DeadlineKind = (typeof DEADLINE_KINDS)[number];

export const MEMBER_ROLES = [
  'owner_admin',
  'owner_viewer',
  'contractor_admin',
  'technician',
] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

export const APPLIANCE_STATUSES = ['active', 'mothballed', 'retired'] as const;
export type ApplianceStatus = (typeof APPLIANCE_STATUSES)[number];
