# ADR-0002: Excel generation library for EPA report templates

Status: Accepted (2026-12-08)

## Context

The Chronic Leak Report must be delivered as a filled-in copy of the current EPA
template, preserving its protection and validation (spec section 8). Candidates:
ExcelJS (Node) or an openpyxl side-service.

## Decision

**ExcelJS**, in-process in the API. No Python side-service: the spec keeps one
TypeScript runtime for server and device code, and a second runtime for one file
format would split deployment, testing, and CI.

The spike is complete; `@rce/reports` now ships `buildChronicLeakWorkbook()`
behind it.

## Spike results

Template: EPA "HFC Chronic Leak Report", form #3520-36, r1.0 (2026-01-22),
OMB 2060-0760. Downloaded from EPA's ER&R reporting-resources page and vendored at
`packages/reports/templates/` (see `templates/PROVENANCE.md` for the URL and
replacement procedure).

Form structure: five sheets — Instructions; Company & Facility Information
(sections 1–2); Leaking Appliances (section 3, up to 200 rows, six dated
additions per appliance); Cause & Repair (section 4, appliance IDs are formulas
mirroring section 3); Lists (lookup columns with spacer columns between them).

Findings with ExcelJS 4.x:

- Cell values, styles, tables, and formulas round-trip correctly. Section 4's
  mirror formulas survive.
- Sheet protection is **not** round-tripped (dropped on load; the `protect()`
  API did not re-emit it in our runs). The EPA form protects sheets without a
  password.
- Data validations are **not** re-emitted on save, including the x14 extension
  validations (the appliance-type, refrigerant-type, and state dropdowns).

Mitigation for the validation loss: the builder writes only values that conform
to the template's own Lists sheet — appliance types are mapped
(`commercial_refrigeration` → "Commercial Refrigeration",
`industrial_process_refrigeration` → "Industrial Process Refrigeration", all
others → "Comfort Cooling and Other"), refrigerant codes are checked against the
template list (unknown codes go to "Other" + specify column), and state
abbreviations are expanded to full names. A test asserts every written value is
a member of the corresponding lookup list. HAWK performs its own validation at
upload, so protection/dropdowns are an in-Excel convenience, not a submission
requirement.

Follow-up options if SME review requires exact fidelity: post-process the saved
XLSX (zip) to re-inject `sheetProtection` and `dataValidations` XML copied from
the original template, or revisit openpyxl behind a worker when a second runtime
is acceptable.

## Consequences

- `POST /v1/reports/:id/export` now generates the real EPA workbook, stores it
  as a `report_export` file (hash-verified, `available`), links it via
  `report.exportFileId`, and returns a download URL.
- `GET /v1/files/:id/content` serves stored bytes (exports today; repair photos
  and attachments later).
- Section 3 columns U ("Has a retrofit or retirement plan been developed?") and
  V (anticipated completion date) are filled (2026-12-08): plan state is
  server-owned derived data — a leak event with a filed `plan_date` (status
  `plan_active`) yields U='Y' and V = the rules-derived completion deadline.
- If EPA revises the form, replace the vendored template, re-run the workbook
  tests, and update `templates/PROVENANCE.md`.
- EX-5 implemented (2026-12-08): a CI structural diff fills the template with
  fixture data and asserts the generated workbook preserves sheet order, the
  populated cell grid, tables, and media byte-for-byte, with value changes
  only in the field map's writable cells (see
  `packages/reports/test/templateStructuralDiff.test.ts`). Because ExcelJS
  re-serializes parts, the diff is semantic rather than byte-level.
- EX-7 implemented (2026-12-08): a weekly `template-watch` GitHub workflow
  (`node packages/reports/scripts/check-epa-template.mjs`) hashes EPA's
  upstream file against the vendored template and fails on change.
- EX-8 (Object Lock) applies at the S3 storage layer; the local disk adapter
  stores the payload hash alongside every generated file.
- EX-6 remains a human process step: before the first real submission, a
  person uploads a generated workbook through HAWK and records the date and
  result in `templates/PROVENANCE.md`.
