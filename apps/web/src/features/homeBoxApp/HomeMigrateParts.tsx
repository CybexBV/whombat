/**
 * The move from Home Assistant outside its own page (docs/decisions/home.md): its card on Home's Rooms, the line under
 * Home's rooms while Home listens, Settings' Home Assistant and Migrate rows, and Add a box's line when a Whombat of the
 * person's reaches a Home Assistant. Kept apart from the wizard, so Home and Settings don't load it.
 *
 * The move starts by itself once: on the first open of a Home box after an owner or admin paired it in this browser,
 * when one of their Whombats reaches a Home Assistant that works. Add a box marks the Home box; Home reads the mark
 * once and goes on to the move, or forgets the mark when nothing is offered.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  type HomeMigrateSplit,
  type HomeOverview,
  type HomeRole,
  homeBoxName,
  homeMigrateCardView,
  homeMigrateHaRow,
  homeMigrateJoinedLine,
  homeMigrateMayRun,
  homeMigratePickView,
  homeMigrateSettingsRow,
  homeMigrateShadowNote,
  homeMigrateWords,
  homeMigrationSpoken,
} from '@whombat/client/home-box-app';
import {
  type HomeMigrateWhombat,
  useHomeAssistantConnection,
  useHomeHaCandidates,
  useHomeMigration,
} from '@whombat/client/home-box-app/react';
import { ArrowLeftRight, Check, Ear, Info } from 'lucide-react';
import { useEffect, useId, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import sec from '../homeBox/HomeSection.module.css';
import { ShadowLine } from '../homeBox/homeParts';
import { type HomeBoxHere, useHomeBoxEntries } from './context';
import p from './HomeMigrateParts.module.css';
import type { HomeBoxHub } from './hub';

/** The person's Whombats that answer the move's own calls, of those given (those linking the Home box). */
export function useMigrateWhombats(
  hub: HomeBoxHub,
  via: readonly { device: string; name: string }[],
): HomeMigrateWhombat[] {
  return useMemo(
    () =>
      via.flatMap((v) => {
        const api = hub.haApi(v.device);
        return api ? [{ device: v.device, name: v.name, api }] : [];
      }),
    [hub, via],
  );
}

/**
 * The name of a Whombat of the person's that reaches a Home Assistant that works; null when none does; undefined while
 * they are still asked, or when `enabled` is false.
 */
export function useHomeMigrateOffer(
  hub: HomeBoxHub,
  via: readonly { device: string; name: string }[],
  home: string,
  enabled: boolean,
): string | null | undefined {
  const { tag } = useWebI18n();
  const whombats = useMigrateWhombats(hub, via);
  const { answers, testing } = useHomeHaCandidates(whombats, enabled);
  if (!enabled) return undefined;
  const row = homeMigratePickView(answers, home, { locale: tag }).rows.find((r) => r.state === 'works');
  if (row) return row.via.find((v) => v.works)?.whombat ?? row.via[0]?.whombat ?? null;
  return testing ? undefined : null;
}

const firstOpenKey = (box: string) => `whombat:home-migrate-first-open:${box}`;

/** Add a box: this browser just paired the Home box as an owner or admin, so its first open may start the move. */
export function markHomeMigrateFirstOpen(box: string): void {
  try {
    window.localStorage.setItem(firstOpenKey(box), new Date().toISOString());
  } catch {
    // No storage here: the card on Home still offers the move.
  }
}

function takeFirstOpen(box: string): boolean {
  try {
    const marked = window.localStorage.getItem(firstOpenKey(box)) !== null;
    if (marked) window.localStorage.removeItem(firstOpenKey(box));
    return marked;
  } catch {
    return false;
  }
}

function hasFirstOpen(box: string): boolean {
  try {
    return window.localStorage.getItem(firstOpenKey(box)) !== null;
  } catch {
    return false;
  }
}

/** The move's card at the top of Home's Rooms, and the first open's start. */
export function HomeMigrateCard({
  here,
  overview,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
}) {
  const { tag } = useWebI18n();
  const navigate = useNavigate();
  const card = overview?.migration ?? null;
  const can = homeMigrateMayRun(here.role) && homeMigrationSpoken(here.version);
  const notStarted = card?.state === 'not_started';
  const home = homeBoxName(here.entry);
  const offer = useHomeMigrateOffer(here.hub, here.entry.via, home, can && notStarted);
  // Today's score is in the move itself, which only owners and admins read.
  const migration = useHomeMigration(here.app, can && card?.state === 'shadow');
  const view = card
    ? homeMigrateCardView(card, {
        locale: tag,
        role: here.role,
        offer: offer ?? undefined,
        matched: migration.data?.shadow?.today?.matched ?? null,
      })
    : null;
  const box = here.box;
  const base = here.base;

  // The first open after pairing goes on to the move when a Home Assistant that works is offered, once.
  useEffect(() => {
    if (!card || !hasFirstOpen(box)) return;
    if (!can || !notStarted || offer === null) {
      takeFirstOpen(box);
      return;
    }
    if (offer === undefined) return;
    if (takeFirstOpen(box)) void navigate({ to: `${base}/migrate` as never, replace: true });
  }, [card, can, notStarted, offer, box, base, navigate]);

  if (!view) return null;
  const to = `${base}/migrate`;
  const icon = view.icon === 'ear' ? Ear : view.icon === 'check' ? Check : ArrowLeftRight;
  return (
    <section className={cx(sec.card, p.mig)} role="status" data-home-migrate-card={view.kind}>
      <span className={cx(p.ic, view.kind === 'ready' && p.icOk)} aria-hidden="true">
        <Icon icon={icon} size={18} />
      </span>
      <div className={p.tx}>
        <b>{view.title}</b>
        <small>{view.line}</small>
        {view.dots ? (
          <div className={p.dots} aria-hidden="true">
            {Array.from({ length: view.dots.of }, (_, i) => (
              <i
                // biome-ignore lint/suspicious/noArrayIndexKey: seven dots, one per day, never reordered
                key={i}
                className={cx(
                  i < (view.dots?.good ?? 0) && p.dotGood,
                  i === view.dots?.good && view.dots.today && p.dotToday,
                )}
              />
            ))}
          </div>
        ) : null}
      </div>
      {view.action ? (
        <Link
          to={to as never}
          search={(view.kind === 'ready' ? { take: true } : {}) as never}
          className={cx(p.btn, view.primary && p.pri)}
          data-home-migrate-card-open=""
        >
          {view.action}
        </Link>
      ) : null}
    </section>
  );
}

/** The line under Home's rooms while Home listens: it only watches. */
export function HomeMigrateShadowLine({ overview }: { overview: HomeOverview | undefined }) {
  const { tag } = useWebI18n();
  const text = homeMigrateShadowNote(overview?.migration, { locale: tag });
  return text ? <ShadowLine text={text} icon={Info} /> : null;
}

function Split({ s }: { s: HomeMigrateSplit }) {
  return (
    <>
      {s.before}
      {s.hole ? <span className={p.mono}>{s.hole}</span> : null}
      {s.after}
    </>
  );
}

/**
 * Settings' two rows for owners and admins: the Home Assistant the Home box moves from (Change picks another, through
 * the move's first step) and where the move stands, with the way back into it.
 */
export function HomeMigrateSettingsRows({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const w = useMemo(() => homeMigrateWords(tag), [tag]);
  const can =
    homeMigrateMayRun(here.role) && homeMigrationSpoken(here.version) && here.state.phase === 'open';
  const migration = useHomeMigration(here.app, can);
  const conn = useHomeAssistantConnection(here.app, can);
  const waitsId = useId();
  if (!can || !migration.data) return null;
  const o = { locale: tag };
  const home = homeBoxName(here.entry);
  const ha = homeMigrateHaRow(migration.data, conn.data ?? null, home, o);
  const row = homeMigrateSettingsRow(migration.data, {
    ...o,
    matched: migration.data.shadow?.today?.matched ?? null,
  });
  const to = `${here.base}/migrate`;
  const started = migration.data.state !== 'not_started';
  return (
    <>
      <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="home-assistant">
        <dt className={hb.rowLabel}>{ha.title}</dt>
        <dd className={hb.rowText}>
          {ha.text ? <Split s={ha.text} /> : ha.none}
          {ha.state ? (
            <span className={p.chipLine}>
              <span className={cx(p.chip, ha.state.tone === 'ok' ? p.chipOk : p.chipWarn)}>
                {ha.state.tone === 'ok' ? <span className={p.st} aria-hidden="true" /> : null}
                {ha.state.text}
              </span>
            </span>
          ) : null}
          {ha.changeWaits ? (
            <small className={hb.rowSmall} id={waitsId}>
              {ha.changeWaits}
            </small>
          ) : null}
        </dd>
        <div className={p.rowAct}>
          {ha.changeWaits ? (
            // Home runs part of the home: Hand back must reach the Home Assistant it took over from.
            <button
              type="button"
              className={cx(p.btn, p.sm)}
              disabled
              aria-describedby={waitsId}
              data-home-migrate-ha-change="waits"
            >
              {w.change}
            </button>
          ) : (
            <Link
              to={to as never}
              search={(ha.text && started ? { pick: true } : {}) as never}
              className={cx(p.btn, p.sm)}
              data-home-migrate-ha-change=""
            >
              {ha.text ? w.change : w.start}
            </Link>
          )}
        </div>
      </div>
      <div className={cx(hb.row, hb.rowWithAction)} data-home-box-row="migrate">
        <dt className={hb.rowLabel}>{row.title}</dt>
        <dd className={hb.rowText}>
          {row.strong ? <b className={hb.rowLead}>{row.strong}</b> : null}
          {row.text}
          {row.note ? <small className={hb.rowSmall}>{row.note}</small> : null}
        </dd>
        <div className={p.rowAct}>
          <Link
            to={to as never}
            search={(row.action === 'take' ? { take: true } : {}) as never}
            className={cx(p.btn, p.sm, row.primary && p.pri, row.ghost && p.ghost)}
            data-home-migrate-row={migration.data.state}
          >
            {row.action === 'start' ? w.start : row.action === 'take' ? w.takeOver.take : w.open}
          </Link>
        </div>
      </div>
    </>
  );
}

const NO_VIA: readonly { device: string; name: string }[] = [];

/**
 * Add a box's line when the person joined as an owner or admin and a Whombat of theirs that links the Home box reaches
 * a Home Assistant that works (only those may hand it over); the dialog's Open then goes into the move. It marks the
 * Home box for its first open either way.
 */
export function useHomeMigrateJoined(
  hub: HomeBoxHub,
  joined: { box: string; home: string; role: HomeRole },
): { line: string | null; rest: string } {
  const { tag } = useWebI18n();
  const can = homeMigrateMayRun(joined.role);
  const via = useHomeBoxEntries(hub).find((e) => e.box === joined.box)?.via ?? NO_VIA;
  const offer = useHomeMigrateOffer(hub, via, joined.home, can);
  useEffect(() => {
    if (can) markHomeMigrateFirstOpen(joined.box);
  }, [can, joined.box]);
  if (!offer) return { line: null, rest: '' };
  return { line: homeMigrateJoinedLine(offer, joined.home, { locale: tag }), rest: '/migrate' };
}
