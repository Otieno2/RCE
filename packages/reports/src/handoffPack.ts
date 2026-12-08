import { zipSync, type Zippable } from 'fflate';
import type { ChronicLeakPayload } from './chronicLeak.js';
import { renderTextPdf } from './pdf.js';

/**
 * HAWK handoff pack (spec §8.4): everything the owner's authorized person
 * needs to submit the report through EPA's HAWK platform — we prepare,
 * validate, and package; a human uploads and certifies in HAWK (§8.2). We
 * never store CDX credentials or the CROMERR passphrase.
 */

export type HandoffAttachment = {
  name: string;
  bytes: Uint8Array;
};

export type EvidenceRow = {
  entityType: string;
  entityId: string;
  sha256: string;
  detail: string;
};

export type HandoffPackInput = {
  payload: ChronicLeakPayload;
  /** The filled EPA workbook (already generated from the approved report). */
  workbook: Uint8Array;
  /** Optional supporting documents (e.g. the retrofit/retirement plan document). */
  attachments?: HandoffAttachment[];
  /** Ledger extract rows with hashes (evidence index). */
  evidence: EvidenceRow[];
  /** CDX Organization ID used for the submission, if the org has one on file. */
  cdxOrganizationId?: string | null;
};

export const HAWK_LINKS = [
  'CDX login: https://cdx.epa.gov',
  'EPA ER&R reporting resources: https://www.epa.gov/hfcs/reporting-resources-emissions-reduction-reclamation-rule',
  'EPA help desk: HFCEmissionsReductions@epa.gov',
];

export const REPORT_TYPE_LABEL = 'Chronic Leak Report (EPA form #3520-36)';

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'site'
  );
}

function csvEscape(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function toCsv(header: string[], rows: string[][]): string {
  const all = [header, ...rows];
  return `${all.map((row) => row.map(csvEscape).join(',')).join('\n')}\n`;
}

/** Every field and value on the form, as a fallback for manual keying (§8.4.4). */
export function copySheetRows(payload: ChronicLeakPayload): string[][] {
  const rows: string[][] = [];
  const add = (section: string, field: string, value: string | number | null) => {
    rows.push([section, field, value === null ? '' : String(value)]);
  };

  add('1', 'Company name', payload.company);
  add('1', 'Reporting year', payload.reportingYear);
  add('1', 'Owner/operator name', payload.ownerOperator.name);
  add('1', 'Owner/operator phone', payload.ownerOperator.phone);
  add('1', 'Owner/operator email', payload.ownerOperator.email);
  add('2', 'Facility name', payload.facility.name);
  add('2', 'Street', payload.facility.street);
  add('2', 'City', payload.facility.city);
  add('2', 'State', payload.facility.state);
  add('2', 'ZIP', payload.facility.zip);

  payload.appliances.forEach((appliance, index) => {
    const section = `3.${index + 1}`;
    add(section, 'Unique description', appliance.uniqueDescription);
    add(section, 'Appliance type', appliance.applianceType);
    add(section, 'Refrigerant type', appliance.refrigerantType);
    if (appliance.refrigerantComponents) {
      add(section, 'Refrigerant components', appliance.refrigerantComponents);
    }
    add(section, 'Full charge (lbs)', appliance.fullChargeLbs);
    add(section, 'Full charge method', appliance.fullChargeMethod);
    add(section, 'Annual loss (%)', appliance.annualLossPct);
    appliance.additions.forEach((a, i) => {
      add(section, `Addition ${i + 1} date`, a.date);
      add(section, `Addition ${i + 1} lbs`, a.lbs);
    });
    add(section, 'Last follow-up test', appliance.lastFollowupTestOn);
    add(section, 'Retrofit/retirement plan (Y/N)', appliance.retrofitPlan);
    add(section, 'Anticipated completion', appliance.anticipatedCompletionOn);
    add(`4.${index + 1}`, 'Cause of refrigerant loss', appliance.causeOfLoss);
    add(`4.${index + 1}`, 'Repair actions taken', appliance.repairActions);
  });

  return rows;
}

function checklistLines(input: HandoffPackInput): string[] {
  const { payload } = input;
  return [
    'HAWK Submission Checklist',
    '',
    `Report type: ${REPORT_TYPE_LABEL}`,
    `Reporting year: ${payload.reportingYear}`,
    `Facility: ${payload.facility.name}`,
    `Company: ${payload.company}`,
    `CDX Organization ID: ${input.cdxOrganizationId || '<fill in from your CDX account>'}`,
    '',
    'Before you start',
    '- You need a CDX account with the HFC-ODS-R program service and the Leak Reporter role.',
    '- Identity proofing: LexisNexis (immediate) or a signed paper form mailed to EPA (7-10 business days).',
    '- The signed agreement is organization-specific; a new organization requires a new agreement.',
    '- Have the workbook and any attachments from this pack ready.',
    '',
    'Submission steps',
    '1. Log in at cdx.epa.gov and open HAWK.',
    '2. Choose the reporting year and report type (Chronic Leak Report).',
    '3. Confirm contact information.',
    '4. Upload the workbook and any attachments.',
    '5. Review, then Sign and Submit. The signer sets a CROMERR passphrase that protects the report in the archive.',
    '6. Record the Submission ID from the confirmation screen (also in CDX Submission History).',
    '',
    'Notes',
    '- The forms are protected workbooks: editing content or formatting, or unprotecting cells, causes validation errors.',
    '- A resubmission re-uploads the form and documents and yields a new Submission ID.',
    '- This engine never stores CDX credentials or the CROMERR passphrase; you enter them only on your EPA account.',
    '',
    'Links',
    ...HAWK_LINKS.map((l) => `- ${l}`),
  ];
}

export type HandoffPackResult = {
  zip: Uint8Array;
  entries: string[];
  workbookName: string;
  checklistPdf: Buffer;
  copySheetCsv: string;
  evidenceIndexCsv: string;
};

/** Builds the §8.4 handoff pack ZIP for a chronic leak report. */
export function buildHandoffPack(input: HandoffPackInput): HandoffPackResult {
  const { payload } = input;
  const workbookName = `Chronic_Leak_Report_${slug(payload.facility.name)}_${payload.reportingYear}.xlsx`;

  const copySheetCsv = toCsv(['section', 'field', 'value'], copySheetRows(payload));

  const evidenceIndexCsv = toCsv(
    ['entity_type', 'entity_id', 'sha256', 'detail'],
    input.evidence.map((row) => [row.entityType, row.entityId, row.sha256, row.detail]),
  );

  const checklistPdf = renderTextPdf(checklistLines(input), { title: 'HAWK Submission Checklist' });

  const readme = [
    'HAWK handoff pack (Refrigerant Compliance Engine)',
    '',
    'Contents:',
    `- ${workbookName}: the filled EPA form, generated from the approved report.`,
    '- attachments/: supporting documents (e.g. retrofit or retirement plan).',
    '- submission-checklist.pdf: what to do in HAWK, step by step.',
    '- copy-sheet.csv: every field and value, for manual keying if the form fails.',
    '- evidence-index.csv: ledger extract with SHA-256 hashes.',
    '',
    ...HAWK_LINKS,
    '',
    'Submit through HAWK; this pack only prepares the upload. Record the',
    'Submission ID back in the engine to complete the report lifecycle.',
  ].join('\n');

  const files: Zippable = {
    [workbookName]: input.workbook,
    'submission-checklist.pdf': new Uint8Array(checklistPdf),
    'copy-sheet.csv': new Uint8Array(Buffer.from(copySheetCsv, 'utf8')),
    'evidence-index.csv': new Uint8Array(Buffer.from(evidenceIndexCsv, 'utf8')),
    'README.txt': new Uint8Array(Buffer.from(readme, 'utf8')),
  };
  for (const attachment of input.attachments ?? []) {
    files[`attachments/${attachment.name}`] = attachment.bytes;
  }

  const zip = zipSync(files, { level: 0 });
  const entries = Object.keys(files);
  return { zip, entries, workbookName, checklistPdf, copySheetCsv, evidenceIndexCsv };
}
