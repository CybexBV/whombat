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
});
