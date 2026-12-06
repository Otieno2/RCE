import { z } from 'zod';
import { APPLIANCE_TYPES, LEAK_CALC_METHODS } from './enums.js';

export const cadenceSchema = z.object({
  months: z.number().int().positive(),
});

export const inspectionRuleSchema = z.object({
  applies_to: z.array(z.enum(APPLIANCE_TYPES)).min(1),
  min_lbs: z.number().nonnegative(),
  max_lbs_exclusive: z.number().positive().optional(),
  cadence: cadenceSchema,
  clear_after_clean_periods: z.number().int().positive(),
});

export const rulesetSchema = z.object({
  regime: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  effective_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effective_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  applicability: z.object({
    min_full_charge_lbs: z.number().positive(),
    min_gwp_exclusive: z.number(),
    excluded_subsectors: z.array(z.string()),
  }),
  leak_rate: z.object({
    methods: z.array(z.enum(LEAK_CALC_METHODS)).min(1),
    thresholds_pct: z.object({
      industrial_process_refrigeration: z.number(),
      commercial_refrigeration: z.number(),
      comfort_cooling: z.number(),
      refrigerated_transport: z.number(),
      other: z.number(),
    }),
    comparison: z.enum(['exceeds', 'at_or_exceeds']),
    first_addition_anchor: z.enum(['commissioned_on', 'addition_day']).optional(),
    annualizing_min_days: z.number().positive().optional(),
  }),
  repair: z.object({
    window_days: z.number().int().positive(),
    window_days_industrial_shutdown: z.number().int().positive(),
    suspend_when: z.array(z.string()),
  }),
  verification: z.object({
    followup_days_after_initial_pass: z.number().int().positive(),
    anchor: z.enum(['initial_pass', 'repair']).optional(),
  }),
  inspections: z.array(inspectionRuleSchema),
  retrofit_retirement: z.object({
    plan_due_days: z.number().int().positive(),
    completion_years: z.number().positive(),
    relief_window_days: z.number().int().positive(),
  }),
  chronic_leak: z.object({
    watch_pct_of_full_charge: z.number().positive().default(100),
    loss_pct_of_full_charge: z.number().positive(),
    report_due: z.object({
      month: z.number().int().min(1).max(12),
      day: z.number().int().min(1).max(31),
      year_offset: z.number().int(),
    }),
  }),
  purged_refrigerant: z.object({
    min_destruction_efficiency_pct: z.number(),
  }),
  ald: z.object({
    required_min_lbs: z.number().positive(),
    new_equipment_from: z.string(),
    existing_2017_2025_by: z.string(),
    suppress_inspections: z.boolean().default(true),
  }),
  records: z.object({
    retention_years: z.number().int().positive(),
  }),
  reporting: z.object({
    channel: z.string(),
    forms: z.array(z.string()),
  }),
  verify: z.array(z.string()).default([]),
});

export type Ruleset = z.infer<typeof rulesetSchema>;
export type InspectionRule = z.infer<typeof inspectionRuleSchema>;

export function parseRuleset(input: unknown): Ruleset {
  return rulesetSchema.parse(input);
}
