/**
 * Finance → To do, one at a time (`/finance/todo/review?admin=<id|staging>`; Whombat finance.md, “A calm To do”): a
 * focused walk through To do, one card at a time with big buttons, “{i} of about {n} · about {m} minutes left”, *Skip*
 * and *Back*, and a clear end (“All done for now”, with what is left for later). The order and the walk are the pure
 * rules of `@whombat/client/finance/review`: what is ready as one *Book all*, the cards that clear the most rows, what
 * the next VAT return needs, the rest oldest first. Every card answers with the list's own answers: a row's
 * (`todoAnswers.tsx`), a supplier's card, a “Which business?” group, the documents from before the books, a setup fact.
 * The lists are read again after each answer; a card answered elsewhere leaves the walk by itself.
 */
import {
  type ReviewEntry,
  type ReviewState,
  reviewEntries,
  reviewLater,
  reviewOrder,
  reviewProgress,
  reviewStart,
  reviewStep,
} from '@whombat/client/finance/review';
import type { FinanceAdministration, FinanceTodoItem } from '@whombat/core';
import { type ReactNode, useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { type FinanceFormat, useFinanceFormat } from './format';
import { ReviewResult } from './PeriodReadiness';
import { fin, TabLink } from './parts';
import { ReviewQuestion } from './ReviewQuestion';
import { bookAllCount } from './receiptModel';
import { type ReviewLists, useReviewLists } from './reviewLists';
import { SameSupplierOffer } from './SameSupplierOffer';
import { isSameWayAsk, SameWayOffer } from './SameWayOffer';
import type { FinanceSearch } from './search';
import calm from './TodoCalm.module.css';
import { bookIds, useBookAll } from './TodoTab';
import type { SameAsk } from './todoAnswers';
import type { TodoRow } from './todoModel';

export function TodoReview({
  burrow,
  admins,
  search,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
}) {
  const fmt = useFinanceFormat();
  const { t, tp } = fmt;
  const lists = useReviewLists(burrow, admins, search, fmt);
  const { loaded, items, counts, readyRows, followers, paymentGroups, guardsOn } = lists;
  // Each *Book all* is a round: rows that become ready after one make a card of their own.
  const [round, setRound] = useState(0);
  const bookAllKey = `book_all:${round}`;
  // Opening the list fixes which versions the owner saw. A new or changed draft, or a new
  // payment that would follow one, needs its own tick before joining that batch.
  const [picked, setPicked] = useState<ReadonlyMap<string, string> | null>(null);
  const [later, setLater] = useState<ReadonlySet<string>>(() => new Set());
  const bookRows = readyRows.filter((r) => bookIds([r]).length > 0 && !later.has(r.key));
  const versions = new Map(
    bookRows.map((r) => [
      r.key,
      JSON.stringify(
        r.actions.flatMap((a) => (a.kind === 'book' ? [[a.proposal, followers.get(a.proposal.id)]] : [])),
      ),
    ]),
  );
  const leftOut = new Set(
    bookRows.filter((r) => picked && picked.get(r.key) !== versions.get(r.key)).map((r) => r.key),
  );
  const unticked = bookRows.filter((r) => leftOut.has(r.key)).map((r) => r.key);
  const bookAll = useBookAll(
    burrow,
    bookRows.filter((r) => !leftOut.has(r.key)),
    followers,
    guardsOn,
    fmt,
  );
  const bookAllAll = bookAllCount(bookIds(bookRows), followers);
  const entries = reviewOrder(
    reviewEntries({
      items,
      bookAll: { keys: bookRows.map((r) => r.key), count: bookAllAll, key: bookAllKey },
      supplierCards: lists.supplierCards,
      businessGroups: lists.businessGroups,
      paymentGroups,
      receiptGroups: lists.receiptGroups,
      invoiceGroups: lists.invoiceGroups,
      beforeStart: lists.beforeStart,
      setup: lists.setup,
    }),
    lists.vatLines,
  );
  const byKey = new Map(entries.map((e) => [e.key, e] as const));
  const liveKeys = entries.map((e) => e.key);
  const live = liveKeys.join('\n');
  const [walk, setWalk] = useState<ReviewState | null>(null);
  // The offer after an answer (a supplier's other invoices, a party's other payments), shown before the next card.
  const [offer, setOffer] = useState<SameAsk | null>(null);
  const [bookAllStopped, setBookAllStopped] = useState<string | null>(null);
  // The walk starts once every section is read, and follows the lists as they are read again.
  useEffect(() => {
    if (!loaded) return;
    const keys = live ? live.split('\n') : [];
    setWalk((w) => (w ? reviewStep(w, { type: 'live', keys }) : reviewStart(keys)));
  }, [loaded, live]);
  // Load the next page of any section that still has one before treating the walk as finished.
  const loadError = Boolean(lists.error && (!walk || (walk.at === null && !offer && lists.hasMore)));
  const needsMore = Boolean(loaded && walk && walk.at === null && !offer && lists.hasMore && !lists.error);
  const nextSection = Object.values(lists.sections).find((s) => s.hasMore);
  useEffect(() => {
    if (needsMore && nextSection && !nextSection.busy) nextSection.more();
  }, [needsMore, nextSection]);
  const step = (event: Parameters<typeof reviewStep>[1]) => setWalk((w) => (w ? reviewStep(w, event) : w));
  // What the box counts that no read page holds yet. The box counts each payment group as one choice, and the walk
  // has the group's card already: it isn't counted twice.
  const unread = counts
    ? Math.max(0, counts.ready + counts.choice + counts.look - items.length - paymentGroups.length)
    : 0;
  const progress = walk ? reviewProgress(walk, byKey, unread) : null;
  const entry = walk?.at ? byKey.get(walk.at) : undefined;
  const selected = admins.find((a) => a.id === search.admin);
  const toList = (
    <TabLink
      tab="todo"
      search={{
        ...(search.admin ? { admin: search.admin } : {}),
        ...(search.needs ? { needs: search.needs } : {}),
      }}
      className={fin.linkish}
    >
      {t('fin.calm.review.toList')}
    </TabLink>
  );

  return (
    <div className={fin.body} data-finance-review="">
      <div className={calm.review}>
        {search.needs ? (
          <p className={fin.only}>{t('fin.todo.onlyNeeds', { period: fmt.period(search.needs) })}</p>
        ) : null}
        <div className={calm.reviewTop}>
          {progress && walk?.at ? (
            <div className={calm.progress} data-review-at={progress.at} data-review-about={progress.about}>
              <span className={calm.progressWords}>
                <b>{t('fin.calm.review.progress', { i: progress.at, n: progress.about })}</b>
                {' · '}
                {tp('fin.calm.review.minutes', progress.minutes)}
              </span>
              <div
                className={calm.bar}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={progress.about}
                aria-valuenow={progress.at - 1}
                aria-label={t('fin.calm.review.progress', { i: progress.at, n: progress.about })}
              >
                <span
                  style={{ width: `${Math.round(((progress.at - 1) / Math.max(1, progress.about)) * 100)}%` }}
                />
              </div>
            </div>
          ) : (
            <span />
          )}
          {/* The end has its own way back. */}
          {walk && walk.at === null && !needsMore && !loadError ? null : toList}
        </div>
        {loadError ? (
          <section className={calm.reviewCard} role="alert" data-review-error="">
            <p className={calm.reviewLine}>{t('fin.loadFailed')}</p>
            <div className={calm.reviewFoot}>
              <button type="button" className={fin.btn} data-review-retry="" onClick={lists.retry}>
                {t('common.tryAgain' as never)}
              </button>
            </div>
          </section>
        ) : !walk || needsMore ? (
          <section className={calm.reviewCard} aria-busy="true">
            <p className={calm.reviewLine}>{t('fin.calm.review.loading')}</p>
          </section>
        ) : offer ? (
          <section className={calm.reviewCard} data-review-offer="">
            {isSameWayAsk(offer) ? (
              <SameWayOffer burrow={burrow} ask={offer} fmt={fmt} onClose={() => setOffer(null)} />
            ) : (
              <SameSupplierOffer
                burrow={burrow}
                ask={offer}
                look="card"
                fmt={fmt}
                onClose={() => setOffer(null)}
              />
            )}
          </section>
        ) : walk.at === null || !entry ? (
          <ReviewDone
            result={
              search.needs && selected ? (
                <ReviewResult burrow={burrow} admin={selected} period={search.needs} fmt={fmt} />
              ) : null
            }
            walk={walk}
            items={items}
            counts={counts}
            onAgain={() => step({ type: 'again' })}
            toList={toList}
            fmt={fmt}
          />
        ) : (
          <>
            <ReviewCard
              key={entry.key}
              burrow={burrow}
              entry={entry}
              admins={admins}
              search={search}
              lists={lists}
              bookAll={{
                rows: bookRows,
                followers,
                leftOut,
                inspect: () => setPicked((existing) => existing ?? versions),
                all: bookAllAll,
                total: bookAll.total,
                busy: bookAll.busy,
                stopped: bookAllStopped,
              }}
              onLeaveOut={(key) =>
                setPicked((was) => {
                  const next = new Map(was ?? versions);
                  if (leftOut.has(key)) next.set(key, versions.get(key) ?? '');
                  else next.delete(key);
                  return next;
                })
              }
              onBookAll={() => {
                setBookAllStopped(null);
                const kept = unticked;
                void bookAll
                  .run(() => {})
                  .then((out) => {
                    setBookAllStopped(out.stopped);
                    if (out.stopped) return;
                    // The card may have gone already while it booked (the lists read again): then the walk moved on.
                    setWalk((w) => (w?.at === bookAllKey ? reviewStep(w, { type: 'answered' }) : w));
                    if (kept.length > 0) {
                      step({ type: 'later', keys: kept });
                      setLater((was) => new Set([...was, ...kept]));
                    }
                    setPicked(null);
                    setRound((r) => r + 1);
                  });
              }}
              guardsOn={guardsOn}
              onAnswered={(ask) => {
                if (ask && !search.needs) setOffer(ask);
                step({ type: 'answered' });
              }}
              fmt={fmt}
            />
            <div className={calm.reviewFoot}>
              <button
                type="button"
                className={fin.btn}
                disabled={walk.skipped.length === 0}
                data-review-back=""
                onClick={() => step({ type: 'back' })}
              >
                {t('fin.calm.review.back')}
              </button>
              <button
                type="button"
                className={fin.btn}
                data-review-skip=""
                onClick={() => step({ type: 'skip' })}
              >
                {t('fin.calm.review.skip')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** One card of the walk: *Book all*, else the question as its kind draws it. */
function ReviewCard({
  burrow,
  entry,
  admins,
  search,
  lists,
  bookAll,
  onLeaveOut,
  onBookAll,
  guardsOn,
  onAnswered,
  fmt,
}: {
  burrow: string;
  entry: ReviewEntry;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  lists: ReviewLists;
  bookAll: BookAllCard;
  /** Ticks or unticks one row of *Book all*. */
  onLeaveOut: (rowKey: string) => void;
  onBookAll: () => void;
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  fmt: FinanceFormat;
}) {
  if (entry.kind !== 'book_all') {
    const target = lists.questionTarget(entry.key);
    return target ? (
      <ReviewQuestion
        burrow={burrow}
        target={target}
        admins={admins}
        search={search}
        guardsOn={guardsOn}
        onAnswered={onAnswered}
        fmt={fmt}
      />
    ) : null;
  }
  return <BookAllReview card={bookAll} onLeaveOut={onLeaveOut} onBookAll={onBookAll} fmt={fmt} />;
}

/** What the *Book all* card shows: its rows, the payments that follow each draft, and the ones left out. */
interface BookAllCard {
  rows: readonly TodoRow[];
  followers: ReadonlyMap<string, readonly unknown[]> | undefined;
  leftOut: ReadonlySet<string>;
  inspect: () => void;
  /** Bookings of every row, its payments included. */
  all: number;
  /** Bookings of the ticked rows. */
  total: number;
  busy: boolean;
  stopped: string | null;
}

/** The rows that fit the card before it is opened. */
const BOOK_ALL_SHORT = 5;

/**
 * *Book all* as one card: one press books them all; opened in place, every row shows with its line and a tick, so the
 * owner can look at one and leave it out (its payments stay with it) and book the rest.
 */
function BookAllReview({
  card,
  onLeaveOut,
  onBookAll,
  fmt,
}: {
  card: BookAllCard;
  onLeaveOut: (rowKey: string) => void;
  onBookAll: () => void;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const [open, setOpen] = useState(false);
  const { rows, leftOut } = card;
  const shown = open ? rows : rows.slice(0, BOOK_ALL_SHORT);
  const ticked = rows.filter((r) => !leftOut.has(r.key)).length;
  const payments = (r: TodoRow) =>
    bookIds([r]).reduce((n, id) => n + (card.followers?.get(id)?.length ?? 0), 0);
  return (
    <section className={calm.reviewCard} data-review-card="book_all">
      <span className={calm.eyebrow}>{t('fin.todo.ready')}</span>
      <h2 className={calm.reviewTitle}>{tp('fin.calm.review.bookAll', card.all)}</h2>
      <p className={calm.reviewLine}>
        {t(ticked < rows.length ? 'fin.calm.review.bookSelectedLine' : 'fin.calm.review.bookAllLine')}
      </p>
      <ul className={calm.reviewList}>
        {shown.map((r) => {
          const amount = r.amount ? <span>{fmt.money(r.amount.cents, r.amount.currency)}</span> : null;
          if (!open)
            return (
              <li key={r.key} data-book-row={r.key}>
                <span>{r.title}</span>
                {amount}
              </li>
            );
          const n = payments(r);
          return (
            <li key={r.key} data-book-row={r.key} data-left-out={leftOut.has(r.key) || undefined}>
              <label className={calm.bookTick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(r.key)}
                  disabled={card.busy}
                  onChange={() => onLeaveOut(r.key)}
                />
                <span className={calm.bookRowText}>
                  <span>{r.title}</span>
                  {r.line ? <small>{r.line}</small> : null}
                  {n > 0 ? <small>{tp('fin.calm.review.withPayments', n)}</small> : null}
                </span>
              </label>
              {amount}
            </li>
          );
        })}
      </ul>
      <div className={calm.bookFoot}>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-book-all-open=""
          onClick={() => {
            card.inspect();
            setOpen((o) => !o);
          }}
        >
          {open
            ? t('fin.pr.close')
            : rows.length > BOOK_ALL_SHORT
              ? tp('fin.calm.review.andMore', rows.length - BOOK_ALL_SHORT)
              : t('fin.pr.pick')}
        </button>
        {leftOut.size > 0 && ticked < rows.length ? (
          <span className={calm.bookTicked} data-book-all-ticked={ticked}>
            {t('fin.pr.ticked', { n: ticked, total: rows.length })}
          </span>
        ) : null}
      </div>
      {card.stopped ? (
        <p className={fin.rowError} role="alert" data-book-all-stopped="">
          {card.stopped}
        </p>
      ) : ticked === 0 ? (
        <p className={fin.rowError} role="status">
          {t('fin.calm.review.noneTicked')}
        </p>
      ) : null}
      <div className={calm.reviewActs}>
        <button
          type="button"
          className={cx(fin.btn, fin.primary, calm.bigBtn)}
          disabled={card.busy || ticked === 0}
          data-book-all={card.total}
          onClick={onBookAll}
        >
          {ticked < rows.length
            ? t('fin.calm.review.bookSome', { n: card.total })
            : t('fin.todo.bookAll', { n: card.total })}
        </button>
      </div>
    </section>
  );
}

/** The end of the walk: all done for now, and what is left for later. */
function ReviewDone({
  result,
  walk,
  items,
  counts,
  onAgain,
  toList,
  fmt,
}: {
  walk: ReviewState;
  items: readonly FinanceTodoItem[];
  counts: { reading: number } | null;
  onAgain: () => void;
  result: ReactNode;
  toList: ReactNode;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const later = reviewLater(walk, items, counts);
  const lines = [
    later.skipped > 0 ? tp('fin.calm.review.skipped', later.skipped) : null,
    later.unpaid > 0 ? tp('fin.calm.review.unpaid', later.unpaid) : null,
    later.arriving > 0 ? tp('fin.calm.review.arriving', later.arriving) : null,
    later.reading > 0 ? `${tp('fin.ov.reading', later.reading)}.` : null,
  ].filter((l): l is string => l !== null);
  return (
    <section className={cx(calm.reviewCard, calm.done)} data-review-done="" role="status">
      {result ?? <h2>{t('fin.calm.review.done')}</h2>}
      {!result && later.skipped === 0 ? (
        <p className={calm.reviewLine}>{t('fin.calm.review.doneLine')}</p>
      ) : null}
      {lines.length > 0 ? (
        <>
          <span className={calm.eyebrow}>{t('fin.calm.review.later')}</span>
          <ul>
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className={calm.reviewFoot}>
        {later.skipped > 0 ? (
          <button type="button" className={cx(fin.btn, fin.primary)} data-review-again="" onClick={onAgain}>
            {t('fin.calm.review.again')}
          </button>
        ) : null}
        {toList}
      </div>
    </section>
  );
}
