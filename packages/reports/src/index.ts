export const REPORT_TYPES = [
  'chronic_leak',
  'leak_repair_extension',
  'retrofit_retirement_extension',
  'relief_from_plan',
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

export interface ReportTemplate {
  type: ReportType;
  templateVersion: string;
  fieldMap: Record<string, string>;
}
