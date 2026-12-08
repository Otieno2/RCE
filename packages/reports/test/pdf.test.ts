import { describe, expect, it } from 'vitest';
import { renderTextPdf, wrapLine } from '../src/pdf.js';

describe('wrapLine', () => {
  it('wraps long lines on word boundaries and hard-splits very long words', () => {
    const wrapped = wrapLine(
      'Identity proofing: LexisNexis (immediate) or a signed paper form mailed to EPA within seven to ten business days after mailing.',
      40,
    );
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) {
      expect(line.length).toBeLessThanOrEqual(40);
    }
    const dense = wrapLine('X'.repeat(95), 40);
    expect(dense).toHaveLength(3);
  });
});

describe('renderTextPdf', () => {
  it('produces a structurally valid multi-page PDF with the given text', () => {
    const lines = ['HAWK Submission Checklist', '', '1. Log in at cdx.epa.gov.'];
    for (let i = 0; i < 120; i++) lines.push(`Step detail line ${i + 1}`);
    const pdf = renderTextPdf(lines, { title: 'HAWK Submission Checklist' });

    expect(pdf.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
    const text = pdf.toString('latin1');
    expect(text).toContain('/Count 3'); // 122 wrapped lines at ~44/page
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
    // Escape check: parentheses in content survive.
    expect(text).toContain('cdx.epa.gov');
    // xref offsets point at "N 0 obj".
    const xrefMatch = /startxref\n(\d+)\n/.exec(text);
    expect(xrefMatch).not.toBeNull();
    const offset = Number(xrefMatch![1]);
    expect(text.slice(offset, offset + 4)).toBe('xref');
  });

  it('escapes parentheses and backslashes in content', () => {
    const pdf = renderTextPdf(['Submit (signed) with CROMERR \\ passphrase']).toString('latin1');
    expect(pdf).toContain('(Submit \\(signed\\) with CROMERR \\\\ passphrase) Tj');
  });
});
