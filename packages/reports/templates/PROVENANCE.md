# Template provenance

`hfc-chronic-leak-report-3520-36.xlsx` — "HFC Chronic Leak Report", EPA Form #3520-36,
version r1.0 (updated 2026-01-22), OMB Control Number 2060-0760, expiration 12/31/2027.

Downloaded 2026-12-08 from:
https://www.epa.gov/system/files/documents/2026-02/hfc-chronic-leak-report-3520-36.xlsx
(via https://www.epa.gov/hfcs/reporting-resources-emissions-reduction-reclamation-rule)

U.S. government work (17 U.S.C. § 105), not subject to copyright. Sheets are protected
without a password in the original form.

Note on the ExcelJS fill (see docs/adr/ADR-0002-excel-generation.md): ExcelJS drops
`sheetProtection` and `dataValidations` (including x14 extension dropdowns) when it
loads and re-saves a workbook, so the generated export does **not** carry the form's
protection or validation. Styles and tables round-trip fine. Mitigations: the builder
only writes values that conform to the template's lookup lists (appliance types,
refrigerant codes with an explicit "Other" fallback, full state names), and HAWK
validates server-side at upload. Re-injecting the protection/validation XML parts is
optional future work.

If EPA publishes a new revision, replace this file, re-run the workbook tests, and
update this note.
