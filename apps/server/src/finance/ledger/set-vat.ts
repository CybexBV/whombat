/**
 * The lines of a posted entry's corrected copy once the owner chose a line's VAT code (`finance.entriesSetVat`,
 * docs/architecture/finance.md). The VAT line beside it takes the same code, as Choose VAT does on a draft: a line on a
 * VAT account, or one still to review, with the same base and rate; when other lines have that base and rate too, each
 * takes the VAT line at its own place among them, and a count that doesn't pair up is refused. Pure.
 *
 * A code without VAT (`none`, exempt, 0%) leaves no VAT to book: the VAT lines beside it go, and their amount moves onto
 * the line (an invoice's total stays what it was, so what was VAT is cost). A code at another rate than the line's
 * would need the VAT worked out again from amounts the invoice fixed, and is refused: the owner books that one again by
 * hand. A copy that would come out as it was is refused too.
 */
import type { ProposalLine, VatCode } from '@whombat/core';

/** Codes whose rate is fixed by the code itself; the others keep the line's own rate. */
const FIXED_RATE: Partial<Record<VatCode, string | null>> = {
  nl_high: '21',
  nl_low: '9',
  nl_zero: '0',
  nl_exempt: null,
  none: null,
};

/** Codes that leave no VAT to book. */
const WITHOUT_VAT: ReadonlySet<VatCode> = new Set(['none', 'nl_exempt', 'nl_zero']);

export type VatChangeRefusal =
  /** The line has this code already, with nothing beside it to change. */
  | 'unchanged'
  /** The code's rate differs from the line's while VAT is booked beside it. */
  | 'rate'
  /** Folding the VAT into the line leaves nothing to book on it, or no line to fold it into. */
  | 'unbalanced'
  /** Other lines have the same base and rate, and the VAT lines don't pair up with them one to one. */
  | 'ambiguous';

const signed = (l: Pick<ProposalLine, 'debit' | 'credit'>) => l.debit - l.credit;
const base = (l: ProposalLine) => (l.vatBase === null ? null : Math.abs(l.vatBase));

/** The rate a line has once it takes this code. */
export function rateFor(code: VatCode, rate: string | null): string | null {
  return code in FIXED_RATE ? (FIXED_RATE[code] ?? null) : rate;
}

/**
 * The entry's lines with line `index` on `code` (see the header). `onVatAccount` says whether a line is on one of the
 * VAT accounts (VAT to claim, VAT due, reverse charge).
 */
export function linesWithVat(
  lines: readonly ProposalLine[],
  index: number,
  code: VatCode,
  onVatAccount: (line: ProposalLine) => boolean,
): { ok: true; lines: ProposalLine[] } | { ok: false; refusal: VatChangeRefusal } {
  const target = lines[index];
  if (!target) return { ok: false, refusal: 'unchanged' };
  const alike = (l: ProposalLine) =>
    base(l) !== null && base(l) === base(target) && l.vatRate === target.vatRate;
  let beside = new Set(
    lines.flatMap((l, i) =>
      i !== index && (l.vatCode === 'review' || onVatAccount(l)) && alike(l) ? [i] : [],
    ),
  );
  let vatLines = [...beside].filter((i) => onVatAccount(lines[i] as ProposalLine));
  // Lines that aren't VAT with the same base and rate as this one (two costs of €100 at 21 %): each has its own VAT
  // line, so this line takes the one at its own place among them, and the others keep theirs.
  if (!onVatAccount(target)) {
    const twins = lines.flatMap((l, i) => (!onVatAccount(l) && alike(l) ? [i] : []));
    if (twins.length > 1 && vatLines.length > 0) {
      if (vatLines.length !== twins.length) return { ok: false, refusal: 'ambiguous' };
      const own = vatLines[twins.indexOf(index)] as number;
      vatLines = [own];
      beside = new Set([own]);
    }
  }
  let out: ProposalLine[];
  if (WITHOUT_VAT.has(code) && vatLines.length > 0) {
    // The VAT goes onto the line it was charged on (the line itself, or the first line beside it that isn't VAT).
    const into = !onVatAccount(target)
      ? index
      : [...beside].find((i) => !onVatAccount(lines[i] as ProposalLine));
    if (into === undefined) return { ok: false, refusal: 'unbalanced' };
    const moved = vatLines.reduce((n, i) => n + signed(lines[i] as ProposalLine), 0);
    const total = signed(lines[into] as ProposalLine) + moved;
    if (total === 0 || !Number.isSafeInteger(total)) return { ok: false, refusal: 'unbalanced' };
    const dropped = new Set(vatLines);
    out = lines.flatMap((l, i): ProposalLine[] => {
      if (dropped.has(i)) return [];
      if (i === into)
        return [
          {
            ...l,
            debit: Math.max(total, 0),
            credit: Math.max(-total, 0),
            vatCode: code,
            vatRate: rateFor(code, l.vatRate),
            vatBase: code === 'none' ? null : Math.abs(total),
          },
        ];
      return i === index || beside.has(i)
        ? [{ ...l, vatCode: code, vatRate: rateFor(code, l.vatRate) }]
        : [l];
    });
  } else {
    const rate = rateFor(code, target.vatRate);
    if (vatLines.length > 0 && rate !== target.vatRate) return { ok: false, refusal: 'rate' };
    out = lines.map((l, i) =>
      i === index || beside.has(i) ? { ...l, vatCode: code, vatRate: rateFor(code, l.vatRate) } : l,
    );
  }
  if (JSON.stringify(out) === JSON.stringify(lines)) return { ok: false, refusal: 'unchanged' };
  return { ok: true, lines: out };
}
