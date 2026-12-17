/**
 * An automation's player and screen steps on its page (Home API 2.35, `docs/contracts/home-media.md`): each step as the
 * Home box reviews it now, in the automation's own order, the players it reaches, what blocks it, and the grant an
 * owner or admin gives it. A grant names the review the person read: when the steps changed since, Home refuses it and
 * the review is read again, never granted in its place. How long it lasts is the person's own choice; nothing is
 * chosen for them. Granting works on the home network or the box's own Link; revoking works from anywhere. Each press
 * is sent once; an answer that never came is said as unknown and the review is read again.
 */

import { type HomeViewOptions, homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_MEDIA_GRANT_DAYS,
  type HomeAppApi,
  type HomeMediaAccess,
  type HomeMediaGrantDays,
  homeAppErrorText,
  homeMediaAccess,
  homeMediaDaysText,
  homeMediaGrantChangeText,
  homeMediaReviewSubjectWords,
  homeMediaReviewView,
  type MediaSubject,
} from '@whombat/client/home-box-app';
import { useHomeMedia, useHomeMediaGrant, useHomeMediaReview } from '@whombat/client/home-box-app/react';
import { Info, RefreshCw, Speaker, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import l from './HomeLightingRepair.module.css';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import { useHomeCamerasPlace } from './HouseholdCameras';
import m from './HouseholdMedia.module.css';
import type { HomeRulesHere } from './homeRulesContext';

type RuleBody = NonNullable<Parameters<typeof homeMediaReviewView>[1]['body']>;

/** Whether a rule's own steps, or its until's, use a player or screen. */
function usesMedia(body: RuleBody | null | undefined): boolean {
  if (body?.kind !== 'steps') return false;
  return body.do.some((d) => d.do === 'media') || (body.until?.do.some((d) => d.do === 'media') ?? false);
}

/** The automation page's player and screen review, for owners and admins on a Home box from 2.35. */
export function RuleMedia({
  r,
  rule,
  kind,
  body,
}: {
  r: HomeRulesHere;
  rule: string;
  kind: 'steps' | 'program';
  body: RuleBody | null | undefined;
}) {
  const place = useHomeCamerasPlace();
  const access = homeMediaAccess(
    { major: 2, minor: r.minor },
    { role: r.role, route: place?.route ?? null, connected: place?.connected ?? false },
  );
  const shown = place !== null && access.view === 'shown' && access.review && kind === 'steps';
  const media = useHomeMedia(r.app, {
    version: { major: 2, minor: r.minor },
    role: r.role,
    route: place?.route ?? null,
    connected: place?.connected ?? false,
    enabled: shown,
  });
  const rooms = r.rooms;
  const names = useMemo(
    () =>
      homeMediaNames(media.rows ?? [], media.groups, (id) => rooms.find((it) => it.id === id)?.name ?? null),
    [media.rows, media.groups, rooms],
  );
  const subject = useMemo((): MediaSubject => ({ rule }), [rule]);
  if (!shown || !place) return null;
  return (
    <HomeMediaReviewCard
      app={r.app}
      box={place.box}
      subject={subject}
      access={access}
      body={body ?? null}
      names={names}
      o={{ locale: r.o.locale ?? null, ...(r.o.timeZone ? { timeZone: r.o.timeZone } : {}) }}
      session={place.session}
    />
  );
}

/**
 * One automation's or scene's media review with its grant. Mount it keyed by the Home box, the person and the subject,
 * so another home or session never shows what this one read; `session` (person, role, route) also drops what a grant
 * or revoke said when it changes.
 */
export function HomeMediaReviewCard({
  app,
  box,
  subject,
  access,
  body,
  names,
  o,
  session = null,
}: {
  app: HomeAppApi;
  box: string;
  subject: MediaSubject;
  access: HomeMediaAccess;
  body: RuleBody | null;
  names: ReturnType<typeof homeMediaNames>;
  o: HomeViewOptions;
  session?: string | null;
}) {
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const about = homeMediaReviewSubjectWords(subject, o);
  const id = useId();
  const read = useHomeMediaReview(app, subject, true);
  const change = useHomeMediaGrant(app, { box, subject, session });
  const [days, setDays] = useState<HomeMediaGrantDays | undefined>(undefined);
  const [revoking, setRevoking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (read.dataUpdatedAt > 0) setNow(Date.now());
  }, [read.dataUpdatedAt]);
  const data = read.data;
  const view = useMemo(
    () => (data?.status === 'review' ? homeMediaReviewView(data, { access, names, now, body }, o) : null),
    [data, access, names, now, body, o],
  );
  const digest = view?.review ?? null;
  // Steps that changed are checked again: the length chosen for the earlier ones isn't carried over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the review read matters here
  useEffect(() => setDays(undefined), [digest]);
  const said = homeMediaGrantChangeText(change.state, o, subject);
  // A scene's card opens only for a scene with player steps, so it says it is reading as an automation's with some.
  const mentioned = 'scene' in subject || usesMedia(body);
  // Nothing to say about an automation without player steps or a grant, once Home said so.
  if (view && !view.steps.length && view.grant.state === 'none') return null;
  if (!view && !mentioned && !read.error && data?.status !== 'refused') return null;
  const busy = read.isFetching || change.sending;
  const granted = view !== null && view.grant.state !== 'none';
  return (
    <section
      className={cx(styles.card, l.card)}
      aria-labelledby={`${id}-title`}
      aria-busy={busy || undefined}
      data-home-media-review={view ? (view.blocks ? 'blocked' : view.grant.state) : 'reading'}
    >
      <div className={styles.ch}>
        <span
          className={cx(styles.ic, view && (view.blocks || view.grant.tone !== 'ok') && x.icWarn)}
          aria-hidden="true"
        >
          <Icon icon={Speaker} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={`${id}-title`}>{w.review.title}</h3>
          <small>{about.sub}</small>
        </div>
        <div className={x.chEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.small, styles.ghost)}
            onClick={() => void read.refetch()}
            disabled={busy}
            data-home-media-again=""
          >
            <Icon icon={RefreshCw} size={14} />
            {w.readAgain}
          </button>
        </div>
      </div>
      <div className={l.body}>
        {read.isPending && read.fetchStatus !== 'idle' ? (
          <p className={l.quiet} role="status">
            {w.review.loading}
          </p>
        ) : null}
        {read.error && !data ? (
          <p className={cx(x.note, l.alert)} role="alert" data-home-media-failed="">
            <Icon icon={TriangleAlert} size={15} />
            <span>{homeAppErrorText(read.error, o)}</span>
          </p>
        ) : null}
        {data?.status === 'refused' ? <p className={l.quiet}>{about.gone}</p> : null}
        {said ? (
          <p
            className={cx(x.note, said.tone !== 'ok' && l.alert)}
            role={said.tone === 'ok' ? 'status' : 'alert'}
            data-home-media-change={change.state.status}
          >
            <Icon icon={said.tone === 'ok' ? Info : TriangleAlert} size={15} />
            <span>{said.text}</span>
          </p>
        ) : null}
        {view ? (
          <>
            {view.steps.length ? (
              <ol className={m.steps} aria-label={w.review.title} data-home-media-steps="">
                {view.steps.map((s) => (
                  <li key={s.key} className={m.step} data-home-media-step={s.step.path}>
                    <span className={m.place}>{s.place}</span>
                    <span>{s.text}</span>
                    {s.roomName ? (
                      <span className={m.quiet}>{fillWords(w.editor.expects, { room: s.roomName })}</span>
                    ) : null}
                    {s.crossRoom ? <span className={m.quiet}>{w.review.otherRooms}</span> : null}
                    {s.reaches ? <span className={m.quiet}>{s.reaches}</span> : null}
                    {s.problem ? <p className={m.problem}>{s.problem}</p> : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className={l.quiet}>{about.none}</p>
            )}
            {view.fanOut ? <p className={cx(l.quiet, view.blocks && m.bad)}>{view.fanOut}</p> : null}
            {view.blocks ? (
              <p className={cx(x.note, l.alert)} data-home-media-blocks="">
                <Icon icon={TriangleAlert} size={15} />
                <span>{w.review.blocks}</span>
              </p>
            ) : null}
            <p
              className={cx(x.note, view.grant.tone !== 'ok' && l.alert)}
              data-home-media-grant={view.grant.state}
            >
              <Icon icon={view.grant.tone === 'ok' ? Info : TriangleAlert} size={15} />
              <span>{view.grant.text}</span>
            </p>
            {view.grant.pinned.length ? (
              <>
                <p className={m.place}>{w.review.pinnedTitle}</p>
                <ul className={m.pinned}>
                  {view.grant.pinned.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </>
            ) : null}
            {view.canGrant ? (
              <fieldset className={m.section} data-home-media-days="">
                <legend className={m.legend}>{w.review.days}</legend>
                {HOME_MEDIA_GRANT_DAYS.map((d) => (
                  <label key={String(d)} className={m.option}>
                    <input
                      type="radio"
                      name={`${id}-days`}
                      checked={days === d}
                      onChange={() => setDays(d)}
                      disabled={change.sending}
                    />
                    <span>{homeMediaDaysText(d, o)}</span>
                  </label>
                ))}
                {days === undefined ? <p className={m.hint}>{w.review.chooseDays}</p> : null}
                <p className={m.hint}>{w.review.grantNote}</p>
                <div className={m.line}>
                  <button
                    type="button"
                    className={cx(styles.btn, x.pri)}
                    onClick={() => days !== undefined && void change.grant(view.review, days)}
                    disabled={days === undefined || change.sending || read.isFetching}
                    data-home-media-grant-send=""
                  >
                    {change.sending && change.state.status === 'sending' && change.state.kind === 'grant'
                      ? w.review.granting
                      : granted
                        ? w.review.grantAgain
                        : w.review.grant}
                  </button>
                </div>
              </fieldset>
            ) : null}
            {view.routeNote ? (
              <p className={cx(x.note)} data-home-media-route="">
                <Icon icon={Info} size={15} />
                <span>{w.review.route}</span>
              </p>
            ) : null}
            {view.grant.revocable ? (
              revoking ? (
                <div className={cx(x.note, l.alert)} data-home-media-revoke-ask="">
                  <Icon icon={TriangleAlert} size={15} />
                  <span>{w.review.revokeAsk}</span>
                  <span className={m.line}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.small, x.pri)}
                      onClick={() => {
                        setRevoking(false);
                        void change.revoke();
                      }}
                      disabled={change.sending}
                      data-home-media-revoke-yes=""
                    >
                      {w.review.revokeYes}
                    </button>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.small)}
                      onClick={() => setRevoking(false)}
                    >
                      {w.review.cancel}
                    </button>
                  </span>
                </div>
              ) : (
                <div className={m.line}>
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small)}
                    onClick={() => setRevoking(true)}
                    disabled={change.sending}
                    data-home-media-revoke=""
                  >
                    {change.state.status === 'sending' && change.state.kind === 'revoke'
                      ? w.review.revoking
                      : w.review.revoke}
                  </button>
                </div>
              )
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
