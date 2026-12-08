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
import { fin, TabLink } from './parts';
import { ReviewQuestion } from './ReviewQuestion';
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
  const bookAll = useBookAll(burrow, readyRows, followers, guardsOn, fmt);
  const entries = reviewOrder(
    reviewEntries({
      items,
      bookAll: {
        keys: readyRows.filter((r) => bookIds([r]).length > 0).map((r) => r.key),
        count: bookAll.total,
        key: `book_all:${round}`,
      },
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
  const toList = (
    <TabLink tab="todo" search={search.admin ? { admin: search.admin } : {}} className={fin.linkish}>
      {t('fin.calm.review.toList')}
    </TabLink>
  );

  return (
    <div className={fin.body} data-finance-review="">
      <div className={calm.review}>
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
              readyRows={readyRows}
              bookAllTotal={bookAll.total}
              bookAllBusy={bookAll.busy}
              bookAllStopped={bookAllStopped}
              onBookAll={() => {
                setBookAllStopped(null);
                void bookAll
                  .run(() => {})
                  .then((out) => {
                    setBookAllStopped(out.stopped);
                    if (!out.stopped) {
                      step({ type: 'answered' });
                      setRound((r) => r + 1);
                    }
                  });
              }}
              guardsOn={guardsOn}
              onAnswered={(ask) => {
                if (ask) setOffer(ask);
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
  readyRows,
  bookAllTotal,
  bookAllBusy,
  bookAllStopped,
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
  readyRows: readonly TodoRow[];
  bookAllTotal: number;
  bookAllBusy: boolean;
  bookAllStopped: string | null;
  onBookAll: () => void;
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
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
  const books = readyRows.filter((r) => bookIds([r]).length > 0);
  return (
    <section className={calm.reviewCard} data-review-card="book_all">
      <span className={calm.eyebrow}>{t('fin.todo.ready')}</span>
      <h2 className={calm.reviewTitle}>{tp('fin.calm.review.bookAll', bookAllTotal)}</h2>
      <p className={calm.reviewLine}>{t('fin.calm.review.bookAllLine')}</p>
      <ul className={calm.reviewList}>
        {books.slice(0, 5).map((r) => (
          <li key={r.key}>
            <span>{r.title}</span>
            {r.amount ? <span>{fmt.money(r.amount.cents, r.amount.currency)}</span> : null}
          </li>
        ))}
        {books.length > 5 ? (
          <li>
            <span>{tp('fin.calm.review.andMore', books.length - 5)}</span>
          </li>
        ) : null}
      </ul>
      {bookAllStopped ? (
        <p className={fin.rowError} role="alert" data-book-all-stopped="">
          {bookAllStopped}
        </p>
      ) : null}
      <div className={calm.reviewActs}>
        <button
          type="button"
          className={cx(fin.btn, fin.primary, calm.bigBtn)}
          disabled={bookAllBusy}
          data-book-all={bookAllTotal}
          onClick={onBookAll}
        >
          {t('fin.todo.bookAll', { n: bookAllTotal })}
        </button>
      </div>
    </section>
  );
}

/** The end of the walk: all done for now, and what is left for later. */
function ReviewDone({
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
      <h2>{t('fin.calm.review.done')}</h2>
      {later.skipped === 0 ? <p className={calm.reviewLine}>{t('fin.calm.review.doneLine')}</p> : null}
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
