/**
 * Settings → Owner tools → Control handover (docs/design-handoff/home-handover/, docs/decisions/home.md): the owner's
 * rehearsal of handing three groups of equipment from the household's previous routines to Whombat Home and back. Who
 * controls each group now, the devices and what depends on what, the week's differences, why a group is paused, and
 * Pause, Check again, Review handback and Check result: only what `handoverOffered` allows, one request at a time.
 * A handback is a request until its separate check confirms the result. The simulation label stays in view, and there
 * is no real transfer.
 *
 * Only an owner with a rehearsal the app was handed sees the page (fixture mode: Home API 2.13 has no call for it).
 * The room's line (`HandoverRoomNotice`) reads the room on its own and is the only part other people see.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { Link } from '@tanstack/react-router';
import {
  type HandoverAction,
  type HandoverGlyph,
  type HandoverGroupKey,
  type HandoverReview,
  type HandoverView,
  type HandoverWords,
  type HomeHandoverRehearsal,
  handoverAccessEnded,
  handoverAskView,
  handoverDefaultGroup,
  handoverReview,
  handoverRoomChecked,
  handoverRoomView,
  handoverView,
  homeHandoverWords,
  householdSpoken,
} from '@whombat/client/home-box-app';
import {
  type HandoverOutcome,
  useHandoverRehearsal,
  useHandoverRoomNotice,
} from '@whombat/client/home-box-app/react';
import {
  ArrowRight,
  Blinds,
  Car,
  ChevronLeft,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CirclePause,
  Clock3,
  LampFloor,
  LockKeyhole,
  type LucideIcon,
  RefreshCw,
  Settings,
  ShieldCheck,
  Thermometer,
  Undo2,
  WifiOff,
  Zap,
} from 'lucide-react';
import { type ReactNode, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere, useHomeHandover } from '../homeBoxApp/context';
import h from './Handover.module.css';
import s from './Household.module.css';
import { Announcer, Button, Card, Notice, Row, useAnnouncer } from './householdParts';

const GLYPH: Record<HandoverGlyph | 'zap', LucideIcon> = {
  lamp: LampFloor,
  blinds: Blinds,
  car: Car,
  thermometer: Thermometer,
  settings: Settings,
  zap: Zap,
};

const ACTION_ICON: Record<HandoverAction, LucideIcon> = {
  check: RefreshCw,
  review: Undo2,
  result: RefreshCw,
  pause: CirclePause,
};

/** The page at `/homebox/<key>/settings/handover`. */
export function HomeHandoverPage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return (
    <div className={h.scroll}>
      <Handover key={here.box} here={here} />
    </div>
  );
}

function Frame({
  w,
  here,
  title,
  simulation,
  titleRef,
  children,
}: {
  w: HandoverWords;
  here: HomeBoxHere;
  title: string;
  simulation: boolean;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  return (
    <div className={cx(s.root, h.page)} data-handover="">
      <div className={h.breadcrumb}>
        <Link to={`${here.base}/settings` as never} className={cx(s.bare, h.back)} data-handover-back="">
          <Icon icon={ChevronLeft} size={16} />
          {w.act.settings}
        </Link>
        {simulation ? (
          <span className={cx(s.stamp, h.sim)} data-handover-simulation="">
            <Icon icon={ShieldCheck} size={16} />
            {w.simulation}
          </span>
        ) : null}
      </div>
      <header className={s.head}>
        <h1 ref={titleRef} tabIndex={-1} className={s.title}>
          {title}
        </h1>
      </header>
      {children}
    </div>
  );
}

function Handover({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const w = useMemo(() => homeHandoverWords(tag), [tag]);
  const source = useHomeHandover();
  const household = householdSpoken(here.version?.major === 2 ? here.version.minor : null);
  // Support comes only from a rehearsal the app was handed, never from a version or a role.
  if (!household || !source)
    return (
      <Frame w={w} here={here} title={w.state.unsupportedTitle} simulation={false}>
        <Notice
          icon={CircleHelp}
          data="unsupported"
          action={
            <Link to={`${here.base}/rooms` as never} className={s.button}>
              {w.act.rooms}
            </Link>
          }
        >
          {w.state.unsupported}
        </Notice>
      </Frame>
    );
  // The report is the owner's alone: nobody else's page ever asks for it.
  if (here.role !== null && here.role !== 'owner')
    return (
      <Frame w={w} here={here} title={w.title} simulation={false}>
        <Notice icon={LockKeyhole} data="not-available" role="alert">
          {w.state.notAvailable}
        </Notice>
      </Frame>
    );
  return <OwnerJourney here={here} source={here.role === 'owner' ? source : null} w={w} locale={tag} />;
}

function OwnerJourney({
  here,
  source,
  w,
  locale,
}: {
  here: HomeBoxHere;
  source: HomeHandoverRehearsal | null;
  w: HandoverWords;
  locale: string | undefined;
}) {
  const online = here.state.phase === 'open';
  const ended = handoverAccessEnded(here.state);
  const rehearsal = useHandoverRehearsal(source, { online, ended });
  const { page, busy } = rehearsal;
  const report = page.status === 'ready' ? page.report : null;
  const [chosen, setChosen] = useState<HandoverGroupKey | null>(null);
  const [review, setReview] = useState<HandoverReview | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const statusRef = useRef<HTMLHeadingElement>(null);
  const reviewRef = useRef<HTMLButtonElement>(null);
  // Each answered action: say the group's new state and put focus on it, once the new report is drawn.
  const [settled, setSettled] = useState(0);
  const o = useMemo(() => ({ locale }), [locale]);
  const selected = report ? (chosen ?? handoverDefaultGroup(report)) : null;
  const view = useMemo(
    () => (report && selected ? handoverView(report, selected, o) : null),
    [report, selected, o],
  );
  const ask = review && report ? handoverAskView(report, review.group, o) : null;
  const usable = rehearsal.online && !busy;

  // A review is single-use: a newer report, a lost report or lost access closes it without sending anything.
  useEffect(() => {
    if (review && (!report || report.revision !== review.revision || report.inventory !== review.inventory))
      setReview(null);
  }, [report, review]);

  const summary = view?.summary ?? null;
  const lineRef = useRef(line);
  lineRef.current = line;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only an answered action moves focus and speaks
  useEffect(() => {
    if (!settled) return;
    if (!lineRef.current && summary) say(summary);
    statusRef.current?.focus();
  }, [settled]);

  const outcome = useCallback(
    (result: HandoverOutcome) => {
      if (result === 'ignored') return;
      const said =
        result === 'unresolved' ? w.said.stillPaused : result === 'stale' ? w.said.outOfDate : null;
      setLine(said);
      if (said) say(said);
      setSettled((n) => n + 1);
    },
    [w, say],
  );

  const run = (action: HandoverAction) => {
    if (!report || !selected || !usable) return;
    setLine(null);
    if (action === 'review') {
      const next = handoverReview(report, selected, Date.now());
      if (next) setReview(next);
      return;
    }
    void rehearsal.act(action, selected).then(outcome);
  };

  const confirm = () => {
    if (!review || busy) return;
    const current = review;
    void rehearsal.act('review', current.group, current).then((result) => {
      setReview(null);
      outcome(result);
    });
  };

  const pick = (key: HandoverGroupKey) => {
    if (!report) return;
    setChosen(key);
    setLine(null);
    say(handoverView(report, key, o).summary);
  };

  if (page.status === 'lost')
    return (
      <Frame w={w} here={here} title={w.title} simulation={false}>
        <Notice icon={LockKeyhole} data="lost" role="alert">
          {w.state.lost}
        </Notice>
      </Frame>
    );

  if (!report || !view)
    return (
      <Frame w={w} here={here} title={w.title} simulation titleRef={titleRef}>
        {page.status === 'loading' ? (
          <Notice icon={RefreshCw} data="loading" role="status">
            {w.state.loading}
          </Notice>
        ) : page.status === 'empty' ? (
          <Notice
            icon={CircleHelp}
            data="empty"
            action={
              <Button onClick={rehearsal.retry} disabled={!rehearsal.online}>
                {w.act.check}
              </Button>
            }
          >
            {w.state.empty}
          </Notice>
        ) : (
          <Notice
            icon={WifiOff}
            data={page.status}
            role="alert"
            action={
              page.status === 'error' ? (
                <Button onClick={rehearsal.retry} disabled={!rehearsal.online}>
                  {w.act.retry}
                </Button>
              ) : undefined
            }
          >
            {w.state.error}
          </Notice>
        )}
      </Frame>
    );

  return (
    <Frame w={w} here={here} title={w.title} simulation titleRef={titleRef}>
      <fieldset className={h.groups} aria-label={w.groupsLabel} data-handover-groups="">
        {view.picker.map((g) => (
          <button
            key={g.key}
            type="button"
            className={h.group}
            aria-pressed={g.selected}
            onClick={() => pick(g.key)}
            data-handover-group={g.key}
          >
            <Icon icon={GLYPH[g.glyph]} size={20} />
            <span>
              {g.name}
              <small>{g.current}</small>
            </span>
          </button>
        ))}
      </fieldset>
      {!rehearsal.online ? (
        <Notice icon={WifiOff} data="offline">
          {w.state.offline}
        </Notice>
      ) : null}
      {line ? (
        <Notice icon={CircleAlert} data="said">
          {line}
        </Notice>
      ) : null}
      <div className={s.columns}>
        <div className={s.column}>
          <Status
            view={view}
            statusRef={statusRef}
            reviewRef={reviewRef}
            actions={rehearsal.online ? view.actions : []}
            busy={busy}
            w={w}
            onAction={run}
          />
          <Equipment view={view} />
        </div>
        <div className={s.column}>
          <Comparison view={view} />
          <section className={cx(s.card, h.lock)} data-handover-lock="">
            <Row icon={LockKeyhole} title={w.lock.title} detail={w.lock.detail} />
          </section>
        </div>
      </div>
      <Announcer said={said} />
      <Dialog.Root open={Boolean(ask)} onOpenChange={(open) => (open ? null : setReview(null))}>
        <Dialog.Portal>
          <Dialog.Overlay className={s.overlay}>
            <Dialog.Content
              className={s.sheet}
              aria-describedby={undefined}
              data-handover-ask=""
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                (event.currentTarget as HTMLElement)
                  .querySelector<HTMLButtonElement>('[data-handover-cancel]')
                  ?.focus();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const target = reviewRef.current?.isConnected ? reviewRef.current : statusRef.current;
                target?.focus();
              }}
            >
              {ask ? (
                <>
                  <Dialog.Title className={s.sheetTitle}>{ask.title}</Dialog.Title>
                  <p>{ask.simulation}</p>
                  {ask.rows.map((r) => (
                    <Row key={r.target} icon={GLYPH[r.glyph]} title={r.name} detail={r.routine} />
                  ))}
                  <p>{ask.only}</p>
                  <p>{ask.kept}</p>
                  <div className={cx(s.actions, s.sheetActions, h.askActions)}>
                    <button
                      type="button"
                      className={s.button}
                      onClick={() => setReview(null)}
                      data-handover-cancel=""
                    >
                      {w.act.cancel}
                    </button>
                    <ConfirmButton busy={busy === 'review'} onClick={confirm}>
                      {w.act.simulate}
                    </ConfirmButton>
                  </div>
                </>
              ) : null}
            </Dialog.Content>
          </Dialog.Overlay>
        </Dialog.Portal>
      </Dialog.Root>
    </Frame>
  );
}

function ConfirmButton({
  busy,
  onClick,
  children,
}: {
  busy: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cx(s.button, s.primary)}
      onClick={onClick}
      disabled={busy}
      data-handover-confirm=""
    >
      {children}
    </button>
  );
}

function Status({
  view,
  statusRef,
  reviewRef,
  actions,
  busy,
  w,
  onAction,
}: {
  view: HandoverView;
  statusRef: RefObject<HTMLHeadingElement | null>;
  reviewRef: RefObject<HTMLButtonElement | null>;
  actions: readonly HandoverAction[];
  busy: HandoverAction | null;
  w: HandoverWords;
  onAction: (action: HandoverAction) => void;
}) {
  const st = view.status;
  const held = st.kind === 'paused' || st.kind === 'waiting';
  const kickerIcon = st.kind === 'paused' ? CirclePause : st.kind === 'waiting' ? Clock3 : CircleCheck;
  const label: Record<HandoverAction, string> = {
    check: w.act.check,
    review: w.act.review,
    result: w.act.result,
    pause: w.act.pause,
  };
  return (
    <section className={h.status} data-handover-status={st.kind}>
      <div className={cx(s.kicker, held ? h.kickerWarn : h.kickerOk)}>
        <Icon icon={kickerIcon} size={16} />
        {st.kicker}
      </div>
      <h2 ref={statusRef} tabIndex={-1} className={h.statusTitle}>
        {st.title}
      </h2>
      <p>{st.detail}</p>
      {st.onRecord ? <small className={h.onRecord}>{st.onRecord}</small> : null}
      {st.order ? <p className={h.order}>{st.order}</p> : null}
      {actions.length ? (
        <div className={cx(s.actions, h.statusActions)}>
          {actions.map((a) => (
            <button
              key={a}
              ref={a === 'review' ? reviewRef : undefined}
              type="button"
              className={cx(s.button, a !== 'pause' && s.primary)}
              onClick={() => onAction(a)}
              disabled={busy !== null}
              data-handover-action={a}
            >
              <Icon icon={ACTION_ICON[a]} size={18} />
              {label[a]}
            </button>
          ))}
        </div>
      ) : null}
      {st.quiet ? (
        <div className={h.quiet}>
          <Icon icon={ShieldCheck} size={16} />
          {st.quiet}
        </div>
      ) : null}
    </section>
  );
}

function Equipment({ view }: { view: HandoverView }) {
  const e = view.equipment;
  const w = useWords();
  return (
    <Card title={e.title} className={h.routes} data="handover-equipment">
      {e.rows.map((r) => (
        <Row
          key={r.target}
          icon={GLYPH[r.glyph]}
          title={r.name}
          detail={
            <span className={h.route}>
              <span>{r.from}</span>
              <Icon icon={ArrowRight} size={16} />
              <span className={s.sr}>{w.equipment.to}</span>
              <span>{r.to}</span>
            </span>
          }
          data={r.target}
        />
      ))}
      <p className={h.path}>{e.path}</p>
      <div className={h.quiet}>
        <Icon icon={CircleHelp} size={16} />
        {e.dashboard}
      </div>
    </Card>
  );
}

function Comparison({ view }: { view: HandoverView }) {
  const c = view.comparison;
  const w = useWords();
  // The times are marked as UTC the way the words put it (“{times} UTC”).
  const utc = w.compare.utc.split('{times}')[1] ?? '';
  if (c.kind !== 'week')
    return (
      <Card title={c.title} data={`handover-${c.kind}`}>
        <p>{c.text}</p>
      </Card>
    );
  return (
    <Card title={c.title} className={c.differences.length > 1 ? h.several : undefined} data="handover-week">
      <p>{c.week}</p>
      {c.differences.map((d) => (
        <div key={d.target} className={h.difference} data-handover-difference={d.target}>
          <div className={h.when}>
            <strong>{d.name}</strong>
            <div className={h.dates}>
              {d.times.map((t, i) => (
                <span key={t}>
                  {i ? ' · ' : ''}
                  <time>{t}</time>
                </span>
              ))}
              {utc}
            </div>
          </div>
          <div className={h.results}>
            <div>
              <small>{w.compare.previous}</small>
              <strong>{d.previous}</strong>
            </div>
            <div>
              <small>{w.compare.home}</small>
              <strong>{d.home}</strong>
            </div>
            <div>
              <small>{w.compare.expected}</small>
              <strong>{d.expected}</strong>
            </div>
          </div>
          <p>{d.why}</p>
        </div>
      ))}
      <div
        className={cx(h.verdict, c.verdict.tone === 'amber' ? s.amber : s.sage)}
        data-handover-verdict={c.verdict.tone}
      >
        <Icon icon={c.verdict.tone === 'amber' ? CircleAlert : CircleCheck} size={20} />
        {c.verdict.text}
      </div>
    </Card>
  );
}

function useWords(): HandoverWords {
  const { tag } = useWebI18n();
  return useMemo(() => homeHandoverWords(tag), [tag]);
}

/**
 * The room's line about its light routines, for everyone who may see the room: paused, or Home can't say. Ordinary
 * stays ordinary: nothing while the routines run. Check again only reads; it never resumes anything.
 */
export function HandoverRoomNotice({ room }: { room: string }) {
  const here = useHomeBoxHere();
  const source = useHomeHandover();
  const { tag } = useWebI18n();
  const w = useWords();
  const online = here?.state.phase === 'open';
  const ended = here ? handoverAccessEnded(here.state) : false;
  const { notice, checking, check } = useHandoverRoomNotice(source, room, { online, ended });
  const { said, say } = useAnnouncer();
  const view = handoverRoomView(notice, { locale: tag });
  if (!view) return null;
  const again = () =>
    void check().then((result) => {
      if (result !== 'ignored') say(handoverRoomChecked(result, { locale: tag }));
    });
  return (
    <section className={h.resident} data-handover-room={view.state}>
      <div className={h.residentHead}>
        <div className={cx(s.kicker, h.kickerWarn)}>
          <Icon icon={LampFloor} size={16} />
          {view.device}
        </div>
        <span className={s.stamp}>
          <Icon icon={ShieldCheck} size={16} />
          {w.simulation}
        </span>
      </div>
      <h2 className={h.residentTitle}>{view.title}</h2>
      <p>{view.detail}</p>
      <p className={h.physical}>{view.physical}</p>
      <div className={s.actions}>
        <Button icon={RefreshCw} onClick={again} disabled={checking || !online}>
          {w.act.check}
        </Button>
      </div>
      {said ? (
        <Notice icon={Clock3} data="checked">
          {said.trim()}
        </Notice>
      ) : null}
      <Announcer said={said} />
    </section>
  );
}
