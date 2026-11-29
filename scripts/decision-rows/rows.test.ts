import { describe, expect, it } from 'vitest';
import { LIMIT, longRows } from './rows';

const table = (...rows: string[]) => ['| # | Decision |', '|---|---|', ...rows].join('\n');

describe('longRows', () => {
  it('passes short rows and leaves out the header and the divider', () => {
    expect(longRows(table('| A-01 | One short sentence. (`a.md`) |'))).toEqual([]);
  });

  it('names a decision over the limit by its line and ids', () => {
    const long = `| OP-01…OP-03 | ${'x'.repeat(LIMIT + 1)} |`;
    expect(longRows(table('| A-01 | Short. |', long))).toEqual([
      { line: 4, ids: 'OP-01…OP-03', length: LIMIT + 1 },
    ]);
  });

  it('checks a reason cell too', () => {
    expect(longRows(`| A-02 | Short. | ${'y'.repeat(LIMIT + 5)} |`)).toHaveLength(1);
  });

  it('counts characters, not bytes', () => {
    expect(longRows(`| A-03 | ${'€'.repeat(LIMIT)} |`)).toEqual([]);
  });

  it('checks a row whose ids are bold', () => {
    expect(longRows(`| **D-01** | ${'z'.repeat(LIMIT + 1)} |`)).toEqual([
      { line: 1, ids: '**D-01**', length: LIMIT + 1 },
    ]);
  });

  it('keeps an escaped pipe inside its cell', () => {
    const half = 'w'.repeat(LIMIT / 2);
    expect(longRows(`| A-04 | ${half} \\| ${half} |`)).toEqual([{ line: 1, ids: 'A-04', length: LIMIT + 4 }]);
  });

  it('checks the last cell of a row without its closing pipe', () => {
    expect(longRows(`| A-05 | ${'v'.repeat(LIMIT + 1)}`)).toEqual([
      { line: 1, ids: 'A-05', length: LIMIT + 1 },
    ]);
    expect(longRows(`| A-06 | Short. |  `)).toEqual([]);
  });
});
