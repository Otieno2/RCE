-- Ruleset seed generated from rulesets/AIM_ER_R_2026.1.0.json.
-- rules_sha256: 538be7c2a9ef620b12164724b45b3f4bca1d1cd2353fc55e42e38f0fb4e8b90d
-- Status 'approved' pending SME sign-off; the verify list is non-empty, so the
-- loader refuses to promote it to 'active' in production.
insert into regulatory_rulesets (id, regime, version, effective_from, status, rules, rules_sha256, source_refs, notes)
values (
  '01940000-0000-7000-8000-00000000ffff',
  'AIM_ER_R',
  '2026.1.0',
  date '2026-01-01',
  'approved',
  '{"ald":{"existing_2017_2025_by":"2027-01-01","new_equipment_from":"2026-01-01","required_min_lbs":1500,"suppress_inspections":true},"applicability":{"excluded_subsectors":["residential_light_commercial_ac"],"min_full_charge_lbs":15,"min_gwp_exclusive":53},"chronic_leak":{"loss_pct_of_full_charge":125,"report_due":{"day":1,"month":3,"year_offset":1},"watch_pct_of_full_charge":100},"effective_from":"2026-01-01","inspections":[{"applies_to":["commercial_refrigeration","industrial_process_refrigeration"],"cadence":{"months":3},"clear_after_clean_periods":4,"min_lbs":500},{"applies_to":["commercial_refrigeration","industrial_process_refrigeration"],"cadence":{"months":12},"clear_after_clean_periods":1,"max_lbs_exclusive":500,"min_lbs":15},{"applies_to":["comfort_cooling","refrigerated_transport","other"],"cadence":{"months":12},"clear_after_clean_periods":1,"min_lbs":15}],"leak_rate":{"comparison":"exceeds","first_addition_anchor":"commissioned_on","methods":["annualizing","rolling_average"],"thresholds_pct":{"comfort_cooling":10,"commercial_refrigeration":20,"industrial_process_refrigeration":30,"other":10,"refrigerated_transport":10}},"purged_refrigerant":{"min_destruction_efficiency_pct":98},"records":{"retention_years":3},"regime":"AIM_ER_R","repair":{"suspend_when":["evacuated_and_shut_down"],"window_days":30,"window_days_industrial_shutdown":120},"reporting":{"channel":"HAWK","forms":["chronic_leak","leak_repair_extension","retrofit_retirement_extension","relief_from_plan"]},"retrofit_retirement":{"completion_years":1,"plan_due_days":30,"relief_window_days":180},"verification":{"anchor":"initial_pass","followup_days_after_initial_pass":10},"verify":["leak_rate.comparison","verification.followup_days_after_initial_pass","ald"],"version":"2026.1.0"}'::jsonb,
  '538be7c2a9ef620b12164724b45b3f4bca1d1cd2353fc55e42e38f0fb4e8b90d',
  '[{"cite": "40 CFR Part 84 Subpart C", "url": "https://www.ecfr.gov/current/title-40/part-84/subpart-c"}]'::jsonb,
  'Draft for build. Verify items open: leak_rate.comparison, verification.followup_days_after_initial_pass, ald.'
)
on conflict (regime, version) do update
  set rules = excluded.rules,
      rules_sha256 = excluded.rules_sha256,
      notes = excluded.notes;
