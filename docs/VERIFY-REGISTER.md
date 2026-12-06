# VERIFY register (spec 2.3)

Every item below must be signed off by a compliance SME against the current
text of 40 CFR Part 84, Subpart C before the code that depends on it is
promoted to production. A ruleset with a non-empty `verify` list is blocked
from `active` status by `rulesetIsPromotable` in `@rce/rules`.

| ID | Provision | Where modeled | Status |
|----|-----------|---------------|--------|
| V-1 | First-addition anchor for the annualizing method | `ruleset.leak_rate.first_addition_anchor`; fixture 005/006 | open |
| V-2 | Boundary comparison (exceeds vs at-or-exceeds) and rounding | `ruleset.leak_rate.comparison`; fixtures 003/004 ship both interpretations | open |
| V-3 | Verification pass/fail semantics and repeat tests | lifecycle in `@rce/rules` | open |
| V-4 | Multi-circuit systems: parent with child circuits | `appliances.parent_appliance_id` | open |
| V-5 | Allowed full-charge methods; calc-on-every-addition exceptions | `appliances.full_charge_method`; `packages/ocr` confirmation flow | open |
| V-6 | Extension request effect on due dates | `leak_events.extension` | open |
| V-7 | Follow-up test anchor (initial pass vs repair) | `ruleset.verification.anchor`; GWP/AR4 values in `db/seeds` | open |
| V-8 | Technician EPA 608 cert record fields | `technician_profiles` | open |
| V-9 | ALD inspection suppression | `ruleset.ald.suppress_inspections` | open |
| V-10 | Chronic-leak YTD definition (calendar year vs rolling) | `computeChronicWatch`; fixture 009 | open |
| — | Retroactive recalculation after charge revisions | conflict policy table, spec 4.4 | open |
