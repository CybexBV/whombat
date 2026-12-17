import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FINANCE_DOCUMENT_MAX_BYTES } from '@whombat/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildDossierZip,
  buildHostileZipAbsolutePath,
  buildHostileZipBackslash,
  buildHostileZipBomb,
  buildHostileZipDriveLetter,
  buildHostileZipDuplicateNames,
  buildHostileZipEncrypted,
  buildHostileZipNestedNonPackage,
  buildHostileZipNulPath,
  buildHostileZipPathTraversal,
  buildHostileZipSymlink,
  buildHostileZipTooManyEntries,
  buildKvkIxbrlXhtml,
  buildRawZip,
  SYNTHETIC_ENTITIES,
} from '../fixtures';
import { accountantZipFiles, reviewAccountantZip } from './index';

let workDir: string;

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'whombat-accountant-zip-'));
});

afterAll(async () => {
  if (workDir) await rm(workDir, { recursive: true, force: true });
});

async function stage(name: string, bytes: Buffer): Promise<string> {
  const filePath = join(workDir, name);
  await writeFile(filePath, bytes);
  return filePath;
}

describe('reviewAccountantZip and accountantZipFiles', () => {
  it('reviews a multi-entity portal dossier ZIP, skips directories/junk and streams chosen files', async () => {
    const zipPath = await stage('dossier.zip', buildDossierZip());
    const review = await reviewAccountantZip(zipPath);
    expect(review.ok).toBe(true);
    if (!review.ok) return;

    // Directories and macOS junk went to `skipped`.
    expect(review.skipped.map((s) => s.path)).toEqual(
      expect.arrayContaining([
        SYNTHETIC_ENTITIES.holding.name,
        '__MACOSX/.DS_Store',
        `${SYNTHETIC_ENTITIES.holding.name}/.DS_Store`,
      ]),
    );

    const byPath = new Map(review.entries.map((e) => [e.path, e]));

    // Root JSON index files.
    expect(byPath.get('export.json')?.read.kind).toBe('export_index');
    expect(byPath.get('manifest.json')?.read.kind).toBe('export_index');

    // Entity 1: Holding (OB latin1, PDF copy, HTML approval & audit log, Digipoort 500, MSG, Suppletie, VPB, DIV, KvK, NBA, Minutes).
    const obEntry = byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/aangifte-ob-2026-Q3.xbrl`);
    expect(obEntry?.read.kind).toBe('vat_return');
    expect(obEntry?.read.readSource).toBe('xbrl');
    expect(obEntry?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/aangifte-ob-2026-Q3.pdf`)?.read.role,
    ).toBe('copy');
    expect(byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/akkoord.html`)?.read.kind).toBe(
      'client_approval',
    );
    expect(byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/audit-log.html`)?.read.kind).toBe(
      'audit_log',
    );
    expect(
      byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/digipoort-500.xml`)?.read.submission?.status,
    ).toBe('accepted');
    expect(byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/begeleiding.msg`)?.read.kind).toBe(
      'correspondence',
    );
    expect(
      byPath.get(`${SYNTHETIC_ENTITIES.holding.name}/2025/Jaarrekening/samenstellingsverklaring.xbrl`)?.read
        .role,
    ).toBe('report');

    // Entity 2: Werkmaatschappij (NT21 OB, ICP, HTML copy, Digipoort request wrapper).
    expect(byPath.get(`${SYNTHETIC_ENTITIES.werk.name}/2026/ICP-Q3/icp-2026-Q3.xbrl`)?.read.kind).toBe(
      'icp_return',
    );
    expect(byPath.get(`${SYNTHETIC_ENTITIES.werk.name}/2026/OB-Q3/digipoort-request.xml`)?.read.kind).toBe(
      'vat_return',
    );

    // Entity 3: Vastgoed (nested KvK iXBRL report-package ZIP).
    const ixbrlEntry = byPath.get(`${SYNTHETIC_ENTITIES.vastgoed.name}/2025/Jaarrekening/kvk-ixbrl-2025.zip`);
    expect(ixbrlEntry?.read.kind).toBe('annual_accounts');
    expect(ixbrlEntry?.read.readSource).toBe('ixbrl');

    // Entity 4: Diensten (provisional tax assessment PDF + Digipoort 510 rejected).
    expect(
      byPath.get(`${SYNTHETIC_ENTITIES.diensten.name}/2026/VPB/voorlopige-aanslag-2026.pdf`)?.read.kind,
    ).toBe('tax_assessment');
    expect(
      byPath.get(`${SYNTHETIC_ENTITIES.diensten.name}/2026/OB-Q3/digipoort-510.xml`)?.read.submission?.status,
    ).toBe('refused');

    // Entity 5: Private person IHZ return — no facts, BSN never stored.
    const ihzEntry = byPath.get(`${SYNTHETIC_ENTITIES.person.name}/2025/IB/ihz-aangifte-2025.xbrl`);
    expect(ihzEntry?.read.kind).toBe('income_tax_return');
    expect(ihzEntry?.read.identifiers.privatePerson).toBe(true);
    expect(ihzEntry?.read.facts).toEqual([]);
    expect(JSON.stringify(ihzEntry)).not.toContain(SYNTHETIC_ENTITIES.person.bsn);

    // Stream only two chosen files back from the staged ZIP and verify exact SHA-256 hashes.
    const wanted = new Set([
      `${SYNTHETIC_ENTITIES.holding.name}/2026/OB-Q3/aangifte-ob-2026-Q3.xbrl`,
      `${SYNTHETIC_ENTITIES.vastgoed.name}/2025/Jaarrekening/kvk-ixbrl-2025.zip`,
    ]);
    const streamed: { path: string; sha256: string }[] = [];
    for await (const file of accountantZipFiles(zipPath, wanted)) {
      streamed.push({
        path: file.path,
        sha256: createHash('sha256').update(file.bytes).digest('hex'),
      });
    }
    expect(streamed).toHaveLength(2);
    for (const s of streamed) {
      expect(s.sha256).toBe(byPath.get(s.path)?.sha256);
    }
  });

  it('refuses non-ZIP files and missing paths', async () => {
    const notZip = await stage('not.zip', Buffer.from('plain text not a zip archive at all'));
    expect(await reviewAccountantZip(notZip)).toEqual({
      ok: false,
      problem: { code: 'not_zip', at: null },
    });
    expect(await reviewAccountantZip(join(workDir, 'does-not-exist.zip'))).toEqual({
      ok: false,
      problem: { code: 'unreadable', at: null },
    });
  });

  it.each([
    ['zip-bomb.zip', buildHostileZipBomb, 'unsafe'],
    ['traversal.zip', buildHostileZipPathTraversal, 'unsafe'],
    ['absolute.zip', buildHostileZipAbsolutePath, 'unsafe'],
    ['backslash.zip', buildHostileZipBackslash, 'unsafe'],
    ['drive-letter.zip', buildHostileZipDriveLetter, 'unsafe'],
    ['nul-path.zip', buildHostileZipNulPath, 'unsafe'],
    ['duplicate.zip', buildHostileZipDuplicateNames, 'unsafe'],
    ['encrypted.zip', buildHostileZipEncrypted, 'encrypted'],
    ['symlink.zip', buildHostileZipSymlink, 'unsafe'],
    ['too-many.zip', () => buildHostileZipTooManyEntries(), 'too_many_files'],
    ['nested-non-pkg.zip', buildHostileZipNestedNonPackage, 'unsafe'],
  ] as const)('refuses hostile ZIP %s whole with code %s', async (fileName, build, expectedCode) => {
    const zipPath = await stage(fileName, build());
    const review = await reviewAccountantZip(zipPath);
    expect(review.ok).toBe(false);
    if (!review.ok) expect(review.problem.code).toBe(expectedCode);
  });

  it('skips one file larger than a document may be as its own problem, not the whole ZIP’s', async () => {
    const zip = buildRawZip([
      { name: 'Voorbeeld/brief.txt', data: Buffer.from('Geachte heer, mevrouw') },
      // Its header says it unpacks past a document's limit: it is never unpacked.
      {
        name: 'Voorbeeld/scan.pdf',
        data: Buffer.from('x'),
        declaredUnpacked: FINANCE_DOCUMENT_MAX_BYTES + 1,
      },
    ]);
    const review = await reviewAccountantZip(await stage('one-large.zip', zip));
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    expect(review.entries.map((e) => e.path)).toEqual(['Voorbeeld/brief.txt']);
    expect(review.skipped).toEqual([
      { path: 'Voorbeeld/scan.pdf', problem: { code: 'too_large', at: null } },
    ]);
  });

  it('refuses a lying central directory size whose deflate stream expands past declared bytes', async () => {
    const payload = Buffer.from('A'.repeat(2048));
    // Declare only 100 unpacked bytes when the deflate stream actually produces 2048.
    const lyingZip = buildRawZip([{ name: 'lie.txt', data: payload, method: 8, declaredUnpacked: 100 }]);
    const zipPath = await stage('lying-size.zip', lyingZip);
    const review = await reviewAccountantZip(zipPath);
    expect(review.ok).toBe(false);
    if (!review.ok) expect(review.problem.code).toBe('unsafe');
  });

  it('refuses a second level of nested ZIP inside a KvK report package', async () => {
    const innerZip = buildRawZip([{ name: 'deep.txt', data: Buffer.from('depth 2') }]);
    const pkg = buildRawZip([
      { name: 'META-INF/reportPackage.json', data: Buffer.from('{}') },
      { name: 'reports/jaarrekening-2025.xhtml', data: buildKvkIxbrlXhtml() },
      { name: 'reports/extra.zip', data: innerZip, method: 0 },
    ]);
    const outer = buildRawZip([{ name: 'Voorbeeld/kvk-pkg.zip', data: pkg, method: 0 }]);
    const zipPath = await stage('depth2.zip', outer);
    const review = await reviewAccountantZip(zipPath);
    expect(review.ok).toBe(false);
    if (!review.ok) expect(review.problem.code).toBe('unsafe');
  });

  it('refuses overlapping central-directory local offsets (overlap ZIP bomb)', async () => {
    const base = buildRawZip([
      { name: 'a.txt', data: Buffer.from('hello world') },
      { name: 'b.txt', data: Buffer.from('hello world') },
    ]);
    // Patch the second central directory entry's localOffset to point to offset 0 (same as first entry).
    const cdSig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
    const firstCd = base.indexOf(cdSig);
    const secondCd = base.indexOf(cdSig, firstCd + 4);
    base.writeUInt32LE(0, secondCd + 42);
    const zipPath = await stage('overlap.zip', base);
    const review = await reviewAccountantZip(zipPath);
    expect(review.ok).toBe(false);
    if (!review.ok) expect(review.problem.code).toBe('unsafe');
  });
});
