# ADR-0002: Excel generation library for EPA report templates

Status: open (Phase 0 spike, spec 10.3 item 4)

## Context
The Chronic Leak Report must be delivered as a filled-in copy of the current
EPA template, preserving its protection and validation (spec section 8).
Candidates: ExcelJS (Node) or an openpyxl side-service.

## Spike plan
1. Obtain the current EPA Chronic Leak Report template.
2. Fill it with each candidate library.
3. Run a structural diff (cell values, styles, data validation, sheet
   protection) against the original.
4. Open in Excel and LibreOffice.
5. Test a HAWK upload if EPA permits.

## Decision
Pending spike results. Output of the spike replaces this section.
