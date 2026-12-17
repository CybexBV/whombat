/**
 * Synthetic PDF, HTML, Outlook `.msg` (MS-CFB v3) and JSON fixture builders for accountant document tests.
 */
import { minimalPdfPages } from '../../../test/pdf';
import { SYNTHETIC_ENTITIES } from './xbrl';

/** Builds a synthetic printed VAT return PDF using the shared test PDF builder. */
export function buildPrintedVatReturnPdf(
  opts: { company?: string; vat?: string; kvk?: string; periodLabel?: string } = {},
): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.holding.name;
  const vat = opts.vat ?? SYNTHETIC_ENTITIES.holding.vat;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.holding.kvk;
  const periodLabel = opts.periodLabel ?? '01-07-2026 t/m 30-09-2026';

  return minimalPdfPages([
    [
      'Aangifte omzetbelasting',
      company,
      `Btw-nummer: ${vat}`,
      `KvK-nummer: ${kvk}`,
      `Tijdvak: ${periodLabel}`,
      '1a Leveringen/diensten belast met hoog tarief  EUR 25.000  EUR 5.250',
      '5b Voorbelasting                                           EUR 1.230',
      '5g Totaal te betalen                                       EUR 4.200',
    ],
  ]);
}

/** Builds a synthetic minutes PDF (adoption of annual accounts). */
export function buildMinutesPdf(opts: { company?: string; kvk?: string; year?: number } = {}): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.holding.name;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.holding.kvk;
  const year = opts.year ?? 2025;
  return minimalPdfPages([
    [
      'Notulen van de algemene vergadering',
      company,
      `Kamer van Koophandel: ${kvk}`,
      `Vaststelling jaarrekening ${year}`,
      'De vergadering besluit de jaarrekening vast te stellen.',
    ],
  ]);
}

/** Builds a synthetic provisional corporate tax assessment PDF. */
export function buildTaxAssessmentPdf(opts: { company?: string; rsin?: string; year?: number } = {}): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.diensten.name;
  const rsin = opts.rsin ?? SYNTHETIC_ENTITIES.diensten.rsin;
  const year = opts.year ?? 2026;
  return minimalPdfPages([
    [
      'Belastingdienst',
      `Voorlopige aanslag vennootschapsbelasting ${year}`,
      company,
      `RSIN: ${rsin}`,
      'Te betalen bedrag: EUR 12.000',
    ],
  ]);
}

/** Builds a synthetic portal HTML client-approval page (includes a `<style>` and inline `<script>` to verify stripping). */
export function buildApprovalHtml(
  opts: { company?: string; vat?: string; filingLabel?: string; approvedOn?: string } = {},
): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.holding.name;
  const vat = opts.vat ?? SYNTHETIC_ENTITIES.holding.vat;
  const filingLabel = opts.filingLabel ?? 'Aangifte omzetbelasting Q3 2026';
  const approvedOn = opts.approvedOn ?? '15-10-2026';
  const html = `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="utf-8"/>
  <title>Akkoordverklaring</title>
  <style>body { font-family: sans-serif; }</style>
  <script>console.log("portal ui helper");</script>
</head>
<body>
  <h1>Akkoordverklaring</h1>
  <p>Klant: ${company} (${vat})</p>
  <p>Document: ${filingLabel}</p>
  <p>Status: Digitaal akkoord gegeven voor indiening op ${approvedOn} door eigenaar@example.com.</p>
</body>
</html>
`;
  return Buffer.from(html, 'utf8');
}

/** Builds a synthetic portal HTML audit log page. */
export function buildAuditLogHtml(
  opts: { company?: string; kvk?: string; filingLabel?: string } = {},
): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.holding.name;
  const kvk = opts.kvk ?? SYNTHETIC_ENTITIES.holding.kvk;
  const filingLabel = opts.filingLabel ?? 'Aangifte omzetbelasting Q3 2026';
  const html = `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="utf-8"/>
  <title>Audit trail</title>
</head>
<body>
  <h1>Audit trail / Logboek</h1>
  <p>${company} — KvK: ${kvk}</p>
  <p>Dossier: ${filingLabel}</p>
  <ul>
    <li>14-10-2026 10:00 — Klaargezet door accountant@example.com</li>
    <li>15-10-2026 14:20 — Akkoord gegeven door eigenaar@example.com</li>
    <li>15-10-2026 14:31 — Verzonden via Digipoort</li>
  </ul>
</body>
</html>
`;
  return Buffer.from(html, 'utf8');
}

/** Builds a synthetic HTML copy of a VAT return. */
export function buildReturnCopyHtml(
  opts: { company?: string; vat?: string; periodLabel?: string } = {},
): Buffer {
  const company = opts.company ?? SYNTHETIC_ENTITIES.werk.name;
  const vat = opts.vat ?? SYNTHETIC_ENTITIES.werk.vat;
  const periodLabel = opts.periodLabel ?? '01-07-2026 t/m 30-09-2026';
  const html = `<!DOCTYPE html>
<html lang="nl">
<head><meta charset="utf-8"/><title>Aangifte omzetbelasting</title></head>
<body>
  <h1>Aangifte omzetbelasting</h1>
  <p>${company} — Btw-nummer: ${vat}</p>
  <p>Tijdvak: ${periodLabel}</p>
  <table>
    <tr><td>1a Hoog tarief</td><td>25.000</td><td>5.250</td></tr>
    <tr><td>5g Totaal</td><td></td><td>4.200</td></tr>
  </table>
</body>
</html>
`;
  return Buffer.from(html, 'utf8');
}

/** Builds a synthetic portal export root JSON index file. */
export function buildExportIndexJson(entries: readonly string[] = []): Buffer {
  return Buffer.from(
    JSON.stringify({ portal: 'Voorbeeld Portaal', exportedAt: '2026-12-17T09:00:00Z', entries }, null, 2),
    'utf8',
  );
}

/** Builds a hostile deeply nested JSON string (would blow stack if `JSON.parse` were called). */
export function buildHostileDeepJson(depth = 20_000): Buffer {
  return Buffer.from(`${'['.repeat(depth)}0${']'.repeat(depth)}`, 'utf8');
}

// ---------------------------------------------------------------------------------------------------------------
// Minimal MS-CFB v3 Outlook `.msg` builder (512-byte sectors + mini-stream for small properties)
// ---------------------------------------------------------------------------------------------------------------

const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const FATSECT = 0xfffffffd;
const NOSTREAM = 0xffffffff;

function makeDirEntry(opts: {
  name: string;
  objectType: 0 | 1 | 2 | 5;
  leftSid?: number;
  rightSid?: number;
  childSid?: number;
  startSector?: number;
  size?: number;
}): Buffer {
  const buf = Buffer.alloc(128, 0);
  if (opts.objectType !== 0) {
    const nameUtf16 = Buffer.from(`${opts.name}\0`, 'utf16le');
    nameUtf16.copy(buf, 0, 0, Math.min(64, nameUtf16.length));
    buf.writeUInt16LE(Math.min(64, nameUtf16.length), 64);
  }
  buf.writeUInt8(opts.objectType, 66);
  buf.writeUInt8(1, 67); // color: black
  buf.writeUInt32LE(opts.leftSid ?? NOSTREAM, 68);
  buf.writeUInt32LE(opts.rightSid ?? NOSTREAM, 72);
  buf.writeUInt32LE(opts.childSid ?? NOSTREAM, 76);
  buf.writeUInt32LE(opts.startSector ?? ENDOFCHAIN, 116);
  buf.writeUInt32LE(opts.size ?? 0, 120);
  return buf;
}

/**
 * Builds a minimal, valid MS-CFB v3 Outlook `.msg` binary containing `__substg1.0_0037001F` (Unicode subject) and
 * `__substg1.0_1000001F` (Unicode plain body), plus an optional attachment sub-storage that the reader must ignore.
 */
export function buildMinimalMsg(
  opts: { subject?: string; body?: string; includeAttachmentStorage?: boolean } = {},
): Buffer {
  const subject = opts.subject ?? 'Aangifte omzetbelasting Q3 2026';
  const body =
    opts.body ??
    `Beste ondernemer,\n\nBijgaand ontvangt u de aangifte voor ${SYNTHETIC_ENTITIES.holding.name} (${SYNTHETIC_ENTITIES.holding.vat}).\n\nMet vriendelijke groet,\naccountant@example.com`;

  const sectorSize = 512;
  const miniSectorSize = 64;
  const miniCutoff = 4096;

  const subjectBytes = Buffer.from(subject, 'utf16le');
  const bodyBytes = Buffer.from(body, 'utf16le');

  // Place small streams (< 4096 bytes) in the mini-stream, larger streams directly in FAT sectors.
  const streams: { name: string; bytes: Buffer; isMini: boolean; start: number }[] = [
    {
      name: '__substg1.0_0037001F',
      bytes: subjectBytes,
      isMini: subjectBytes.length < miniCutoff,
      start: ENDOFCHAIN,
    },
    {
      name: '__substg1.0_1000001F',
      bytes: bodyBytes,
      isMini: bodyBytes.length < miniCutoff,
      start: ENDOFCHAIN,
    },
  ];

  // Build mini-stream and mini-FAT for mini streams.
  const miniChunks: Buffer[] = [];
  const miniFatEntries: number[] = [];
  for (const s of streams) {
    if (!s.isMini || s.bytes.length === 0) continue;
    const count = Math.ceil(s.bytes.length / miniSectorSize);
    s.start = miniFatEntries.length;
    for (let i = 0; i < count; i++) {
      const slice = Buffer.alloc(miniSectorSize, 0);
      s.bytes.copy(slice, 0, i * miniSectorSize, Math.min(s.bytes.length, (i + 1) * miniSectorSize));
      miniChunks.push(slice);
      miniFatEntries.push(i + 1 < count ? miniFatEntries.length + 1 : ENDOFCHAIN);
    }
  }
  const miniStreamBytes = Buffer.concat(miniChunks);

  // Allocate regular sectors:
  // sector 0: FAT
  // sector 1: Directory (4 entries = 512 bytes)
  // sector 2+: optional mini-FAT, mini-stream, large regular streams
  const sectors: Buffer[] = [];
  const fatEntries: number[] = [];
  const allocSector = (data: Buffer, next: number): number => {
    const idx = sectors.length;
    const padded = Buffer.alloc(sectorSize, 0);
    data.copy(padded, 0, 0, Math.min(sectorSize, data.length));
    sectors.push(padded);
    fatEntries.push(next);
    return idx;
  };

  // Reserve sector 0 (FAT) and sector 1 (Directory).
  allocSector(Buffer.alloc(0), FATSECT);
  allocSector(Buffer.alloc(0), ENDOFCHAIN);

  const allocChain = (data: Buffer): number => {
    if (data.length === 0) return ENDOFCHAIN;
    const count = Math.ceil(data.length / sectorSize);
    const first = sectors.length;
    for (let i = 0; i < count; i++) {
      const part = data.subarray(i * sectorSize, (i + 1) * sectorSize);
      allocSector(part, i + 1 < count ? sectors.length + 1 : ENDOFCHAIN);
    }
    return first;
  };

  let miniFatStart = ENDOFCHAIN;
  let numMiniFatSectors = 0;
  if (miniFatEntries.length > 0) {
    const mfBuf = Buffer.alloc(Math.ceil((miniFatEntries.length * 4) / sectorSize) * sectorSize, 0xff);
    for (let i = 0; i < miniFatEntries.length; i++) mfBuf.writeUInt32LE(miniFatEntries[i] as number, i * 4);
    miniFatStart = allocChain(mfBuf);
    numMiniFatSectors = mfBuf.length / sectorSize;
  }

  const rootMiniStart = miniStreamBytes.length > 0 ? allocChain(miniStreamBytes) : ENDOFCHAIN;

  for (const s of streams) {
    if (s.isMini || s.bytes.length === 0) continue;
    s.start = allocChain(s.bytes);
  }

  // Build directory entries (Root Entry -> child 1 -> right 2 [-> left 3 attachment storage]).
  const dirEntries: Buffer[] = [
    makeDirEntry({
      name: 'Root Entry',
      objectType: 5,
      childSid: 1,
      startSector: rootMiniStart,
      size: miniStreamBytes.length,
    }),
    makeDirEntry({
      name: streams[0]?.name ?? '__substg1.0_0037001F',
      objectType: 2,
      leftSid: opts.includeAttachmentStorage ? 3 : NOSTREAM,
      rightSid: 2,
      startSector: streams[0]?.start ?? ENDOFCHAIN,
      size: streams[0]?.bytes.length ?? 0,
    }),
    makeDirEntry({
      name: streams[1]?.name ?? '__substg1.0_1000001F',
      objectType: 2,
      startSector: streams[1]?.start ?? ENDOFCHAIN,
      size: streams[1]?.bytes.length ?? 0,
    }),
    opts.includeAttachmentStorage
      ? makeDirEntry({ name: '__attach_version1.0_#00000000', objectType: 1 })
      : makeDirEntry({ name: '', objectType: 0 }),
  ];

  // Fill Directory sector (sector 1).
  sectors[1] = Buffer.concat(dirEntries);

  // Fill FAT sector (sector 0).
  const fatSector = Buffer.alloc(sectorSize, 0xff);
  for (let i = 0; i < fatEntries.length && i < sectorSize / 4; i++) {
    fatSector.writeUInt32LE(fatEntries[i] as number, i * 4);
  }
  sectors[0] = fatSector;

  // Build 512-byte CFB v3 header.
  const header = Buffer.alloc(sectorSize, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24); // minor version
  header.writeUInt16LE(3, 26); // major version 3
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30); // sector shift (512)
  header.writeUInt16LE(6, 32); // mini sector shift (64)
  header.writeUInt32LE(1, 44); // num FAT sectors
  header.writeUInt32LE(1, 48); // first directory sector
  header.writeUInt32LE(miniCutoff, 56); // mini stream cutoff
  header.writeUInt32LE(miniFatStart, 60); // first mini FAT sector
  header.writeUInt32LE(numMiniFatSectors, 64); // num mini FAT sectors
  header.writeUInt32LE(ENDOFCHAIN, 68); // first DIFAT sector
  header.writeUInt32LE(0, 72); // num DIFAT sectors
  // DIFAT[0] = sector 0 (our single FAT sector), rest FREESECT.
  header.writeUInt32LE(0, 76);
  for (let i = 1; i < 109; i++) header.writeUInt32LE(FREESECT, 76 + i * 4);

  return Buffer.concat([header, ...sectors]);
}
