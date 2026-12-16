/**
 * What shipped on a project (Whombat docs/decisions/projects-place.md), by day, newest first: where each change stands
 * in everyday words, its changes and a place to try it when there is one, and Report a problem, which starts a message
 * about it in the project chat. The newest few show; the rest a press away.
 */
import type { ProjectShipment } from '@whombat/core';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useNow } from '../messaging/useRoom';
import s from './Board.module.css';
import { shippedByDay } from './boardModel';
import { clockOf, dayIn, whenOf } from './model';
import place from './Place.module.css';
import { type PlaceWords, SectionHead } from './parts';

/** How many changes show before Show all. */
const FIRST = 5;

const DAY_NAMES = new Map<string, Intl.DateTimeFormat>();

/** “Monday 14 December” in the page's language. */
function dayName(day: string, locale: string): string {
  let f = DAY_NAMES.get(locale);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
    DAY_NAMES.set(locale, f);
  }
  return f.format(Date.parse(`${day}T12:00:00Z`));
}

export function ShippingHistory({
  history,
  words,
  timeZone,
  onReport,
}: {
  history: readonly ProjectShipment[];
  words: PlaceWords;
  timeZone: string;
  /** Report a problem: words about it in the project chat's box. */
  onReport: (text: string) => void;
}) {
  const { t, locale } = words;
  const now = useNow(60_000);
  const [all, setAll] = useState(false);
  if (!history.length) return null;
  const days = shippedByDay(history, timeZone);
  const today = dayIn(now, timeZone);
  // Subtract a calendar day even when the local clock changed overnight.
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  let left = all ? Number.POSITIVE_INFINITY : FIRST;
  const shown = days.flatMap((d) => {
    if (left <= 0) return [];
    const items = d.items.slice(0, left);
    left -= items.length;
    return [{ ...d, items }];
  });

  return (
    <section aria-labelledby="cp-shipped" data-shipped="">
      <SectionHead id="cp-shipped">{t('cp.ship.title')}</SectionHead>
      {shown.map((d) => (
        <div key={d.day}>
          <h3 className={s.day}>
            {d.day === today
              ? t('cp.ship.today')
              : d.day === yesterday
                ? t('cp.ship.yesterday')
                : dayName(d.day, locale)}
          </h3>
          <ul className={s.ship}>
            {d.items.map((item) => (
              <li key={`${item.at}:${item.title}`} data-stage={item.stage}>
                <span className={s.ok} aria-hidden="true">
                  ✓
                </span>
                <span className={s.shipTitle}>
                  {item.title}{' '}
                  <span className={s.shipStage}>
                    {`· ${t(`cp.ship.${item.stage}`, {
                      time:
                        d.day === today ? clockOf(item.at, timeZone) : whenOf(item.at, timeZone, locale, now),
                    })}`}
                  </span>
                </span>
                <span className={s.shipActs}>
                  {item.url ? (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className={place.link}
                      aria-label={t('cp.ship.viewSpoken', { title: item.title })}
                    >
                      {t('cp.ship.view')}
                    </a>
                  ) : null}
                  {item.tryUrl ? (
                    <a
                      href={item.tryUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={place.link}
                      aria-label={t('cp.ship.trySpoken', { title: item.title })}
                    >
                      {t('cp.ship.try')}
                    </a>
                  ) : null}
                  <button
                    type="button"
                    className={cx(place.link, place.linkButton)}
                    aria-label={t('cp.ship.reportSpoken', { title: item.title })}
                    onClick={() => onReport(t('cp.ship.reportDraft', { title: item.title }))}
                  >
                    {t('cp.ship.report')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {history.length > FIRST ? (
        <p className={s.showAll}>
          <button
            type="button"
            className={cx(place.link, place.linkButton)}
            aria-expanded={all}
            onClick={() => setAll(!all)}
          >
            {all ? t('cp.ship.showLess') : t('cp.ship.showAll', { n: history.length })}
          </button>
        </p>
      ) : null}
    </section>
  );
}
