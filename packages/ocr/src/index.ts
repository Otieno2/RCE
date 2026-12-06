export interface OcrProvider {
  recognize(image: Uint8Array): Promise<{
    rawText: string;
    fields: Record<string, { value: string; confidence: number }>;
  }>;
}

export const OCR_QUALITY_GATE_EXACT_MATCH_PCT = 90;
export const OCR_QUALITY_GATE_TEST_SET_SIZE = 200;

export const REFRIGERANT_CODE_ALIASES: Record<string, string> = {
  R410A: 'R-410A',
  'HFC-410A': 'R-410A',
  R134A: 'R-134a',
  'HFC-134A': 'R-134a',
  R404A: 'R-404A',
  R407C: 'R-407C',
  R448A: 'R-448A',
  R449A: 'R-449A',
  R32: 'R-32',
};

export function normalizeRefrigerantCode(input: string): string {
  const key = input.trim().toUpperCase();
  return REFRIGERANT_CODE_ALIASES[key] ?? key;
}
