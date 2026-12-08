import type { NameplateDraft } from './nameplate.js';
import { extractNameplateFields, mergeNameplateDrafts, needsConfirmation } from './nameplate.js';

export interface OcrProvider {
  recognize(image: Uint8Array): Promise<{
    rawText: string;
    fields: Record<string, { value: string; confidence: number }>;
  }>;
}

export const OCR_QUALITY_GATE_EXACT_MATCH_PCT = 90;
export const OCR_QUALITY_GATE_TEST_SET_SIZE = 200;

export * from './codes.js';
export * from './nameplate.js';

/**
 * Engine boundary for raw text sources. On-device ML Kit and cloud vision both
 * emit text; the field parsers in nameplate.ts are pure and shared by both
 * paths. Wrap a raw-text result (already produced by any engine, or a test
 * fixture) as a draft.
 */
export async function recognizeNameplateText(rawText: string): Promise<NameplateDraft> {
  return extractNameplateFields(rawText, 'text-source');
}

/**
 * Full §4.5 pipeline for one plate: on-device parse first; if any legally
 * material field is low-confidence and a cloud fallback is configured and
 * online, run the cloud engine and merge (cloud only fills gaps — never
 * overwrites a confident on-device read). Cloud use is the caller's policy to
 * rate-limit per organization per month.
 */
export async function captureNameplate(
  onDeviceText: string,
  options: {
    cloudText?: string | null;
    cloudAvailable?: boolean;
    engine?: string;
  } = {},
): Promise<{ draft: NameplateDraft; cloudUsed: boolean }> {
  const draft = extractNameplateFields(onDeviceText, options.engine ?? 'on-device-text-v1');
  const cloudUsable =
    options.cloudAvailable === true &&
    typeof options.cloudText === 'string' &&
    needsConfirmation(draft);
  if (!cloudUsable) {
    return { draft, cloudUsed: false };
  }
  const cloudDraft = extractNameplateFields(options.cloudText as string, 'cloud-fallback-v1');
  return { draft: mergeNameplateDrafts(draft, cloudDraft), cloudUsed: true };
}
