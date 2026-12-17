/**
 * Migrate from Home Assistant outside its own pages (Home API 2.23; `docs/design-handoff/home-migrate/`): the card on
 * Rooms in each state, the line under the rooms while Home only reads, and the row in the Home box's Settings. Kept
 * apart from the move's pages, so Rooms and Settings don't load them.
 */

import { Link } from '@tanstack/react-router';
import { BrandMark } from '@whombat/brand/react';
import {
  type HomeOverview,
  homeBoxName,
  homeMoveCardView,
  homeMoveConnectView,
  homeMoveMayRun,
  homeMoveReadsNote,
  homeMoveSettingsRow,
  homeMoveSourcesNote,
  homeMoveSpoken,
  homeMoveWords,
} from '@whombat/client/home-box-app';
import { useHomeHaCandidates, useHomeMigration, useHomePeople } from '@whombat/client/home-box-app/react';
import { Check, Eye, TriangleAlert, X } from 'lucide-react';
import { useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import sec from '../homeBox/HomeSection.module.css';
import { ShadowLine } from '../homeBox/homeParts';
import type { HomeBoxHere } from './context';
import p from './HomeMigrateParts.module.css';

/** Where this device remembers that the person closed the card after Take over, per Home box. */
const closedKey = (box: string) => `whombat.homeMove.doneClosed.${box}`;

function closedAt(box: string): string | null {
  try {
    return globalThis.localStorage?.getItem(closedKey(box)) ?? null;
  } catch {
    return null;
  }
}

/** The move's card at the top of Rooms. */
export function HomeMigrateCard({
  here,
  overview,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
}) {
  const { tag } = useWebI18n();
  const spoken = homeMoveSpoken(here.version);
  const card = overview?.migration ?? null;
  const runs = homeMoveMayRun(here.role) && spoken;
  const migration = useHomeMigration(here.app, runs && !!card);
  const people = useHomePeople(here.app, spoken && !!card && card.state !== 'not_started');
  const owner = people.data?.people.find((x) => x.role === 'owner')?.name ?? null;
  // Before the move starts, the card shows only while a Whombat of the person's reaches a Home Assistant that works.
  const starting = runs && card?.state === 'not_started';
  const hub = here.hub;
  const whombats = useSyncExternalStore(hub.subscribe, hub.haWhombats, hub.haWhombats);
  const candidates = useHomeHaCandidates(starting ? whombats : [], starting);
  const reaches = starting
    ? (homeMoveConnectView(candidates.answers, homeBoxName(here.entry), { locale: tag }).rows.find(
        (r) => r.state === 'works',
      )?.whombat ?? null)
    : null;
  const [closed, setClosed] = useState(() => closedAt(here.box));
  if (!spoken || !card) return null;
  const mig = migration.data ?? null;
  const view = homeMoveCardView(
    { card, migration: mig, role: here.role, home: homeBoxName(here.entry), owner, reaches },
    { locale: tag },
  );
  if (!view) return null;
  if (view.closable && closed && closed === (mig?.done ?? card.state)) return null;
  const close = () => {
    const at = mig?.done ?? card.state;
    try {
      globalThis.localStorage?.setItem(closedKey(here.box), at);
    } catch {
      // Without storage the card closes for now and comes back next time.
    }
    setClosed(at);
  };
  const icon =
    view.icon === 'ha' ? (
      <BrandMark mark="homeassistant" size={18} />
    ) : (
      <Icon icon={view.icon === 'eye' ? Eye : view.icon === 'check' ? Check : TriangleAlert} size={18} />
    );
  return (
    <section className={cx(sec.card, p.mig)} role="status" data-home-migrate-card={view.kind}>
      <span
        className={cx(p.ic, view.tone === 'ok' && p.ok, view.tone === 'warn' && p.warn)}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className={p.tx}>
        <b>{view.title}</b>
        {view.line ? <small>{view.line}</small> : null}
        {view.bars ? (
          <div className={p.bar} aria-hidden="true" data-home-migrate-bars="">
            {view.bars.map((b, i) => (
              <i
                // biome-ignore lint/suspicious/noArrayIndexKey: one bar per step of Take over, in order
                key={i}
                className={cx(b === 'done' && p.d, b === 'look' && p.l, b === 'busy' && p.b)}
              />
            ))}
          </div>
        ) : null}
      </div>
      {view.button ? (
        <Link
          to={`${here.base}/migrate` as never}
          className={cx(p.btn, view.button.primary && p.pri)}
          data-home-migrate-card-open=""
        >
          {view.button.label}
        </Link>
      ) : null}
      {view.closable ? (
        <button
          type="button"
          className={p.x}
          aria-label={homeMoveWords(tag).close}
          onClick={close}
          data-home-migrate-card-close=""
        >
          <Icon icon={X} size={16} />
        </button>
      ) : null}
    </section>
  );
}

/** The line under the rooms while Home only reads: nothing goes to the devices until Take over. */
export function HomeMigrateReadsLine({
  here,
  overview,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
}) {
  const { tag } = useWebI18n();
  const state = overview?.migration?.state ?? null;
  const spoken = homeMoveSpoken(here.version);
  const people = useHomePeople(here.app, spoken && state === 'shadow' && here.role !== 'owner');
  const owner = people.data?.people.find((x) => x.role === 'owner')?.name ?? null;
  const text = spoken ? homeMoveReadsNote(state, here.role, owner, { locale: tag }) : null;
  return text ? <ShadowLine text={text} icon={Eye} /> : null;
}

/**
 * Settings' “What it reads” on a Home box at 2.23: whether the move speaks there (then the Home box switches unless
 * Home only reads until Take over), and the line for that.
 */
export function useHomeMoveSourcesNote(here: HomeBoxHere): { spoken: boolean; note: string | null } {
  const { tag } = useWebI18n();
  const spoken = homeMoveSpoken(here.version);
  const can = homeMoveMayRun(here.role) && here.state.phase === 'open';
  const migration = useHomeMigration(here.app, can && spoken);
  return { spoken, note: spoken ? homeMoveSourcesNote(migration.data?.state, { locale: tag }) : null };
}

/** Settings' row for owners and admins: where the move stands, and the way back into it. */
export function HomeMigrateSettingsRows({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const spoken = homeMoveSpoken(here.version);
  const can = homeMoveMayRun(here.role) && here.state.phase === 'open';
  const migration = useHomeMigration(here.app, can && spoken);
  if (!can || (spoken && !migration.data)) return null;
  const row = homeMoveSettingsRow(migration.data, here.role, homeBoxName(here.entry), spoken, {
    locale: tag,
  });
  if (!row) return null;
  return (
    <div className={cx(hb.row, row.button && hb.rowWithAction)} data-home-box-row="migrate">
      <dt className={hb.rowLabel}>{row.title}</dt>
      <dd className={hb.rowText}>
        {row.strong ? <b className={hb.rowLead}>{row.text}</b> : row.text}
        {row.note ? <small className={hb.rowSmall}>{row.note}</small> : null}
      </dd>
      {row.button ? (
        <div className={p.rowAct}>
          <Link
            to={`${here.base}/migrate` as never}
            className={cx(p.btn, p.sm, row.button.primary && p.pri)}
            data-home-migrate-row={migration.data?.state ?? 'old'}
          >
            {row.button.label}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
