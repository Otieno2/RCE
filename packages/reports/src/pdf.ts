/**
 * Tiny dependency-free PDF writer for text documents (spec §8.4: the handoff
 * pack contains a submission checklist PDF). Supports plain Helvetica text,
 * word wrapping, and multi-page output. Not a general layout engine — enough
 * for checklists and simple letters.
 */

type PdfOptions = {
  title?: string;
  fontSize?: number;
  lineHeight?: number;
  pageWidth?: number;
  pageHeight?: number;
  margin?: number;
  /** Approximate characters per line for wrapping (Courier-ish estimate). */
  wrapColumns?: number;
};

function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/** Word-wraps a line to the given column budget (long words are hard-split). */
export function wrapLine(line: string, columns: number): string[] {
  const out: string[] = [];
  for (const rawLine of line.split('\n')) {
    if (rawLine.length <= columns) {
      out.push(rawLine);
      continue;
    }
    let current = '';
    for (const word of rawLine.split(' ')) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= columns) {
        current = candidate;
      } else {
        if (current) out.push(current);
        if (word.length > columns) {
          for (let i = 0; i < word.length; i += columns) {
            out.push(word.slice(i, i + columns));
          }
          current = '';
        } else {
          current = word;
        }
      }
    }
    if (current) out.push(current);
  }
  return out;
}

export function renderTextPdf(lines: string[], options: PdfOptions = {}): Buffer {
  const fontSize = options.fontSize ?? 11;
  const lineHeight = options.lineHeight ?? 16;
  const pageWidth = options.pageWidth ?? 612; // US Letter
  const pageHeight = options.pageHeight ?? 792;
  const margin = options.margin ?? 54;
  const wrapColumns = options.wrapColumns ?? 90;
  const maxLinesPerPage = Math.floor((pageHeight - margin * 2) / lineHeight);

  const wrapped: string[] = [];
  for (const line of lines) wrapped.push(...wrapLine(line, wrapColumns));

  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += maxLinesPerPage) {
    pages.push(wrapped.slice(i, i + maxLinesPerPage));
  }
  if (pages.length === 0) pages.push(['']);

  // Object layout: 1=catalog, 2=pages, 3=font, then per page: page + content.
  const objects: string[] = [];
  const pageObjectNumbers: number[] = [];
  const firstPageObj = 4;
  pages.forEach((_, index) => pageObjectNumbers.push(firstPageObj + index * 2));

  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageObjectNumbers
    .map((n) => `${n} 0 R`)
    .join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';

  pages.forEach((pageLines, index) => {
    const pageObj = firstPageObj + index * 2;
    const contentObj = pageObj + 1;
    const textOps = pageLines
      .map((line) => `(${escapeText(line)}) Tj T*`)
      .join('\n');
    const content = `BT /F1 ${fontSize} Tf ${margin} ${pageHeight - margin} Td ${lineHeight} TL\n${textOps}\nET`;
    objects[pageObj] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
      `/Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>`;
    objects[contentObj] = `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`;
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i < objects.length; i++) {
    const body = objects[i] ?? '';
    offsets[i] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  const count = objects.length; // highest object number + 1
  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    pdf += `${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${count} /Root 1 0 R${options.title ? ` /Info << /Title (${escapeText(options.title)}) >>` : ''} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}
