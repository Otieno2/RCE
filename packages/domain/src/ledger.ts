import { z } from 'zod';
import {
  APPLIANCE_STATUSES,
  APPLIANCE_TYPES,
  LEAK_CALC_METHODS,
  LEAK_EVENT_STATUSES,
  SERVICE_EVENT_TYPES,
} from './enums.js';
import { quantityInputSchema } from './units.js';

export const ledgerEventSchema = z.object({
  id: z.string().uuid(),
  event_type: z.enum(SERVICE_EVENT_TYPES),
  occurred_at: z.string(),
  quantity_lbs: z.number().nonnegative().optional(),
  quantity_input: quantityInputSchema.optional(),
  payload: z.record(z.unknown()).default({}),
  warnings: z.array(z.string()).default([]),
  amends_event_id: z.string().uuid().optional(),
  amendment_kind: z.enum(['correction', 'void']).optional(),
});

export type LedgerEvent = z.infer<typeof ledgerEventSchema>;

export const chargeRevisionSchema = z.object({
  full_charge_lbs: z.number().positive(),
  method: z.string(),
  effective_at: z.string(),
});

export const applianceSnapshotSchema = z.object({
  id: z.string().uuid(),
  unique_description: z.string().optional(),
  appliance_type: z.enum(APPLIANCE_TYPES),
  subsector: z.string().optional(),
  refrigerant_code: z.string(),
  refrigerant_gwp_ar4: z.number().optional(),
  manufacturer: z.string().optional(),
  model: z.string().optional(),
  serial: z.string().optional(),
  location_note: z.string().optional(),
  asset_tag: z.string().optional(),
  full_charge_lbs: z.number().positive(),
  full_charge_method: z.string(),
  leak_calc_method: z.enum(LEAK_CALC_METHODS),
  commissioned_on: z.string().optional(),
  status: z.enum(APPLIANCE_STATUSES).default('active'),
  has_ald: z.boolean().default(false),
  ald_in_service_on: z.string().optional(),
  charge_revisions: z.array(chargeRevisionSchema).default([]),
});

export type ApplianceSnapshot = z.infer<typeof applianceSnapshotSchema>;

export const deadlineSpecSchema = z.object({
  kind: z.enum([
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
  ]),
  due_at: z.string(),
  rule_ref: z.string(),
  leak_event_id: z.string().uuid().optional(),
});

export type DeadlineSpec = z.infer<typeof deadlineSpecSchema>;

export const leakEventStateSchema = z.object({
  trigger_event_id: z.string(),
  exceeded_at: z.string(),
  leak_rate_pct: z.string(),
  calc_method: z.enum(LEAK_CALC_METHODS),
  threshold_pct: z.number(),
  repair_window_days: z.number().int(),
  repair_due_at: z.string(),
  status: z.enum(LEAK_EVENT_STATUSES),
  plan_due_on: z.string().optional(),
  plan_date: z.string().optional(),
  completion_due_on: z.string().optional(),
  relief_eligible_until: z.string().optional(),
});

export type LeakEventState = z.infer<typeof leakEventStateSchema>;

export const determinationSchema = z.object({
  coverage: z.object({
    covered: z.boolean(),
    reasons: z.array(z.string()),
  }),
  leakRates: z.array(
    z.object({
      eventId: z.string(),
      method: z.enum(LEAK_CALC_METHODS),
      ratePct: z.string(),
      thresholdPct: z.number(),
      exceeded: z.boolean(),
    }),
  ),
  leakEvents: z.array(leakEventStateSchema),
  deadlines: z.array(deadlineSpecSchema),
  inspection: z.object({
    nextDueAt: z.string().nullable(),
    reason: z.string(),
  }),
  chronicWatch: z.object({
    ytdLossPct: z.string(),
    flagged: z.boolean(),
    chronic: z.boolean(),
  }),
  warnings: z.array(z.string()),
});

export type Determination = z.infer<typeof determinationSchema>;
