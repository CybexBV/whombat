import { describe, expect, it } from 'vitest';
import { parseCamt053 } from '../formats/camt053';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS, ChunkWork } from '../imports/work';
import { camtChunks } from './camt';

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
});
