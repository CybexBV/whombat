/**
 * The move from Home Assistant outside its own page (docs/decisions/home.md): its card on Home's Rooms, the line under
 * Home's rooms while Home listens, and Settings' Home Assistant and Migrate rows. Kept apart from the wizard, so Home
 * and Settings don't load it. From Home API 2.22 Shadow only pauses control, so the card and the row say neither a week
 * to wait nor good days, and the card reads no score.
 */

import { Link } from '@tanstack/react-router';
import {
  type HomeMigrateCardView,
  type HomeMigrateSplit,
  type HomeOverview,
  homeBoxName,
  homeClearImportMayRun,
  homeClearImportSpoken,
  homeMigrateCardView,
  homeMigrateHaRow,
  homeMigrateMayRun,
  homeMigrateSettingsRow,
  homeMigrateShadowNote,
  homeMigrateWords,
  homeMigrationSpoken,
  homeMoveInSpoken,
  homeMoveInWords,
} from '@whombat/client/home-box-app';
import { useHomeAssistantConnection, useHomeMigration } from '@whombat/client/home-box-app/react';
import { ArrowLeftRight, Check, Ear, Info } from 'lucide-react';
import { useId, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import sec from '../homeBox/HomeSection.module.css';
import { ShadowLine } from '../homeBox/homeParts';
import type { HomeBoxHere } from './context';
import p from './HomeMigrateParts.module.css';

/** The move's card at the top of Home's Rooms. */
export function HomeMigrateCard({
  here,
  overview,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
}) {
  const { tag, t } = useWebI18n();
  const card = overview?.migration ?? null;
  const can = homeMigrateMayRun(here.role) && homeMigrationSpoken(here.version);
  // From 2.22 Shadow has no score and no good days: nothing to read for it, and no week to wait out.
  const scoreless = homeMoveInSpoken(here.version);
  // Today's score is in the move itself, which only owners and admins read.
  const migration = useHomeMigration(here.app, can && card?.state === 'shadow' && !scoreless);
  const scored = card
    ? homeMigrateCardView(card, {
        locale: tag,
        role: here.role,
        offer: null,
        matched: scoreless ? null : (migration.data?.shadow?.today?.matched ?? null),
      })
    : null;
  const view = scored && scoreless ? scorelessCard(scored, can, t) : scored;

  if (!view) return null;
  const to = `${here.base}/migrate`;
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
          <div className={p.dots} aria-hidden="true" data-home-migrate-dots="">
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

type Words = (key: 'hmi.move.startLine' | 'hmi.move.shadowLine') => string;

/**
 * The card on a Home box at 2.22: the same card, without the week. Starting says nothing of a week of listening, and
 * Shadow, ready or not, says Home Assistant runs the home and Take over waits on nobody, with no good days drawn.
 */
function scorelessCard(view: HomeMigrateCardView, can: boolean, t: Words): HomeMigrateCardView {
  if (view.kind === 'start') return { ...view, line: t('hmi.move.startLine') };
  if (view.kind !== 'shadow' && view.kind !== 'ready') return view;
  return { ...view, line: can ? t('hmi.move.shadowLine') : view.line, dots: null };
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
  const { tag, t } = useWebI18n();
  const w = useMemo(() => homeMigrateWords(tag), [tag]);
  const can =
    homeMigrateMayRun(here.role) && homeMigrationSpoken(here.version) && here.state.phase === 'open';
  const scoreless = homeMoveInSpoken(here.version);
  const migration = useHomeMigration(here.app, can);
  const conn = useHomeAssistantConnection(here.app, can);
  const waitsId = useId();
  if (!can || !migration.data) return null;
  const o = { locale: tag };
  const home = homeBoxName(here.entry);
  const ha = homeMigrateHaRow(migration.data, conn.data ?? null, home, o);
  const scored = homeMigrateSettingsRow(migration.data, {
    ...o,
    matched: scoreless ? null : (migration.data.shadow?.today?.matched ?? null),
  });
  // At 2.22 Shadow counts no good days: where it stands, and that Take over waits on nobody.
  const row =
    scoreless && migration.data.state === 'shadow'
      ? { ...scored, strong: t('hmi.move.rowShadow') }
      : scoreless && migration.data.state === 'not_started'
        ? { ...scored, text: t('hmi.move.startLine') }
        : scored;
  const to = `${here.base}/migrate`;
  const started = migration.data.state !== 'not_started';
  // The owner's alone, even before the move starts again: an import may outlive the move's progress.
  const clearable = homeClearImportSpoken(here.version) && homeClearImportMayRun(here.role);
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
          {started && scoreless ? (
            <Link
              to={to as never}
              search={{ restart: true } as never}
              className={cx(p.btn, p.sm, p.restart)}
              data-home-migrate-restart=""
            >
              {homeMoveInWords(tag).restart.label}
            </Link>
          ) : null}
          {clearable ? (
            <Link
              to={to as never}
              search={{ clear: true } as never}
              className={cx(p.btn, p.sm, p.restart, p.danger)}
              data-home-migrate-clear=""
            >
              {homeMoveInWords(tag).clear.label}
            </Link>
          ) : null}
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
