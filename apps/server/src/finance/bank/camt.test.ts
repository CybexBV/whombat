import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseCamt053 } from '../formats/camt053';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS, ChunkWork } from '../imports/work';
import { camtChunks, statementFingerprint } from './camt';

const IBAN = 'NL91ABNA0417164300';

/** A statement file: per statement its number of €1 debits, each statement on a day of its own. */
function file(lines: readonly number[]) {
  const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const balance = (code: string, amount: number) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amount}.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  const statements = lines.map((n, i) => {
    const entries = Array.from(
      { length: n },
      (_, k) => `<Ntry><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${day(i)}</Dt></BookgDt><AddtlNtryInf>Regel ${k}</AddtlNtryInf></Ntry>`,
    ).join('');
    return `<Stmt><Id>S${i}</Id><FrToDt><FrDt>${day(i)}</FrDt><ToDt>${day(i)}</ToDt></FrToDt>
      <Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
      ${balance('OPBD', 5000)}${balance('CLBD', 5000 - n)}${entries}</Stmt>`;
  });
  return parseCamt053(
    `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>${statements.join('')}</BkToCstmrStmt></Document>`,
  );
}

const shape = (chunks: ReturnType<typeof camtChunks>) =>
  chunks.map((c) => {
    const work = c.work as Extract<ChunkWork, { type: 'bank' }>;
    return [work.statements.length, work.lines.length];
  });

describe('a statement file cut into chunks', () => {
  it('cuts on the statements a chunk’s command takes, and every chunk is one it takes', () => {
    const quiet = camtChunks(file(Array.from({ length: BANK_CHUNK_STATEMENTS + 1 }, () => 0)), 300);
    expect(shape(quiet)).toEqual([
      [BANK_CHUNK_STATEMENTS, 0],
      [1, 0],
    ]);
    for (const chunk of quiet) expect(ChunkWork.safeParse(chunk.work).success).toBe(true);
  });

  it('cuts on the lines a chunk’s command takes, whatever size it is asked for', () => {
    const busy = camtChunks(file([BANK_CHUNK_LINES + 1]), 5000);
    expect(shape(busy)).toEqual([
      [1, BANK_CHUNK_LINES],
      [1, 1],
    ]);
  });

  it('cuts a chunk an earlier release could store the same, so its run goes on where it stopped', () => {
    // A statement of 301 lines and then 501 without any: an earlier release cut the first 300 lines, then the last line
    // with 502 heads, which its command refused. The first chunk is the same; the rest is cut on the heads.
    const chunks = camtChunks(file([301, ...Array.from({ length: 501 }, () => 0)]), 300);
    expect(shape(chunks)).toEqual([
      [1, 300],
      [BANK_CHUNK_STATEMENTS, 1],
      [2, 0],
    ]);
    const first = chunks[0]?.work as Extract<ChunkWork, { type: 'bank' }>;
    expect(first.statements[0]).toMatchObject({ ref: 'S0', first: true });
  });

  it('keeps transactionCount in chunk lines while leaving statementFingerprint unchanged', () => {
    const xml = `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
      <Stmt><Id>S-BATCH</Id><FrToDt><FrDt>2026-01-01</FrDt><ToDt>2026-01-01</ToDt></FrToDt>
      <Acct><Id><IBAN>${IBAN}</IBAN></Id><Ccy>EUR</Ccy></Acct>
      <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">100.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">70.00</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>
      <Ntry><Amt Ccy="EUR">30.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-01-01</Dt></BookgDt><AddtlNtryInf>Salarissen</AddtlNtryInf>
        <NtryDtls><Btch><NbOfTxs>3</NbOfTxs></Btch></NtryDtls></Ntry></Stmt>
    </BkToCstmrStmt></Document>`;
    const parsed = parseCamt053(xml);
    const stmt = parsed.statements[0];
    expect(stmt).toBeDefined();
    // Pre-A1 fingerprint formula (never includes transactionCount): re-importing an earlier file reads as same statement.
    const preA1Fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          stmt?.statementRef,
          stmt?.iban,
          stmt?.currency,
          stmt?.fromDate,
          stmt?.toDate,
          stmt?.openingBalance,
          stmt?.closingBalance,
          stmt?.entries.map((e) => [
            e.lineHash,
            e.bookingDate,
            e.valueDate,
            e.amount,
            e.currency,
            e.counterpartyName,
            e.counterpartyIban,
            e.description,
            e.endToEndId,
            e.bankReference,
          ]),
        ]),
      )
      .digest('hex');
    expect(statementFingerprint(stmt as NonNullable<typeof stmt>)).toBe(preA1Fingerprint);
    const chunks = camtChunks(parsed, 100);
    const bankChunk = chunks[0]?.work as Extract<ChunkWork, { type: 'bank' }>;
    expect(bankChunk.lines[0]?.transactionCount).toBe(3);
    expect(ChunkWork.safeParse(bankChunk).success).toBe(true);
  });
});
