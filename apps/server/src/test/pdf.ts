/** A one-page PDF with these lines in Helvetica, its cross-reference table right: what a mailed letter's text is like. */
export function minimalPdf(lines: readonly string[]): Buffer {
  return minimalPdfPages([lines]);
}

/** A PDF with a page for each list of lines (an empty list makes a page without text). */
export function minimalPdfPages(pages: readonly (readonly string[])[]): Buffer {
  return pdfOfStreams(
    pages.map(
      (lines) => `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${literal(l)}) '`).join(' ')} ET`,
    ),
  );
}

/**
 * A one-page PDF with each piece of text drawn where it says, in the order given: a file that draws a column of
 * values before their labels, as some invoices do.
 */
export function placedPdf(pieces: readonly { x: number; y: number; text: string }[]): Buffer {
  return pdfOfStreams([
    `BT /F1 10 Tf ${pieces.map((p) => `1 0 0 1 ${p.x} ${p.y} Tm (${literal(p.text)}) Tj`).join(' ')} ET`,
  ]);
}

const literal = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);

/** A PDF with a page for each content stream. */
function pdfOfStreams(pages: readonly string[]): Buffer {
  const font = 3 + pages.length * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  ];
  pages.forEach((stream, i) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
