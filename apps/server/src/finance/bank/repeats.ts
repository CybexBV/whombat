/**
 * Whether a bank line that says what a line stored before says is that line again or a movement of its own
 * (docs/architecture/finance.md, Imports).
 *
 * A line with a bank reference or an end-to-end id is the line stored under the same hash: the bank gives each movement
 * its own. A line without either says only its days, amount, counterparty and words, and two movements can say the same
 * (a €10 coffee in the morning and another in the afternoon). Such a line counts as one stored before only when its
 * statement can't have left that one out: the same statement (an exact re-import, an import that stopped going on), or
 * one whose part of the day holds this line's (an extract inside a longer statement, two exports that overlap).
 *
 * A statement's days don't say its hours. On a day where one statement ends and the other starts, the balances tell: the
 * money between the one's closing and the other's opening is what moved in the hours both hold, if they overlap: when
 * the lines both hold make it, they overlap there and the lines are one; when no set of them can, they can't share a
 * line and the lines are two movements (two €10 coffees, morning and afternoon). When only some of them make it, or
 * all do but the two also run on (the morning closes where the evening opens, straight or through the statements
 * between), Whombat can't tell, and the line keeps the import from running (`unclear_repeat`) rather than being skipped
 * or stored twice.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeBankStatements } from '../../db/schema/index';
import { lineKey } from '../formats/camt053';

/** A statement's days and balances, under its reference (one account's statements never share one). */
export interface Span {
  ref: string;
  fromDate: string;
  toDate: string;
  opening: number;
  closing: number;
}

/** A line of the statement being imported, as deciding needs it. */
export interface Line {
  day: string;
  /** What it says (`lineKey`). */
  key: string;
  /** Its count among the statement's identical lines before it. */
  occurrence: number;
  amount: number;
  /** It has a bank reference or an end-to-end id. */
  referenced: boolean;
}

/** A line another statement brought: stored before, or by a statement earlier in the same file. */
export interface Held {
  /** The reference of the statement it came in. */
  statement: string;
  day: string;
  key: string;
  amount: number;
}

export type Relation = 'same' | 'apart' | 'unclear';
export type Verdict = 'repeat' | 'new' | 'unclear';

/** The hash a line that is a movement of its own is stored under when another statement's line has its hash already. */
export const ownLineHash = (lineHash: string, statementRef: string): string =>
  createHash('sha256').update(`${lineHash}@${statementRef}`).digest('hex');

export const isReferenced = (line: { bankRef: string | null; endToEndId: string | null }): boolean =>
  line.bankRef !== null || line.endToEndId !== null;

/** Whether on `day` one of the two statements ends and the other starts: only then the balances must tell. */
export function meets(n: Span, q: Span, day: string): boolean {
  return (q.toDate === day && n.fromDate === day) || (n.toDate === day && q.fromDate === day);
}

/**
 * How statement `n` stands to `q` on a day both have a line on, from their balances. `shared` is the money of each line
 * both have on that day, as often as both have it (`sharedLines`); `others` are the account's other statements, through
 * which one may run on from the other.
 *
 * Where one ends the day and the other starts it, the money between the one's closing and the other's opening is what
 * moved in the hours both hold, if they overlap. All the shared lines make it: they overlap, so the lines are one
 * (unless the two also run on, when both fit). No set of them can make it: they can't share a line, so the lines are
 * two movements. Only some of them make it: Whombat can't tell.
 */
export function relation(
  n: Span,
  q: Span,
  day: string,
  shared: readonly number[],
  others: readonly Span[] = [],
): Relation {
  const after = q.toDate === day && n.fromDate === day;
  const before = n.toDate === day && q.fromDate === day;
  // Neither ends the day where the other starts it (both start or both end on it, or one has the whole day): the part
  // of the day one has lies inside the other's.
  if (!after && !before) return 'same';
  const between = [
    ...(after ? [BigInt(q.closing) - BigInt(n.opening)] : []),
    ...(before ? [BigInt(n.closing) - BigInt(q.opening)] : []),
  ];
  const all = shared.reduce((sum, a) => sum + BigInt(a), 0n);
  if (between.some((money) => money !== 0n && money === all)) {
    const runsOn = (after && runsOnTo(q, n, day, others)) || (before && runsOnTo(n, q, day, others));
    return runsOn ? 'unclear' : 'same';
  }
  return between.some((money) => someMake(shared, money)) ? 'unclear' : 'apart';
}

/** Whether some of the amounts (at least one) add up to `target`; past what can be counted, as if they could. */
function someMake(amounts: readonly number[], target: bigint): boolean {
  let sums = new Set<bigint>();
  for (const a of amounts) {
    const next = new Set(sums);
    next.add(BigInt(a));
    for (const sum of sums) next.add(sum + BigInt(a));
    if (next.has(target) || next.size > 50_000) return true;
    sums = next;
  }
  return false;
}

/**
 * Whether `to` runs on from `from` on `day`, straight (it opens where `from` closes) or through statements of `others`
 * that each open where the one before closed: each starts that day where the one before ended.
 */
function runsOnTo(from: Span, to: Span, day: string, others: readonly Span[]): boolean {
  const seen = new Set([from.ref]);
  let ends = [from];
  while (ends.length > 0) {
    const next: Span[] = [];
    for (const x of ends) {
      if (x.toDate !== day) continue;
      if (to.fromDate === day && x.closing === to.opening) return true;
      for (const y of others)
        if (!seen.has(y.ref) && y.ref !== to.ref && y.fromDate === day && x.closing === y.opening) {
          seen.add(y.ref);
          next.push(y);
        }
    }
    ends = next;
  }
  return false;
}

/** The amounts of the lines two lists both have, each line as often as both have it. */
export function sharedLines(
  mine: readonly { key: string; amount: number }[],
  theirs: readonly { key: string; amount: number }[],
): number[] {
  const counted = (list: readonly { key: string; amount: number }[]) => {
    const out = new Map<string, { n: number; amount: number }>();
    for (const l of list) {
      const seen = out.get(l.key);
      if (seen) seen.n++;
      else out.set(l.key, { n: 1, amount: l.amount });
    }
    return out;
  };
  const theirsCounted = counted(theirs);
  const out: number[] = [];
  for (const [key, a] of counted(mine)) {
    const b = theirsCounted.get(key);
    for (let i = 0; b && i < Math.min(a.n, b.n); i++) out.push(a.amount);
  }
  return out;
}

/**
 * Per line (none of them stored before under its own statement), whether another statement's line is this one
 * (`repeat`), it is a movement of its own (`new`), or that can't be told (`unclear`). `relate` says how the statement
 * stands to another one on a day. The statement's identical lines are taken in their count's order: as many as the
 * statements that are the same hold are repeats, those past what any of them could be are new.
 */
export function verdicts(
  lines: readonly Line[],
  held: readonly Held[],
  relate: (statement: string, day: string) => Relation,
): Verdict[] {
  const groups = new Map<string, Map<string, number>>();
  for (const h of held) {
    const group = JSON.stringify([h.day, h.key]);
    const per = groups.get(group) ?? new Map<string, number>();
    groups.set(group, per);
    per.set(h.statement, (per.get(h.statement) ?? 0) + 1);
  }
  return lines.map((l) => {
    const others = groups.get(JSON.stringify([l.day, l.key]));
    if (!others) return 'new';
    let same = 0;
    let unclear = 0;
    for (const [statement, count] of others) {
      const r = l.referenced ? 'same' : relate(statement, l.day);
      if (r === 'same') same += count;
      else if (r === 'unclear') unclear += count;
    }
    if (l.occurrence < same) return 'repeat';
    if (l.occurrence < same + unclear) return 'unclear';
    return 'new';
  });
}

/** Lines grouped by day, as `sharedLines` compares them. */
export function byDay<T extends { day: string }>(lines: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const l of lines) out.set(l.day, [...(out.get(l.day) ?? []), l]);
  return out;
}

export interface StoredLine extends Held {
  statementId: string;
  lineHash: string;
}

/** The lines stored for a bank account on some days, each with its statement's reference and span. */
export async function storedOn(
  db: Db | Tx,
  account: { id: string; iban: string },
  days: readonly string[],
): Promise<{ lines: StoredLine[]; spans: Map<string, Span> }> {
  if (days.length === 0) return { lines: [], spans: new Map() };
  const l = financeBankLines;
  const s = financeBankStatements;
  const rows = await db
    .select({
      statementId: l.statementId,
      ref: s.statementRef,
      fromDate: s.fromDate,
      toDate: s.toDate,
      opening: s.openingBalance,
      closing: s.closingBalance,
      bookingDate: l.bookingDate,
      valueDate: l.valueDate,
      amount: l.amount,
      currency: l.currency,
      bankRef: l.bankRef,
      endToEndId: l.endToEndId,
      counterpartyIban: l.counterpartyIban,
      description: l.description,
      lineHash: l.lineHash,
    })
    .from(l)
    .innerJoin(s, eq(s.id, l.statementId))
    .where(and(eq(l.bankAccountId, account.id), inArray(l.bookingDate, [...new Set(days)])));
  const spans = new Map<string, Span>();
  const lines = rows.map((r) => {
    spans.set(r.ref, {
      ref: r.ref,
      fromDate: r.fromDate,
      toDate: r.toDate,
      opening: r.opening,
      closing: r.closing,
    });
    return {
      statementId: r.statementId,
      statement: r.ref,
      day: r.bookingDate,
      amount: r.amount,
      lineHash: r.lineHash,
      key: lineKey(account.iban, r.currency, {
        bookingDate: r.bookingDate,
        valueDate: r.valueDate,
        amount: r.amount,
        bankReference: r.bankRef,
        endToEndId: r.endToEndId,
        counterpartyIban: r.counterpartyIban,
        description: r.description,
      }),
    };
  });
  return { lines, spans };
}
