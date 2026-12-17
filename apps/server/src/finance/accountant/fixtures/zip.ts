/**
 * Synthetic ZIP builders for clean accountant portal exports, KvK Inline XBRL report packages and every hostile ZIP
 * test case (zip bomb, path traversal, absolute path, backslash, drive letter, NUL, duplicate names, encrypted flag,
 * symlink, too many entries, nested non-package ZIP).
 */
import { crc32, deflateRawSync } from 'node:zlib';
import { FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES } from '@whombat/core';
import {
  buildDigipoortAanleverRequest,
  buildDigipoortAanleverResponse,
  buildDigipoortStatussenResponse,
} from './digipoort';
import {
  buildApprovalHtml,
  buildAuditLogHtml,
  buildExportIndexJson,
  buildMinimalMsg,
  buildMinutesPdf,
  buildPrintedVatReturnPdf,
  buildReturnCopyHtml,
  buildTaxAssessmentPdf,
} from './documents';
import {
  buildDividendTaxXbrl,
  buildIcpXbrl,
  buildIhzXbrl,
  buildKvkAnnualAccountsXbrl,
  buildKvkIxbrlXhtml,
  buildNbaCompilationReportXbrl,
  buildObReturnXbrl,
  buildObSuppletieXbrl,
  buildVpbXbrl,
  SYNTHETIC_ENTITIES,
} from './xbrl';

export interface RawZipEntryInput {
  name: string;
  data: Buffer;
  /** 0 = store, 8 = deflate (default 8 for non-empty buffers, 0 for empty/directories). */
  method?: 0 | 8;
  /** Override general-purpose bit flag (e.g. `0x0001` for encrypted). */
  flags?: number;
  /** Override external file attributes (e.g. `0xa1ff0000` for Unix symlink). */
  externalAttrs?: number;
  /** Override central-directory unpacked size (for lying-header tests). */
  declaredUnpacked?: number;
}

/** Builds a raw ZIP archive buffer with full control over flags, paths and attributes (for clean & hostile fixtures). */
export function buildRawZip(entries: readonly RawZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const method = entry.method ?? (entry.data.length > 0 ? 8 : 0);
    const compressed = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const entryCrc = crc32(entry.data);
    const flags = (entry.flags ?? 0) | 0x0800; // UTF-8 flag
    const unpacked = entry.declaredUnpacked ?? entry.data.length;
    const externalAttrs = entry.externalAttrs ?? (entry.name.endsWith('/') ? 0x41ed0010 : 0x81a40000);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(entryCrc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(unpacked, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // Unix version made by
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(entryCrc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(unpacked, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBytes, compressed);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/** Builds a synthetic KvK Inline XBRL report package ZIP (`META-INF/` + `reports/jaarrekening.xhtml`). */
export function buildKvkIxbrlReportPackageZip(opts: Parameters<typeof buildKvkIxbrlXhtml>[0] = {}): Buffer {
  const year = opts?.year ?? 2025;
  return buildRawZip([
    { name: 'META-INF/', data: Buffer.alloc(0), method: 0 },
    {
      name: 'META-INF/reportPackage.json',
      data: Buffer.from(
        JSON.stringify({ documentInfo: { documentType: 'https://xbrl.org/report-package/2023' } }),
      ),
    },
    { name: 'reports/', data: Buffer.alloc(0), method: 0 },
    { name: `reports/jaarrekening-${year}.xhtml`, data: buildKvkIxbrlXhtml(opts) },
  ]);
}

/**
 * Builds a portal-shaped dossier ZIP (`entity/year/entry/file`) across 5 synthetic entities (4 businesses + 1 private
 * person with an IHZ return), two root JSON index files, directory entries and macOS junk (`__MACOSX/`, `.DS_Store`).
 */
export function buildDossierZip(): Buffer {
  const e = SYNTHETIC_ENTITIES;
  const obHolding = buildObReturnXbrl({ nt: 20, year: 2026, vatNumber: e.holding.vat, latin1: true });
  const obWerk = buildObReturnXbrl({
    nt: 21,
    year: 2027,
    vatNumber: e.werk.vat,
    reference: 'OB-2027-Q3-002',
  });

  const fileEntries: RawZipEntryInput[] = [
    // Directory entries & OS junk that must land in `skipped`.
    { name: `${e.holding.name}/`, data: Buffer.alloc(0), method: 0 },
    { name: '__MACOSX/.DS_Store', data: Buffer.from('junk'), method: 0 },
    { name: `${e.holding.name}/.DS_Store`, data: Buffer.from('junk'), method: 0 },

    // Two root JSON export index files.
    {
      name: 'export.json',
      data: buildExportIndexJson(['Voorbeeld Holding B.V.', 'Voorbeeld Werkmaatschappij B.V.']),
    },
    { name: 'manifest.json', data: buildExportIndexJson(['version:1']) },

    // Entity 1: Voorbeeld Holding B.V. (OB return + suppletie + VPB + DIV + KvK full + NBA + Digipoort + PDF/HTML/MSG)
    { name: `${e.holding.name}/2026/OB-Q3/aangifte-ob-2026-Q3.xbrl`, data: obHolding },
    { name: `${e.holding.name}/2026/OB-Q3/aangifte-ob-2026-Q3.pdf`, data: buildPrintedVatReturnPdf() },
    { name: `${e.holding.name}/2026/OB-Q3/akkoord.html`, data: buildApprovalHtml() },
    { name: `${e.holding.name}/2026/OB-Q3/audit-log.html`, data: buildAuditLogHtml() },
    {
      name: `${e.holding.name}/2026/OB-Q3/digipoort-500.xml`,
      data: buildDigipoortAanleverResponse({ statuscode: '500' }),
    },
    {
      name: `${e.holding.name}/2026/OB-Q3/begeleiding.msg`,
      data: buildMinimalMsg({ includeAttachmentStorage: true }),
    },
    { name: `${e.holding.name}/2026/Suppletie/ob-suppletie-2026.xbrl`, data: buildObSuppletieXbrl() },
    { name: `${e.holding.name}/2026/Dividend/div-aangifte.xbrl`, data: buildDividendTaxXbrl() },
    { name: `${e.holding.name}/2025/VPB/vpb-aangifte-2025.xbrl`, data: buildVpbXbrl() },
    {
      name: `${e.holding.name}/2025/VPB/digipoort-status.xml`,
      data: buildDigipoortStatussenResponse(),
    },
    {
      name: `${e.holding.name}/2025/Jaarrekening/jaarrekening-2025.xbrl`,
      data: buildKvkAnnualAccountsXbrl(),
    },
    {
      name: `${e.holding.name}/2025/Jaarrekening/publicatiestukken-2025.xbrl`,
      data: buildKvkAnnualAccountsXbrl({ publicatiestukken: true }),
    },
    {
      name: `${e.holding.name}/2025/Jaarrekening/samenstellingsverklaring.xbrl`,
      data: buildNbaCompilationReportXbrl(),
    },
    { name: `${e.holding.name}/2025/Jaarrekening/notulen-ava-2025.pdf`, data: buildMinutesPdf() },

    // Entity 2: Voorbeeld Werkmaatschappij B.V. (NT21 OB + ICP + HTML return copy + Digipoort request wrapper)
    { name: `${e.werk.name}/2027/OB-Q3/aangifte-ob-2027-Q3.xbrl`, data: obWerk },
    { name: `${e.werk.name}/2026/ICP-Q3/icp-2026-Q3.xbrl`, data: buildIcpXbrl() },
    { name: `${e.werk.name}/2026/OB-Q3/aangifte-ob-copy.html`, data: buildReturnCopyHtml() },
    {
      name: `${e.werk.name}/2026/OB-Q3/digipoort-request.xml`,
      data: buildDigipoortAanleverRequest(obWerk, {
        identiteitNummer: e.werk.vat,
        aanleverkenmerk: 'OB-2027-Q3-WRAP',
      }),
    },

    // Entity 3: Voorbeeld Vastgoed B.V. (KvK inline XBRL report-package ZIP)
    {
      name: `${e.vastgoed.name}/2025/Jaarrekening/kvk-ixbrl-2025.zip`,
      data: buildKvkIxbrlReportPackageZip({ year: 2025, kvk: e.vastgoed.kvk, name: e.vastgoed.name }),
    },

    // Entity 4: Voorbeeld Diensten B.V. (provisional tax assessment PDF + rejected Digipoort 510)
    { name: `${e.diensten.name}/2026/VPB/voorlopige-aanslag-2026.pdf`, data: buildTaxAssessmentPdf() },
    {
      name: `${e.diensten.name}/2026/OB-Q3/digipoort-510.xml`,
      data: buildDigipoortAanleverResponse({
        statuscode: '510',
        kenmerk: 'DG-2026-00099999',
        identiteitNummer: e.diensten.vat,
      }),
    },

    // Entity 5: Private person J. Voorbeeld (IHZ return — must be flagged privatePerson, no facts, no BSN kept)
    { name: `${e.person.name}/2025/IB/ihz-aangifte-2025.xbrl`, data: buildIhzXbrl() },
  ];

  return buildRawZip(fileEntries);
}

// ---------------------------------------------------------------------------------------------------------------
// Hostile ZIP builders
// ---------------------------------------------------------------------------------------------------------------

/** High compression ratio (> 200:1) ZIP bomb: 512 KB of zero bytes deflates to ~530 bytes (~980:1). */
export function buildHostileZipBomb(): Buffer {
  return buildRawZip([{ name: 'bomb.xml', data: Buffer.alloc(512 * 1024, 0), method: 8 }]);
}

export function buildHostileZipPathTraversal(): Buffer {
  return buildRawZip([{ name: '../outside.xml', data: Buffer.from('<ok/>') }]);
}

export function buildHostileZipAbsolutePath(): Buffer {
  return buildRawZip([{ name: '/etc/passwd', data: Buffer.from('root:x:0:0') }]);
}

export function buildHostileZipBackslash(): Buffer {
  return buildRawZip([{ name: 'folder\\evil.xml', data: Buffer.from('<ok/>') }]);
}

export function buildHostileZipDriveLetter(): Buffer {
  return buildRawZip([{ name: 'C:/evil.xml', data: Buffer.from('<ok/>') }]);
}

export function buildHostileZipNulPath(): Buffer {
  return buildRawZip([{ name: 'good.xml\0evil', data: Buffer.from('<ok/>') }]);
}

export function buildHostileZipDuplicateNames(): Buffer {
  return buildRawZip([
    { name: 'same.xml', data: Buffer.from('<a/>') },
    { name: 'same.xml', data: Buffer.from('<b/>') },
  ]);
}

export function buildHostileZipEncrypted(): Buffer {
  return buildRawZip([{ name: 'secret.xml', data: Buffer.from('<secret/>'), flags: 0x0001 }]);
}

export function buildHostileZipSymlink(): Buffer {
  // Unix S_IFLNK (0120000 = 0xa000) | 0777 in upper 16 bits of external attributes.
  return buildRawZip([
    { name: 'link.xml', data: Buffer.from('/etc/passwd'), method: 0, externalAttrs: 0xa1ff0000 },
  ]);
}

export function buildHostileZipTooManyEntries(count = FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES + 1): Buffer {
  const entries: RawZipEntryInput[] = [];
  const data = Buffer.from('x');
  for (let i = 0; i < count; i++) {
    entries.push({ name: `f/file-${i}.txt`, data, method: 0 });
  }
  return buildRawZip(entries);
}

/** A ZIP containing a nested `.zip` that is NOT a KvK Inline XBRL report package. */
export function buildHostileZipNestedNonPackage(): Buffer {
  const inner = buildRawZip([{ name: 'surprise.txt', data: Buffer.from('nested non-package') }]);
  return buildRawZip([{ name: 'Voorbeeld Holding B.V./extra.zip', data: inner, method: 0 }]);
}
