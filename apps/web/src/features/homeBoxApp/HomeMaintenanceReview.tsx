/**
 * The maintenance review on the web (Home API 2.35, `migration.maintenance`), a tab of What still needs Home Assistant:
 * the jobs Bring in found in Home Assistant, judged by what a resident would notice if they stopped. Its totals account
 * for every automation and script brought in, a job that is off in Home Assistant still counts, and each job shows its
 * steps with the reason Home gives for each. Owners and admins read it; only the owner confirms, on the home network or
 * the box's own Link, at the revision they read. Confirming changes nothing else.
 *
 * Nothing is sent again by itself: a refusal or a lost answer reads the review again and says so, and the owner presses
 * again against what they now see.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeMaintenanceAccess,
  type HomeMaintenanceReviewWords,
  type HomeMaintenanceRowView,
  homeMaintenanceAccessText,
  homeMaintenanceDoneText,
  homeMaintenanceErrorText,
  homeMaintenanceRefusalText,
  homeMaintenanceReviewAccess,
  homeMaintenanceReviewWords,
  homeMaintenanceRowView,
  homeMaintenanceTotalsView,
  type MaintenanceRow,
} from '@whombat/client/home-box-app';
import {
  type HomeMaintenanceConfirmState,
  useHomeMaintenanceConfirm,
  useHomeMaintenanceReview,
} from '@whombat/client/home-box-app/react';
import { ChevronDown, ChevronUp, History, RefreshCw, Wrench } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import r from './HomeMaintenanceReview.module.css';
import m from './HomeMigrate.module.css';
import { Chip, type MoveCtx } from './HomeMigrateBits';
import l from './HomeMigrationLedger.module.css';

/** What the part has to hand on What still needs Home Assistant: the Home box and the words' options. */
type Ctx = Pick<MoveCtx, 'here' | 'o'>;

/** The route of the session open now; null while it isn't. */
function routeOf(ctx: Ctx) {
  return ctx.here.state.phase === 'open' ? ctx.here.state.route : null;
}

/** Whether What still needs Home Assistant offers the review: a Home box from 2.35, to its owner and admins. */
export function maintenanceReviewShown(ctx: { here: Pick<Ctx['here'], 'version' | 'role'> }): boolean {
  return (
    homeMaintenanceReviewAccess(ctx.here.version, {
      role: ctx.here.role,
      route: null,
      connected: false,
    }).view === 'shown'
  );
}

/** What the last confirmation says, once. */
function outcomeText(
  s: HomeMaintenanceConfirmState,
  o: HomeViewOptions,
): { alert: boolean; text: string } | null {
  switch (s.status) {
    case 'done':
      return { alert: false, text: homeMaintenanceDoneText(s.row.name, s.confirm, o) };
    case 'refused':
      return { alert: true, text: homeMaintenanceRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: homeMaintenanceReviewWords(o.locale).lost };
    case 'failed':
      return { alert: true, text: homeMaintenanceErrorText(s.error, o) };
    default:
      return null;
  }
}

/** The review, for a Home box that speaks 2.35, to its owner and admins. */
export function MaintenanceReview({ ctx }: { ctx: Ctx }) {
  const { here, o } = ctx;
  const w = useMemo(() => homeMaintenanceReviewWords(o.locale), [o.locale]);
  const connected = here.state.phase === 'open';
  const review = useHomeMaintenanceReview(here.app, {
    version: here.version,
    role: here.role,
    route: routeOf(ctx),
    connected,
  });
  const confirm = useHomeMaintenanceConfirm(here.app, here.box);
  const { access } = review;
  if (access.view !== 'shown') return null;
  const outcome = outcomeText(confirm.state, o);
  const why = homeMaintenanceAccessText(access, o);
  const readAgain = (
    <button
      type="button"
      className={cx(m.btn, m.sm, l.again)}
      onClick={review.readAgain}
      disabled={review.reading || !connected}
      aria-busy={review.reading || undefined}
      data-home-maintenance-read-again=""
    >
      <Icon icon={RefreshCw} size={14} />
      {w.access.readAgain}
    </button>
  );
  // Nothing read yet: offline, reading, failed, or nothing brought in.
  if (!review.review) {
    const state =
      !connected && !review.none ? 'offline' : review.error ? 'failed' : review.none ? 'none' : 'loading';
    return (
      <section className={m.card} data-home-maintenance={state}>
        <div className={cx(m.lr, m.first)}>
          {state === 'offline' ? (
            <span className={m.tx} role="status">
              {w.access.offline}
            </span>
          ) : state === 'failed' ? (
            <>
              <span className={cx(m.tx, l.problem)} role="alert">
                {homeMaintenanceErrorText(review.error, o)}
              </span>
              {readAgain}
            </>
          ) : state === 'none' ? (
            <>
              <span className={m.tx} role="status">
                {w.access.none}
              </span>
              {readAgain}
            </>
          ) : review.changing ? (
            <>
              <span className={cx(m.tx, l.problem)} role="status" data-home-maintenance-changing="">
                {w.access.restarted}
              </span>
              {readAgain}
            </>
          ) : (
            <Chip tone="plain" busy>
              {w.access.loading}
            </Chip>
          )}
        </div>
      </section>
    );
  }
  const totals = homeMaintenanceTotalsView(review.review, o);
  // Confirming waits while one is sent or the review is read, so each names the revision as it is now.
  const busy = confirm.sending || review.reading || review.revision === null;
  return (
    <div
      className={m.body}
      data-home-maintenance="review"
      data-home-maintenance-revision={review.revision ?? ''}
    >
      <section className={m.card} data-home-maintenance-totals="">
        <div className={m.ch}>
          <span className={m.ic} aria-hidden="true">
            <Icon icon={Wrench} size={18} />
          </span>
          <div>
            <h2 className={r.title}>{w.title}</h2>
          </div>
        </div>
        <p className={r.lead}>{w.lead}</p>
        <ul className={r.totals} aria-label={totals.headline}>
          <li>
            <b data-home-maintenance-sources="">{totals.headline}</b>
          </li>
          {totals.sources.map((t) => (
            <li key={t}>{t}</li>
          ))}
          {totals.outcomes.map((t) => (
            <li key={t.key} data-home-maintenance-outcome={t.key}>
              {t.text}
            </li>
          ))}
          <li data-home-maintenance-confirmed="">{totals.confirmed}</li>
          {totals.skipped ? <li data-home-maintenance-skipped="">{totals.skipped}</li> : null}
          <li className={l.small}>{totals.version}</li>
        </ul>
      </section>
      <div
        className={cx(
          m.rnote,
          l.accessNote,
          access.why === 'route' || access.why === 'offline' ? m.warn : undefined,
        )}
      >
        <Icon icon={History} size={15} />
        <span className={l.access}>
          {why ? (
            <span role="status" data-home-maintenance-why={access.why ?? ''}>
              {why}
            </span>
          ) : null}
          <span>{w.nothingChanges}</span>
        </span>
        {readAgain}
      </div>
      {review.restarted ? (
        <p className={cx(m.rnote, r.notice)} role="status" data-home-maintenance-restarted="">
          {w.access.restarted}
        </p>
      ) : null}
      {outcome ? (
        <p
          className={cx(m.rnote, outcome.alert && m.warn, r.notice)}
          role={outcome.alert ? 'alert' : 'status'}
          data-home-maintenance-outcome-said={confirm.state.status}
        >
          {outcome.text}
        </p>
      ) : null}
      <section className={m.card} data-home-maintenance-jobs="">
        {review.rows.map((row, i) => (
          <Job
            key={row.ref}
            row={row}
            first={i === 0}
            access={access}
            now={review.now}
            o={o}
            w={w}
            busy={busy}
            sending={confirm.state.status === 'sending' && confirm.state.ref === row.ref}
            onConfirm={(yes) =>
              review.revision !== null ? void confirm.send(row.ref, yes, review.revision) : undefined
            }
          />
        ))}
        {review.hasMore ? (
          <div className={r.foot}>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              onClick={review.more}
              disabled={review.readingMore}
              aria-busy={review.readingMore || undefined}
              data-home-maintenance-more=""
            >
              {w.access.more}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function Job({
  row,
  first,
  access,
  now,
  o,
  w,
  busy,
  sending,
  onConfirm,
}: {
  row: MaintenanceRow;
  first: boolean;
  access: HomeMaintenanceAccess;
  now: number;
  o: HomeViewOptions;
  w: HomeMaintenanceReviewWords;
  busy: boolean;
  sending: boolean;
  onConfirm: (confirm: boolean) => void;
}) {
  const v: HomeMaintenanceRowView = homeMaintenanceRowView(row, access, now, o);
  const [open, setOpen] = useState(false);
  const stepsId = useId();
  const may = access.view === 'shown' && access.confirm && v.needsOwner;
  const action = v.confirmed ? w.act.withdraw : w.act.confirm;
  return (
    <article
      className={cx(r.job, first && m.first)}
      data-home-maintenance-row={v.ref}
      data-home-maintenance-row-outcome={v.outcome}
      aria-labelledby={`${stepsId}-name`}
    >
      <div className={r.jobHead}>
        <span className={r.jobName}>
          <b id={`${stepsId}-name`}>{v.name}</b>
          <small>{v.disabled ? `${v.source} · ${v.disabled}` : v.source}</small>
        </span>
        <Chip tone={v.tone}>{v.outcomeText}</Chip>
      </div>
      <p className={r.line}>{v.outcomeLine}</p>
      <p className={r.line} data-home-maintenance-effects="">
        {v.effects}
      </p>
      {v.ask && !v.confirmed ? <p className={r.line}>{v.ask}</p> : null}
      <p
        className={cx(r.state, v.tone === 'warn' && r.waits, v.tone === 'ok' && r.confirmed)}
        data-home-maintenance-state={v.needsOwner ? (v.confirmed ? 'confirmed' : 'waiting') : 'none'}
      >
        {v.state}
      </p>
      <div className={r.actions}>
        {may ? (
          <button
            type="button"
            className={cx(m.btn, m.sm, !v.confirmed && m.pri)}
            onClick={() => onConfirm(!v.confirmed)}
            disabled={busy}
            aria-label={fillWords(w.act.of, { action, name: v.name })}
            data-home-maintenance-confirm={v.confirmed ? 'withdraw' : 'confirm'}
          >
            {sending ? w.act.sending : action}
          </button>
        ) : null}
        {v.steps.length > 0 ? (
          <button
            type="button"
            className={cx(m.btn, m.sm, m.ghost)}
            onClick={() => setOpen((x) => !x)}
            aria-label={fillWords(w.act.of, { action: open ? w.act.hide : w.act.details, name: v.name })}
            aria-expanded={open}
            aria-controls={open ? `${stepsId}-steps` : undefined}
            data-home-maintenance-steps-toggle=""
          >
            <Icon icon={open ? ChevronUp : ChevronDown} size={15} />
            {open ? w.act.hide : w.act.details}
          </button>
        ) : null}
      </div>
      {open ? (
        <ul id={`${stepsId}-steps`} className={r.steps} data-home-maintenance-steps="">
          {v.steps.map((s) => (
            <li key={s.key} className={r.step}>
              <span className={r.stepWhere}>
                {s.path} · {s.service}
              </span>
              <span>{s.outcome}</span>
              <span className={r.stepWhy}>{s.reason}</span>
            </li>
          ))}
          {v.more ? <li className={r.step}>{v.more}</li> : null}
        </ul>
      ) : null}
    </article>
  );
}
