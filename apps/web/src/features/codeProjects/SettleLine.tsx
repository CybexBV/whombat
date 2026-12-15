/**
 * The settle line (Whombat docs/decisions/projects-place.md): how many threads the assistant settled today by itself,
 * with What it did (its settles, messages and hand-overs), then the quiet threads it couldn't prove finished, each with
 * why, for the person to settle with one press. While it only lists the person's own threads, it says so.
 */
import { useSettleThreads } from '@whombat/client/react';
import {
  type CodeDustyDid,
  type CodeQuietThread,
  type CodeSettleLine,
  PROJECT_THREAD_INTENTS,
  type ProjectThreadIntent,
} from '@whombat/core';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useNow } from '../messaging/useRoom';
import { countWord, type DidRow, didRows, whenOf } from './model';
import place from './Place.module.css';
import { type PlaceWords, pressFailed, usePlaceWords } from './parts';
import styles from './SettleLine.module.css';

export function SettleLine({
  burrow,
  settle,
  timeZone,
}: {
  burrow: string;
  settle: CodeSettleLine;
  timeZone: string;
}) {
  const w = usePlaceWords(burrow);
  const { t, tp, tx, locale } = w;
  const toast = useToast();
  const now = useNow(60_000);
  const [logOpen, setLogOpen] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const logId = useId();
  const quietId = useId();
  const settleThreads = useSettleThreads(burrow);
  const [pressed, setPressed] = useState<string | null>(null);
  const quiet = settle.quiet;
  const word = (n: number) => countWord(t('cp.numbers'), n);
  const rows = didRows(settle);

  const settleOne = (thread: CodeQuietThread) => {
    setPressed(thread.threadId);
    settleThreads
      .mutateAsync({ threads: [{ threadId: thread.threadId, codeProjectId: thread.codeProjectId }] })
      .then(
        (r) => {
          if (r.settled.length) toast.show(tp('cp.settle.done', r.settled.length, { n: r.settled.length }));
          for (const no of r.refused)
            toast.show(t('cp.settle.refused', { title: thread.title, why: no.why }));
        },
        (err: unknown) => toast.show(pressFailed(err, t('cp.failed'))),
      )
      .finally(() => setPressed(null));
  };

  return (
    <div className={styles.hk} data-settle-line="">
      <p className={styles.line}>
        {settle.today > 0
          ? tx('cp.settle.line', { count: <b>{tp('cp.settle.count', settle.today, { n: settle.today })}</b> })
          : t('cp.settle.none')}{' '}
        <button
          type="button"
          className={cx(place.link, place.linkButton)}
          aria-expanded={logOpen}
          aria-controls={logOpen ? logId : undefined}
          onClick={() => setLogOpen(!logOpen)}
        >
          {logOpen ? t('cp.settle.hide') : t('cp.settle.log')}
        </button>
      </p>
      {logOpen ? (
        rows.length ? (
          <ul className={styles.log} id={logId}>
            {rows.map((row) => (
              <li
                key={`${row.kind}:${row.kind === 'did' ? row.entry.kind : ''}:${row.entry.threadId}:${row.entry.at}`}
              >
                <span className={styles.t}>{whenOf(row.entry.at, timeZone, locale, now)}</span>
                <span>{rowWords(row, w)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className={cx(styles.line, styles.empty)} id={logId}>
            {t('cp.settle.logEmpty')}
          </p>
        )
      ) : null}
      {quiet.length ? (
        <p className={cx(styles.line, styles.quietLine)}>
          {settle.listOnly
            ? tp('cp.settle.quietListed', quiet.length, { countWord: word(quiet.length) })
            : tp('cp.settle.quiet', quiet.length, { countWord: word(quiet.length) })}{' '}
          <button
            type="button"
            className={cx(place.link, place.linkButton)}
            aria-expanded={quietOpen}
            aria-controls={quietOpen ? quietId : undefined}
            onClick={() => setQuietOpen(!quietOpen)}
          >
            {quietOpen ? t('cp.settle.hide') : t('cp.settle.open')}
          </button>
        </p>
      ) : null}
      {quiet.length && quietOpen ? (
        <div id={quietId}>
          {settle.listOnly ? (
            <p className={cx(styles.line, styles.listOnly)}>{t('cp.settle.listOnly')}</p>
          ) : null}
          <ul className={styles.quiet}>
            {quiet.map((q) => (
              <li key={q.threadId} data-quiet-thread={q.threadId}>
                <div className={styles.body}>
                  <div className={styles.name}>
                    {q.url ? (
                      <a href={q.url} target="_blank" rel="noreferrer" className={styles.nameLink}>
                        {q.title}
                      </a>
                    ) : (
                      q.title
                    )}
                  </div>
                  <div className={styles.why}>
                    {t(`cp.quiet.${q.reason}`)} ·{' '}
                    {t('cp.settle.since', { time: whenOf(q.quietSince, timeZone, locale, now) })}
                  </div>
                </div>
                <Button
                  size="sm"
                  className={place.small}
                  aria-label={t('cp.settle.pick', { title: q.title })}
                  disabled={pressed === q.threadId}
                  onClick={() => settleOne(q)}
                >
                  {t('cp.settle.one')}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

const INTENTS: readonly string[] = PROJECT_THREAD_INTENTS;
const knownIntent = (intent: string): intent is ProjectThreadIntent => INTENTS.includes(intent);

/** A row of What Dusty did, in words. */
function rowWords(row: DidRow, { t }: PlaceWords): string {
  if (row.kind === 'settled') return t(`cp.log.${row.entry.why}`, { title: row.entry.title });
  const e: CodeDustyDid = row.entry;
  const title = e.title;
  switch (e.kind) {
    case 'settled':
      return t(`cp.log.${e.why}`, { title });
    case 'sent':
      return knownIntent(e.intent)
        ? t(`cp.did.sent.${e.intent}`, { title })
        : t('cp.did.sent.other', { title });
    case 'handed':
      return t(`cp.did.handed.${e.how}`, { title });
    case 'taken_back':
      return t('cp.did.takenBack', { title });
  }
}
