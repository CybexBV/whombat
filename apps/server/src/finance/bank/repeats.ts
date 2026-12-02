/**
 * Whether a bank line that says what a line stored before says is that line again or a movement of its own
 * (docs/architecture/finance.md, Imports).
 *
 * A line with the bank's own reference is the movement stored under that reference for its day and amount, whatever
 * text either export adds (`movementKey`): the bank gives each movement its own. The same reference stored with another
 * day or amount is a conflict, which keeps the import from running (`refConflicts`). A line without it says only its
 * days, amount, counterparty, words and perhaps the payer's end-to-end id (which a payer may use twice), and two
 * movements can say the same (a €10 coffee in the morning and another in the afternoon). Such a line counts as one
 * stored before only when its statement can't have left that one out: the same statement (an exact re-import, an
 * import that stopped going on), or one whose part of the day holds this line's (an extract inside a longer statement,
 * two exports that overlap).
 *
 * On a day where one statement ends and the other starts, their times tell first: hours that don't meet share no line
 * (one's end before the other's start says so on its own), and one statement whose hours hold the other's holds its
 * every line. Otherwise the balances tell:
 * the money between the one's closing and the other's opening is what moved in the hours both hold, if they overlap.
 * Weighed against every line the other statement holds that day (also those another statement brought before it), the
 * two overlap there only when all the lines both hold make that money and no smaller set of them does; they share no
 * line when no set of them can. Anything else (a smaller set fits too, or all do but the two also run on, straight or
 * through the statements between) Whombat can't tell, and the line keeps the import from running (`unclear_repeat`)
 * rather than being skipped or stored twice.
 *
 * An export may say a movement in other words than another export of it (a longer remittance text, a payer's reference
 * it leaves out) while its day and amount stay. So a line that no line of an overlapping statement says word for word,
 * where that statement holds a line of the same day and amount that none of this one's says word for word either, may
 * be that line: when the two statements can overlap there, weighing such lines as one (`otherWords`), it can't be told
 * and keeps the import from running too. Two lines with different bank references are never one.
 *
 * Two statements whose days and times say one holds the other's part of a day hold the same movements there, and two
 * that start or end at one moment have one balance there (`disagreements`): a corrected export of the same hours with
 * other lines, or other balances, keeps the import from running as well, whatever amounts its lines have.
 */
import { createHash } from 'node:crypto';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeBankStatements } from '../../db/schema/index';
import { movementKey, ownReference } from '../formats/camt053';

/** A statement's days, times and balances, under its reference (one account's statements never share one). */
export interface Span {
  ref: string;
  fromDate: string;
  toDate: string;
  /** Its start and end in milliseconds, when its file gave times. */
  fromAt?: number | null;
  toAt?: number | null;
  opening: number;
  closing: number;
}

/** A line of the statement being imported, as deciding needs it. */
export interface Line {
  day: string;
  /** Which movement it is (`movementKey`). */
  key: string;
  /** Its count among the statement's lines of the same movement before it. */
  occurrence: number;
  amount: number;
  /** It has the bank's own reference. */
  referenced: boolean;
  /** That reference (`ownReference`), for the conflicts under it. */
  bankRef?: string | null;
}

/**
 * A line another statement holds: as a movement it brought (stored before, or by a statement earlier in the same file),
 * or as one of its lines, whichever statement brought that movement.
 */
export interface Held {
  /** The reference of the statement it came in. */
  statement: string;
  day: string;
  key: string;
  amount: number;
  /** The bank's own reference of the line (`ownReference`), when it has one. */
  bankRef?: string | null;
}

export type Relation = 'same' | 'apart' | 'unclear';
export type Verdict = 'repeat' | 'new' | 'unclear';

/** The hash a line that is a movement of its own is stored under when another statement's line has its hash already. */
export const ownLineHash = (lineHash: string, statementRef: string): string =>
  createHash('sha256').update(`${lineHash}@${statementRef}`).digest('hex');

/** Whether a line has the bank's own reference, which names its movement (a payer's end-to-end id doesn't). */
export const isReferenced = (line: { bankRef: string | null }): boolean =>
  ownReference(line.bankRef) !== null;

/**
 * Per line, whether the bank's reference it has is stored under another statement (or brought by one earlier in the
 * file) only with another day or amount: one reference, two movements' figures. `others` are the lines of the other
 * statements with any of these references. A reference that is there with this line's figures too is no conflict (a
 * bank that reuses one in a statement keeps each line's figures).
 */
export function refConflicts(lines: readonly Line[], others: readonly Held[]): boolean[] {
  const byRef = new Map<string, Set<string>>();
  for (const o of others) {
    if (!o.bankRef) continue;
    const keys = byRef.get(o.bankRef) ?? new Set<string>();
    keys.add(o.key);
    byRef.set(o.bankRef, keys);
  }
  return lines.map((l) => {
    const keys = l.bankRef ? byRef.get(l.bankRef) : undefined;
    return keys !== undefined && !keys.has(l.key);
  });
}

/** Whether on `day` one of the two statements ends and the other starts: only then the balances must tell. */
export function meets(n: Span, q: Span, day: string): boolean {
  return (q.toDate === day && n.fromDate === day) || (n.toDate === day && q.fromDate === day);
}

/**
 * How statement `n` stands to `q` on a day both have a line on. `shared` is the money of each line both have on that
 * day, as often as both have it (`sharedLines`), from every line `q` holds there; null when those aren't known, so only
 * their times can tell. `others` are the account's other statements, through which one may run on from the other.
 *
 * Where one ends the day and the other starts it: hours that don't meet share no line, and hours that hold the other's
 * hold its lines. Otherwise the money between the one's closing and the other's opening is what moved in the hours both
 * hold, if they overlap. Only all the shared lines make it, and no smaller set does: they overlap, so the lines are one.
 * No set of them can make it: they can't share a line, so the lines are two movements. Anything else can't be told.
 */
export function relation(
  n: Span,
  q: Span,
  day: string,
  shared: readonly number[] | null,
  others: readonly Span[] = [],
): Relation {
  const after = q.toDate === day && n.fromDate === day;
  const before = n.toDate === day && q.fromDate === day;
  // Neither ends the day where the other starts it (both start or both end on it, or one has the whole day): the part
  // of the day one has lies inside the other's.
  if (!after && !before) return 'same';
  const hours = byHours(n, q);
  if (hours) return hours;
  if (shared === null) return 'unclear';
  const between = [
    ...(after ? [BigInt(q.closing) - BigInt(n.opening)] : []),
    ...(before ? [BigInt(n.closing) - BigInt(q.opening)] : []),
  ];
  const all = shared.reduce((sum, a) => sum + BigInt(a), 0n);
  // Which of the shared lines the hours both hold could have: none, all of them, or some (a smaller set).
  const could = new Set<'none' | 'all' | 'some'>();
  for (const money of between) {
    if (money === 0n) could.add('none');
    if (shared.length > 0 && money === all) {
      could.add('all');
      // A smaller set makes it too when the lines left out add up to nothing (a debit and its refund).
      if (all !== 0n && someMake(shared, 0n)) could.add('some');
    } else if (someMake(shared, money)) could.add('some');
  }
  if ((after && runsOnTo(q, n, day, others)) || (before && runsOnTo(n, q, day, others))) could.add('none');
  if (could.size === 1 && could.has('all')) return 'same';
  return could.has('all') || could.has('some') ? 'unclear' : 'apart';
}

/**
 * What the two statements' times say: apart when one ends before the other starts (those two times alone say it), one
 * inside the other when both give all four, else nothing (they cross, or too few are given).
 */
export function byHours(n: Span, q: Span): Relation | null {
  const [nf, nt, qf, qt] = [n.fromAt, n.toAt, q.fromAt, q.toAt];
  if ((nf != null && qt != null && nf > qt) || (qf != null && nt != null && qf > nt)) return 'apart';
  if (nf == null || nt == null || qf == null || qt == null) return null;
  if ((nf <= qf && qt <= nt) || (qf <= nf && nt <= qt)) return 'same';
  return null;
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
 * (`repeat`), it is a movement of its own (`new`), or that can't be told (`unclear`). `held` are the movements stored,
 * each under the statement that brought it; `members` every line each other statement holds, whichever brought it
 * (none given: the movements it brought). `relate` says how the statement stands to another one on a day. The
 * statement's identical lines are taken in their count's order: as many as the statements that are the same brought
 * are repeats; past those, as many as one of them holds, or another that can't be told brought, can't be told; the
 * rest are new.
 */
export function verdicts(
  lines: readonly Line[],
  held: readonly Held[],
  relate: (statement: string, day: string) => Relation,
  members: readonly Held[] = [],
): Verdict[] {
  type Count = { rows: number; lines: number };
  const groups = new Map<string, Map<string, Count>>();
  const count = (h: Held, field: keyof Count) => {
    const group = JSON.stringify([h.day, h.key]);
    const per = groups.get(group) ?? new Map<string, Count>();
    groups.set(group, per);
    const counted = per.get(h.statement) ?? { rows: 0, lines: 0 };
    per.set(h.statement, counted);
    counted[field]++;
  };
  for (const h of held) count(h, 'rows');
  for (const m of members) count(m, 'lines');
  return lines.map((l) => {
    const others = groups.get(JSON.stringify([l.day, l.key]));
    if (!others || ![...others.values()].some((c) => c.rows > 0)) return 'new';
    let same = 0;
    let unclear = 0;
    let reach = 0;
    for (const [statement, c] of others) {
      const r = l.referenced ? 'same' : relate(statement, l.day);
      if (r === 'apart') continue;
      if (r === 'same') same += c.rows;
      else unclear += c.rows;
      reach = Math.max(reach, c.rows, c.lines);
    }
    if (l.occurrence < same) return 'repeat';
    if (l.occurrence < Math.max(same + unclear, reach)) return 'unclear';
    return 'new';
  });
}

/** A line as matching in other words needs it: the movement it says, its amount and the bank's reference, if any. */
type Said = { key: string; amount: number; bankRef?: string | null };

/** Per key, how many of the lines say it. */
function countKeys(list: readonly Said[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const l of list) out.set(l.key, (out.get(l.key) ?? 0) + 1);
  return out;
}

/** The lines of `list` that no line of `other` says word for word, each as often as `list` holds it past those. */
function unmatched<T extends Said>(list: readonly T[], other: readonly Said[]): T[] {
  const theirs = countKeys(other);
  const taken = new Map<string, number>();
  return list.filter((l) => {
    const n = taken.get(l.key) ?? 0;
    taken.set(l.key, n + 1);
    return n >= (theirs.get(l.key) ?? 0);
  });
}

/** How many lines of one amount may pair in other words: any two, except two that both have a bank reference. */
function pairsInOtherWords(mine: readonly Said[], theirs: readonly Said[]): number {
  const plain = (list: readonly Said[]) => list.filter((l) => !l.bankRef).length;
  return Math.min(mine.length, theirs.length, plain(mine) + plain(theirs));
}

/**
 * The amounts of the lines two lists of one day may both have: each line both say word for word (`sharedLines`), and
 * past those, lines of one amount that say it in other words, as many as can pair.
 */
export function sharedInOtherWords(mine: readonly Said[], theirs: readonly Said[]): number[] {
  const out = sharedLines(mine, theirs);
  const left = { mine: unmatched(mine, theirs), theirs: unmatched(theirs, mine) };
  for (const amount of new Set(left.mine.map((l) => l.amount))) {
    const pairs = pairsInOtherWords(
      left.mine.filter((l) => l.amount === amount),
      left.theirs.filter((l) => l.amount === amount),
    );
    for (let i = 0; i < pairs; i++) out.push(amount);
  }
  return out;
}

/**
 * Per line, the verdict `verdicts` gave, with a line it called new made `unclear` where another statement may hold it
 * in other words: that statement holds a line of its day and amount that none of the statement's own lines (`own`, all
 * of them) says word for word, while no line of it says this one word for word, a bank reference on both lines only
 * when the two differ never; and the two statements can overlap there when such lines are taken as one (`relate`, with
 * `sharedInOtherWords`). `others` are every line each other statement holds.
 */
export function otherWords(
  lines: readonly Line[],
  said: readonly Verdict[],
  own: readonly Line[],
  others: ReadonlyMap<string, readonly Held[]>,
  relate: (statement: string, day: string) => Relation,
): Verdict[] {
  const mine = byDay(own);
  // Per other statement and day: its lines' keys counted, and its lines none of this statement's says word for word.
  const seen = new Map<string, { keys: Map<string, number>; left: Said[] }>();
  const theirsOn = (statement: string, held: readonly Held[], day: string) => {
    const key = JSON.stringify([statement, day]);
    let found = seen.get(key);
    if (!found) {
      const theirs = held.filter((h) => h.day === day);
      found = { keys: countKeys(theirs), left: unmatched(theirs, mine.get(day) ?? []) };
      seen.set(key, found);
    }
    return found;
  };
  const ownKeys = new Map([...mine].map(([day, list]) => [day, countKeys(list)]));
  return lines.map((l, i) => {
    const verdict = said[i] as Verdict;
    if (verdict !== 'new') return verdict;
    for (const [statement, held] of others) {
      const theirs = theirsOn(statement, held, l.day);
      const left = theirs.left.filter((h) => h.amount === l.amount);
      if (left.length === 0) continue;
      // Said word for word by a line of the other statement: that line, as `verdicts` weighed it.
      const wordForWord = Math.min(ownKeys.get(l.day)?.get(l.key) ?? 0, theirs.keys.get(l.key) ?? 0);
      if (l.occurrence < wordForWord) continue;
      if (pairsInOtherWords([l], left) === 0) continue;
      if (relate(statement, l.day) !== 'apart') return 'unclear';
    }
    return verdict;
  });
}

/**
 * The part of `day` a statement holds, as its start and end in milliseconds: the whole day's side where it runs on past
 * the day (-Infinity, Infinity), null where it starts or ends that day and its file gave no time.
 */
function partOf(s: Span, day: string): [number | null, number | null] {
  return [s.fromDate < day ? -Infinity : (s.fromAt ?? null), s.toDate > day ? Infinity : (s.toAt ?? null)];
}

/** Whether `a` is surely at or before `b`, of two ends of a day's parts (`partOf`). */
const atOrBefore = (a: number | null, b: number | null): boolean =>
  a === -Infinity || b === Infinity || (a !== null && b !== null && a <= b);

/** Whether `a`'s part of `day` surely holds `b`'s, by their days and the bank's times. */
export function partHolds(a: Span, b: Span, day: string): boolean {
  const [af, at] = partOf(a, day);
  const [bf, bt] = partOf(b, day);
  return atOrBefore(af, bf) && atOrBefore(bt, at);
}

/**
 * Where statement `n` can't be what other statements say of the same hours. Two statements of one account whose days
 * and times say one holds the other's part of a day (one has the whole day, or the bank's times put one inside the
 * other, or both start or both end on it so one of the two holds the other's) hold the same movements there: every line
 * of the part held is a line of the other, word for word (`movementKey`). Two that start, or end, at the same moment by
 * the bank's times have the same balance there. A corrected export of the same hours with other lines, or other
 * balances, is neither a repeat nor a movement of its own, so Whombat can't tell which to keep.
 *
 * `own` are all of `n`'s lines, `spans` the other statements, `members` every line each holds. Those in `partial` are
 * known only by the lines stored under them (their file can't be read again): their lines are fewer than they hold, so
 * only lines they have that `n` lacks tell. Gives the indexes of `n`'s lines that the other statement should hold and
 * doesn't, and whether it disagrees otherwise (balances, or lines the other holds that it should and doesn't).
 */
export function disagreements(
  n: Span,
  own: readonly Line[],
  spans: ReadonlyMap<string, Span>,
  members: ReadonlyMap<string, readonly Held[]>,
  partial: ReadonlySet<string> = new Set(),
): { lines: Set<number>; statement: boolean } {
  const lines = new Set<number>();
  let statement = false;
  const mine = byDay(own.map((l, i) => ({ ...l, i })));
  for (const [ref, q] of spans) {
    if (ref === n.ref) continue;
    let flagged = false;
    let differs =
      (n.fromAt != null && n.fromAt === q.fromAt && n.opening !== q.opening) ||
      (n.toAt != null && n.toAt === q.toAt && n.closing !== q.closing);
    const theirs = byDay(members.get(ref) ?? []);
    for (const day of new Set([...mine.keys(), ...theirs.keys()])) {
      if (day < n.fromDate || day > n.toDate || day < q.fromDate || day > q.toDate) continue;
      const nHolds = partHolds(n, q, day);
      const qHolds = partHolds(q, n, day);
      const either = !nHolds && !qHolds && !meets(n, q, day);
      if (!nHolds && !qHolds && !either) continue;
      const a = mine.get(day) ?? [];
      const b = theirs.get(day) ?? [];
      // Lines of n the other doesn't hold: told only where every line it holds is known.
      const extraMine = partial.has(ref) ? [] : unmatched(a, b);
      const extraTheirs = unmatched(b, a);
      if ((qHolds || either) && extraMine.length > 0 && (qHolds || extraTheirs.length > 0)) {
        for (const l of extraMine) lines.add(l.i);
        flagged = true;
      }
      if (nHolds && extraTheirs.length > 0) differs = true;
    }
    // Said once: at the lines of n that disagree, else at the statement.
    if (differs && !flagged) statement = true;
  }
  return { lines, statement };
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

/** A stored line as the movement it is (`movementKey`), with its bank reference. */
function movementOfRow(
  iban: string,
  r: {
    bookingDate: string;
    valueDate: string | null;
    amount: number;
    currency: string;
    bankRef: string | null;
    endToEndId: string | null;
    counterpartyIban: string | null;
    description: string;
  },
): { key: string; bankRef: string | null } {
  return {
    key: movementKey(iban, r.currency, { ...r, bankReference: r.bankRef }),
    bankRef: ownReference(r.bankRef),
  };
}

/** The lines stored for a bank account under some of the bank's references, on any day, with their statements' ids. */
export async function storedWithRefs(
  db: Db | Tx,
  account: { id: string; iban: string },
  refs: readonly string[],
): Promise<(Held & { statementId: string })[]> {
  if (refs.length === 0) return [];
  const l = financeBankLines;
  const rows = await db
    .select({
      statementId: l.statementId,
      ref: financeBankStatements.statementRef,
      bookingDate: l.bookingDate,
      valueDate: l.valueDate,
      amount: l.amount,
      currency: l.currency,
      bankRef: l.bankRef,
      endToEndId: l.endToEndId,
      counterpartyIban: l.counterpartyIban,
      description: l.description,
    })
    .from(l)
    .innerJoin(financeBankStatements, eq(financeBankStatements.id, l.statementId))
    .where(and(eq(l.bankAccountId, account.id), inArray(l.bankRef, [...new Set(refs)])));
  return rows.map((r) => ({
    statementId: r.statementId,
    statement: r.ref,
    day: r.bookingDate,
    amount: r.amount,
    ...movementOfRow(account.iban, r),
  }));
}

/**
 * The lines stored for a bank account on some days, or on every day from one to another, each with its statement's
 * reference and span.
 */
export async function storedOn(
  db: Db | Tx,
  account: { id: string; iban: string },
  days: readonly string[] | { from: string; to: string },
): Promise<{ lines: StoredLine[]; spans: Map<string, Span> }> {
  if ('length' in days && days.length === 0) return { lines: [], spans: new Map() };
  const l = financeBankLines;
  const s = financeBankStatements;
  const on =
    'from' in days
      ? and(gte(l.bookingDate, days.from), lte(l.bookingDate, days.to))
      : inArray(l.bookingDate, [...new Set(days)]);
  const rows = await db
    .select({
      statementId: l.statementId,
      ref: s.statementRef,
      fromDate: s.fromDate,
      toDate: s.toDate,
      fromAt: s.fromAt,
      toAt: s.toAt,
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
    .where(and(eq(l.bankAccountId, account.id), on));
  const spans = new Map<string, Span>();
  const lines = rows.map((r) => {
    spans.set(r.ref, spanOfRow(r));
    return {
      statementId: r.statementId,
      statement: r.ref,
      day: r.bookingDate,
      amount: r.amount,
      lineHash: r.lineHash,
      ...movementOfRow(account.iban, r),
    };
  });
  return { lines, spans };
}

/** A stored statement's span. */
export function spanOfRow(r: {
  ref: string;
  fromDate: string;
  toDate: string;
  fromAt: Date | null;
  toAt: Date | null;
  opening: number;
  closing: number;
}): Span {
  return {
    ref: r.ref,
    fromDate: r.fromDate,
    toDate: r.toDate,
    fromAt: r.fromAt?.getTime() ?? null,
    toAt: r.toAt?.getTime() ?? null,
    opening: r.opening,
    closing: r.closing,
  };
}

/** A stored statement over some days, with how many lines are stored under it. */
export interface StatementOver {
  id: string;
  ref: string;
  documentId: string;
  fromDate: string;
  toDate: string;
  fromAt: Date | null;
  toAt: Date | null;
  opening: number;
  closing: number;
  fingerprint: string | null;
  linesInFile: number | null;
  rows: number;
}

/** Every statement of a bank account whose days meet `from` to `to`, with the lines stored under each. */
export async function statementsOver(
  db: Db | Tx,
  bankAccountId: string,
  from: string,
  to: string,
): Promise<StatementOver[]> {
  const s = financeBankStatements;
  const found = await db
    .select({
      id: s.id,
      ref: s.statementRef,
      documentId: s.documentId,
      fromDate: s.fromDate,
      toDate: s.toDate,
      fromAt: s.fromAt,
      toAt: s.toAt,
      opening: s.openingBalance,
      closing: s.closingBalance,
      fingerprint: s.fingerprint,
      linesInFile: s.linesInFile,
    })
    .from(s)
    .where(and(eq(s.bankAccountId, bankAccountId), lte(s.fromDate, to), gte(s.toDate, from)));
  if (found.length === 0) return [];
  const l = financeBankLines;
  const counted = await db
    .select({ statementId: l.statementId, rows: sql<number>`count(*)::int` })
    .from(l)
    .where(
      and(
        eq(l.bankAccountId, bankAccountId),
        inArray(
          l.statementId,
          found.map((f) => f.id),
        ),
      ),
    )
    .groupBy(l.statementId);
  const rows = new Map(counted.map((c) => [c.statementId, c.rows]));
  return found.map((f) => ({ ...f, rows: rows.get(f.id) ?? 0 }));
}

/**
 * What a statement's lines are decided against, as one hash: the other statements over its days (their figures, times
 * and how many lines are stored under each), apart from itself and the statements of its own file, which the preview
 * reads from the file. The preview keeps it with its answers; each chunk takes them only while it is still the same,
 * so a statement that came in between (or more lines of one) asks for the file to be read again.
 */
export function evidenceOf(over: readonly StatementOver[], own: { ref: string; documentId: string }): string {
  const weighed = over
    .filter((o) => o.ref !== own.ref && o.documentId !== own.documentId)
    .map((o) => [
      o.ref,
      o.fingerprint,
      o.fromDate,
      o.toDate,
      o.fromAt?.getTime() ?? null,
      o.toAt?.getTime() ?? null,
      o.opening,
      o.closing,
      o.rows,
    ])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash('sha256').update(JSON.stringify(weighed)).digest('hex');
}

/** The evidence of a statement with no other statement over its days. */
export const NO_EVIDENCE = evidenceOf([], { ref: '', documentId: '' });
