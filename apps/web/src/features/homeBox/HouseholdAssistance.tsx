/**
 * Routines → Optional help (docs/design-handoff/home-assistance/, docs/decisions/home.md): one person's permission for
 * Home to use their confirmed choices for one light, what Home would use before they agree, the light's original last
 * decision, a suggested schedule for owners and admins (Decline, Edit, Save turned off), a separate manual routine, and
 * the saved routine, which stays off until its own confirmed Turn on. The journey (`assistanceJourney.ts`) decides what
 * each screen offers; this page lays it out. The simulation label stays in view.
 *
 * Only a Home box the app was handed made-up help for shows these pages (fixture mode: Home API 2.13 has no call for
 * them); every other one says help isn't available here and keeps the usual controls. Routines' own cards
 * (`AssistanceEntry`) lead here. Shared screens never use any of this.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  ASSISTANCE_DAYS,
  type AssistanceAsk,
  type AssistanceCommand,
  type AssistanceDays,
  type AssistanceJourneyState,
  type AssistanceLight,
  type AssistancePlan,
  type AssistanceProposal,
  type AssistanceReport,
  type AssistanceStart,
  type AssistanceWords,
  assistanceBlockText,
  assistanceDaysWord,
  assistanceDecisionView,
  assistanceManager,
  assistancePlanLine,
  assistanceReason,
  assistanceScope,
  assistanceUntil,
  assistanceWhy,
  homeAssistanceWords,
  householdSpoken,
} from '@whombat/client/home-box-app';
import { useAssistanceJourney } from '@whombat/client/home-box-app/react';
import {
  Armchair,
  CalendarClock,
  CalendarDays,
  ChevronLeft,
  CircleAlert,
  CircleHelp,
  CirclePause,
  Clock3,
  History,
  LampFloor,
  LockKeyhole,
  type LucideIcon,
  Play,
  Power,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  WifiOff,
} from 'lucide-react';
import { type FormEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { type HomeBoxHere, useHomeAssistance, useHomeBoxHere } from '../homeBoxApp/context';
import a from './Assistance.module.css';
import { useAssistanceRole, useAssistanceSession } from './AssistanceEntry';
import { EveningNook } from './EveningNook';
import s from './Household.module.css';
import { Announcer, Card, Mark, Notice, Row, Tag, useAnnouncer, useHouseholdOptions } from './householdParts';

type Run = (command: AssistanceCommand) => Promise<void>;

/** The page at `/homebox/<key>/routines/help` (and `/routine`, `/new` for the saved routine and a new one). */
export function HomeAssistancePage({ start }: { start: Exclude<AssistanceStart, 'entry'> }) {
  const here = useHomeBoxHere();
  if (!here) return null;
  return (
    <div className={a.scroll}>
      <Assistance key={`${here.box}:${start}`} here={here} start={start} />
    </div>
  );
}

function Assistance({ here, start }: { here: HomeBoxHere; start: Exclude<AssistanceStart, 'entry'> }) {
  const o = useHouseholdOptions();
  const w = useMemo(() => homeAssistanceWords(o.locale), [o.locale]);
  const source = useHomeAssistance();
  const household = householdSpoken(here.version?.major === 2 ? here.version.minor : null);
  const role = useAssistanceRole(here);
  const session = useAssistanceSession(here);
  // Support comes only from help the app was handed, never from a version or a role.
  const { state, run } = useAssistanceJourney(household ? source : null, { role, start }, session);
  if (!household || !source)
    return (
      <Frame w={w} here={here} title={w.title} back={false} simulation={false}>
        <Unavailable w={w} here={here} />
      </Frame>
    );
  if (!state) return <Frame w={w} here={here} title={w.title} back simulation={false} />;
  return <Journey here={here} state={state} run={run} w={w} o={o} role={role} />;
}

function Frame({
  w,
  here,
  title,
  back,
  simulation,
  titleRef,
  children,
}: {
  w: AssistanceWords;
  here: HomeBoxHere;
  title: string;
  back: boolean;
  simulation: boolean;
  titleRef?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  return (
    <div className={cx(s.root, a.page)} data-assistance-page="">
      {back || simulation ? (
        <div className={a.breadcrumb}>
          {back ? (
            <Link
              to={`${here.base}/routines` as never}
              className={cx(s.bare, a.back)}
              data-assistance-back=""
            >
              <Icon icon={ChevronLeft} size={16} />
              {w.act.routines}
            </Link>
          ) : null}
          {simulation ? (
            <span className={cx(s.stamp, a.sim)} data-assistance-simulation="">
              <Icon icon={ShieldCheck} size={16} />
              {w.simulation}
            </span>
          ) : null}
        </div>
      ) : null}
      <header className={s.head}>
        <h1 ref={titleRef} tabIndex={-1} className={s.title}>
          {title}
        </h1>
      </header>
      {children}
    </div>
  );
}

function Unavailable({ w, here }: { w: AssistanceWords; here: HomeBoxHere }) {
  return (
    <>
      <Notice icon={LockKeyhole} data="unavailable">
        {w.state.unavailable}
      </Notice>
      <div className={cx(s.actions, a.actions)}>
        <Link to={`${here.base}/rooms` as never} className={s.button}>
          <Icon icon={Armchair} size={18} />
          {w.act.rooms}
        </Link>
      </div>
    </>
  );
}

/** A button of the journey: it sends its command, and waits while another request is on its way. */
function Act({
  run,
  command,
  state,
  icon,
  primary,
  push,
  children,
  buttonRef,
  write = true,
}: {
  run: Run;
  command: AssistanceCommand;
  state: AssistanceJourneyState;
  icon?: LucideIcon;
  primary?: boolean;
  push?: boolean;
  children: ReactNode;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** Whether it needs the session (every button but those that only move on this page). */
  write?: boolean;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={cx(s.button, primary && s.primary, push && a.push)}
      onClick={() => void run(command)}
      disabled={state.busy !== null || (write && !state.online)}
      data-assistance-do={command.kind === 'ask' ? command.ask : command.kind}
    >
      {icon ? <Icon icon={icon} size={18} /> : null}
      {children}
    </button>
  );
}

function Actions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx(s.actions, a.actions, className)}>{children}</div>;
}

function Journey({
  here,
  state,
  run,
  w,
  o,
  role,
}: {
  here: HomeBoxHere;
  state: AssistanceJourneyState;
  run: Run;
  w: AssistanceWords;
  o: HomeViewOptions;
  role: string | null;
}) {
  const navigate = useNavigate();
  const manager = assistanceManager(role);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const checkRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const { said, say } = useAnnouncer();
  const screen = state.screen;
  const title = titleOf(w, state);

  // Each new screen: its heading takes focus and what changed is said.
  const announce = spokenOf(w, state);
  const turn = state.turn;
  const announceRef = useRef(announce);
  announceRef.current = announce;
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new screen moves focus
  useEffect(() => {
    if (turn < 2 && screen.kind === 'loading') return;
    titleRef.current?.focus({ preventScroll: true });
    titleRef.current?.closest(`.${a.scroll}`)?.scrollTo?.(0, 0);
    if (announceRef.current) say(announceRef.current);
  }, [turn]);

  // An expired or changed review: say so, and a focused decision moves to Check again.
  const expired =
    screen.kind === 'permission'
      ? screen.expired
      : screen.kind === 'proposal' || screen.kind === 'manualReview'
        ? Boolean(screen.expired)
        : false;
  const saidKey = state.said;
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per change
  useEffect(() => {
    if (!saidKey) return;
    say(
      saidKey === 'error' ? w.state.error : saidKey === 'changed' ? w.proposal.changed : w.proposal.expired,
    );
  }, [saidKey, expired]);
  // The decision's buttons give way to Check again: focus that was on them (or that a busy button dropped) moves there,
  // and focus anywhere else on the page stays where the person put it.
  // Check again can take focus once the request that found the change has finished.
  const idle = state.busy === null;
  useEffect(() => {
    if (!expired || !idle) return;
    const active = document.activeElement;
    if (!active || active === document.body || panelRef.current?.contains(active)) checkRef.current?.focus();
  }, [expired, idle]);

  useEffect(() => {
    if (screen.kind === 'left') void navigate({ to: `${here.base}/routines` as never });
  }, [screen.kind, navigate, here.base]);

  const locked = screen.kind === 'locked';
  const simulation = !locked;
  const back = !locked && screen.kind !== 'unavailable';
  const offline = !state.online && !locked && screen.kind !== 'error' && screen.kind !== 'loading';

  const ctx: Ctx = { w, o, here, state, run, manager, checkRef, panelRef, openerRef };

  return (
    <Frame w={w} here={here} title={title} back={back} simulation={simulation} titleRef={titleRef}>
      {offline ? (
        <Notice icon={WifiOff} data="offline">
          {w.state.offline}
        </Notice>
      ) : null}
      {state.said === 'error' && !offline ? (
        <Notice icon={WifiOff} data="no-reply" role="alert">
          {w.state.error}
        </Notice>
      ) : null}
      <Screen ctx={ctx} />
      <Announcer said={said} />
      <Confirm ctx={ctx} />
    </Frame>
  );
}

interface Ctx {
  w: AssistanceWords;
  o: HomeViewOptions;
  here: HomeBoxHere;
  state: AssistanceJourneyState;
  run: Run;
  manager: boolean;
  checkRef: RefObject<HTMLButtonElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  openerRef: RefObject<HTMLButtonElement | null>;
}

function titleOf(w: AssistanceWords, state: AssistanceJourneyState): string {
  const screen = state.screen;
  switch (screen.kind) {
    case 'locked':
      return 'Whombat Home';
    case 'proposal':
      return w.proposal.title;
    case 'form':
      return w.manual.title;
    case 'manualReview':
      return w.manual.reviewTitle;
    case 'saved':
      return state.routine?.enabled ? w.saved.on : w.saved.off;
    default:
      return w.title;
  }
}

const NOTICE_WORDS = (w: AssistanceWords) =>
  ({
    ended: [w.notice.ended, w.notice.endedDetail],
    noThanks: [w.notice.ended, w.notice.noThanks],
    declined: [w.notice.declined, w.notice.declinedDetail],
    waiting: [w.notice.waiting, w.notice.waitingDetail],
    saveUnknown: [w.notice.saveUnknown, w.notice.saveUnknownDetail],
    ruleUnknown: [w.notice.ruleUnknown, w.notice.ruleUnknownDetail],
    removed: [w.notice.removed, w.notice.removedDetail],
    notSaved: [w.notice.notSaved, w.notice.notSavedDetail],
  }) as const;

/** What a screen reader hears beside the new heading. */
function spokenOf(w: AssistanceWords, state: AssistanceJourneyState): string | null {
  const screen = state.screen;
  switch (screen.kind) {
    case 'locked':
      return w.state.locked;
    case 'error':
      return screen.offline ? w.state.offline : w.state.error;
    case 'notice':
      return NOTICE_WORDS(w)[screen.notice][0];
    case 'saved':
      return titleOf(w, state);
    default:
      return null;
  }
}

function Screen({ ctx }: { ctx: Ctx }) {
  const { w, here, state, run } = ctx;
  const screen = state.screen;
  switch (screen.kind) {
    case 'loading':
      return (
        <Notice icon={RefreshCw} data="loading" role="status">
          {w.state.loading}
        </Notice>
      );
    case 'error':
      return (
        <Notice
          icon={WifiOff}
          data={screen.offline ? 'offline' : 'error'}
          action={
            <Act run={run} command={{ kind: 'open' }} state={state} write={false}>
              {w.act.retry}
            </Act>
          }
        >
          {screen.offline ? w.state.offline : w.state.error}
        </Notice>
      );
    case 'unavailable':
      return <Unavailable w={w} here={here} />;
    case 'unverified':
      return (
        <div className={s.column} data-assistance="unverified">
          <Notice icon={CircleAlert}>{w.state.unverified}</Notice>
          <Alternatives ctx={ctx} canCreate={false} />
        </div>
      );
    case 'paused':
      return (
        <div className={s.column} data-assistance="paused">
          <Notice icon={CirclePause}>{w.pause.restore}</Notice>
          <Alternatives ctx={ctx} canCreate={false} />
        </div>
      );
    case 'locked':
      return (
        <Notice icon={LockKeyhole} data="locked" role="alert">
          {w.state.locked}
        </Notice>
      );
    case 'permission':
      return <Permission ctx={ctx} light={screen.light} expired={screen.expired} />;
    case 'report':
      return <Report ctx={ctx} report={screen.report} />;
    case 'proposal':
      return (
        <Proposal ctx={ctx} report={screen.report} proposal={screen.proposal} expired={screen.expired} />
      );
    case 'form':
      return (
        <Editor
          key={state.turn}
          ctx={ctx}
          light={screen.light}
          draft={screen.draft}
          invalid={screen.invalid}
        />
      );
    case 'manualReview':
      return <ManualReview ctx={ctx} />;
    case 'saved':
      return <Saved ctx={ctx} />;
    case 'notice':
      return <Outcome ctx={ctx} />;
    default:
      return null;
  }
}

/* Parts ---------------------------------------------------------------------------------------------------------- */

function Hero({
  kicker,
  title,
  children,
  extra,
  data,
}: {
  kicker: string;
  title: string;
  children: ReactNode;
  extra?: ReactNode;
  data: string;
}) {
  return (
    <section className={cx(s.hero, a.hero)} data-assistance-hero={data}>
      <div className={cx(s.heroCopy, a.heroCopy)}>
        <div className={cx(s.kicker, s.warnKicker)}>
          <Icon icon={LampFloor} size={16} />
          {kicker}
        </div>
        <h2 className={s.heroTitle}>{title}</h2>
        <p>{children}</p>
        {extra}
      </div>
      <EveningNook className={a.evening} />
    </section>
  );
}

/** “Your permission”: the light and until when, and Stop using my choices. */
function Access({ ctx }: { ctx: Ctx }) {
  const { w, o, state, run } = ctx;
  const grant = state.grant;
  if (!grant) return null;
  return (
    <Card
      title={w.access.title}
      extra={<Tag tone="sage">{w.access.on}</Tag>}
      className={cx(a.permission, a.bottom)}
      data="permission"
    >
      <p className={a.scope}>
        <Icon icon={LampFloor} size={17} />
        {assistanceScope(w, grant.light)} · {assistanceUntil(w, grant.expires, o)}
      </p>
      <p>{w.access.detail}</p>
      <Actions>
        <Act run={run} command={{ kind: 'withdraw' }} state={state} icon={LockKeyhole}>
          {w.act.withdraw}
        </Act>
      </Actions>
    </Card>
  );
}

/** “Do it yourself”: the room's ordinary controls, and a routine made by hand where Home permits it. */
function Alternatives({ ctx, canCreate }: { ctx: Ctx; canCreate: boolean }) {
  const { w, here, state, run, manager } = ctx;
  const make = manager && canCreate && !state.routine && !state.blocked && state.light !== null;
  return (
    <Card title={w.entry.manual} data="manual">
      <Row
        icon={Armchair}
        title={w.entry.controls}
        detail={w.entry.wallSwitch}
        href={`${here.base}/rooms`}
        data="rooms"
      />
      {make ? (
        <Row
          icon={CalendarClock}
          title={w.entry.make}
          detail={w.entry.makeDetail}
          onClick={() => void run({ kind: 'manual' })}
          data="make"
        />
      ) : null}
    </Card>
  );
}

function Decision({ ctx, report }: { ctx: Ctx; report: AssistanceReport }) {
  const { w } = ctx;
  const v = assistanceDecisionView(w, report.decision);
  if (v.kind === 'unknown')
    return (
      <Card title={v.title} data="decision">
        <Row icon={CircleHelp} title={v.label} detail={v.text} data="unknown" />
      </Card>
    );
  return (
    <Card title={v.title} data="decision">
      <dl className={a.facts} data-assistance-facts={v.waiting ? 'waiting' : 'settled'}>
        {v.facts.map((f) => (
          <div key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>
      <p>{v.note}</p>
    </Card>
  );
}

function Schedule({
  w,
  light,
  plan,
  level = 2,
}: {
  w: AssistanceWords;
  light: AssistanceLight;
  plan: AssistancePlan;
  level?: 2 | 3;
}) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <>
      <div className={a.scheduleHead}>
        <Mark icon={LampFloor} tone="amber" />
        <div>
          <div className={s.kicker}>{light.room}</div>
          <Heading className={a.planTitle}>{light.name}</Heading>
        </div>
      </div>
      <div className={a.timing} data-assistance-timing={plan.at}>
        <Icon icon={Clock3} size={24} />
        <strong>{plan.at}</strong>
        <span>{assistancePlanLine(w, plan)}</span>
      </div>
      <Row icon={Users} title={w.plan.skips} detail={w.plan.onlyLight} />
      <Row icon={ShieldCheck} title={w.plan.manualFirst} detail={w.plan.hold} />
    </>
  );
}

/** The decision's buttons, or once the review expired the note and Check again in their place. */
function DecisionPanel({
  ctx,
  expired,
  leave,
  children,
}: {
  ctx: Ctx;
  expired: 'expired' | 'changed' | null;
  leave: ReactNode;
  children: ReactNode;
}) {
  const { w, state, run, checkRef, panelRef } = ctx;
  return (
    <div ref={panelRef} className={a.decision} data-assistance-decision={expired ?? 'open'}>
      {expired ? (
        <>
          <div className={a.note}>
            <Notice icon={Clock3} data={expired}>
              {expired === 'changed' ? w.proposal.changed : w.proposal.expired}
            </Notice>
          </div>
          <Actions>
            {leave}
            <Act run={run} command={{ kind: 'check' }} state={state} icon={RefreshCw} buttonRef={checkRef}>
              {w.act.check}
            </Act>
          </Actions>
        </>
      ) : (
        children
      )}
    </div>
  );
}

/* Screens -------------------------------------------------------------------------------------------------------- */

function Permission({ ctx, light, expired }: { ctx: Ctx; light: AssistanceLight; expired: boolean }) {
  const { w, state, run, manager } = ctx;
  const p = w.permission;
  return (
    <div data-assistance="permission">
      <Hero kicker={`${light.room} · ${p.helpOff}`} title={light.name} data="permission">
        {manager ? p.aboutManager : p.aboutMember}
      </Hero>
      <div className={cx(s.columns, a.explain)}>
        <div className={s.column}>
          <Card title={p.privacy} data="privacy">
            <Row icon={LockKeyhole} tone="sage" title={p.justYou} detail={p.justYouDetail} />
          </Card>
          <Alternatives ctx={ctx} canCreate />
        </div>
        <div className={s.column}>
          <Card title={p.use} className={a.bottom} data="use">
            <Row icon={Power} tone="lilac" title={p.choices} detail={p.choicesDetail} />
            <Row icon={History} title={p.last} detail={p.lastDetail} />
            <Row icon={Clock3} title={p.days} detail={p.daysDetail} />
            <DecisionPanel
              ctx={ctx}
              expired={expired ? 'expired' : null}
              leave={
                <Act run={run} command={{ kind: 'noThanks' }} state={state} write={false}>
                  {w.act.noThanks}
                </Act>
              }
            >
              <Actions>
                <Act run={run} command={{ kind: 'noThanks' }} state={state} write={false}>
                  {w.act.noThanks}
                </Act>
                <Act run={run} command={{ kind: 'allow' }} state={state} primary push>
                  {w.act.allow}
                </Act>
              </Actions>
            </DecisionPanel>
          </Card>
        </div>
      </div>
    </div>
  );
}

function Report({ ctx, report }: { ctx: Ctx; report: AssistanceReport }) {
  const { w, state, run, manager } = ctx;
  return (
    <div data-assistance="report" data-assistance-conflict={report.conflict ?? 'none'}>
      <Hero
        kicker={report.light.room}
        title={report.light.name}
        data="report"
        extra={
          <Actions>
            <Act run={run} command={{ kind: 'check' }} state={state} icon={RefreshCw}>
              {w.act.check}
            </Act>
          </Actions>
        }
      >
        {assistanceReason(w, report, manager)}
      </Hero>
      <div className={s.columns}>
        <div className={s.column}>
          <Decision ctx={ctx} report={report} />
          <Alternatives ctx={ctx} canCreate={report.conflict !== 'another_routine'} />
        </div>
        <div className={s.column}>
          <Access ctx={ctx} />
        </div>
      </div>
    </div>
  );
}

function Proposal({
  ctx,
  report,
  proposal,
  expired,
}: {
  ctx: Ctx;
  report: AssistanceReport;
  proposal: AssistanceProposal;
  expired: 'expired' | 'changed' | null;
}) {
  const { w, state, run } = ctx;
  const why = assistanceWhy(w, proposal);
  return (
    <div className={cx(s.columns, a.explain)} data-assistance="proposal">
      <div className={s.column}>
        <Card title={why.title} data="why">
          <Row icon={CalendarDays} tone="lilac" title={why.days} detail={why.detail} />
          <p>{why.explain}</p>
        </Card>
        <Decision ctx={ctx} report={report} />
      </div>
      <div className={s.column}>
        <section className={cx(s.card, a.plan)} data-household-card="plan">
          <Schedule w={w} light={report.light} plan={proposal.plan} />
          <p className={a.effect}>{w.proposal.effect}</p>
          <DecisionPanel
            ctx={ctx}
            expired={expired}
            leave={
              <Act run={run} command={{ kind: 'decline' }} state={state}>
                {w.act.decline}
              </Act>
            }
          >
            <p className={a.limit}>
              <Icon icon={Clock3} size={16} />
              {w.proposal.limit}
            </p>
            <Actions>
              <Act run={run} command={{ kind: 'decline' }} state={state}>
                {w.act.decline}
              </Act>
              <Act run={run} command={{ kind: 'edit' }} state={state} icon={SlidersHorizontal}>
                {w.act.edit}
              </Act>
              <Act run={run} command={{ kind: 'save' }} state={state} primary push>
                {w.act.save}
              </Act>
            </Actions>
          </DecisionPanel>
        </section>
        <Access ctx={ctx} />
      </div>
    </div>
  );
}

function Editor({
  ctx,
  light,
  draft,
  invalid,
}: {
  ctx: Ctx;
  light: AssistanceLight;
  draft: AssistancePlan;
  invalid: boolean;
}) {
  const { w, state, run } = ctx;
  const [at, setAt] = useState(draft.at);
  const [days, setDays] = useState<AssistanceDays>(draft.days);
  const [on, setOn] = useState(draft.on);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run({ kind: 'submit', plan: { at, days, on } });
  };
  const errorId = 'assistance-time-error';
  return (
    <div className={s.columns} data-assistance="form">
      <div className={s.column}>
        <form className={cx(s.card, a.plan, a.form)} onSubmit={submit} data-assistance-form="" noValidate>
          <div className={cx(s.kicker)}>
            <Icon icon={Armchair} size={16} />
            {light.room}
          </div>
          <h2 className={a.planTitle}>{light.name}</h2>
          <label className={a.field}>
            {w.manual.time}
            <input
              type="time"
              name="at"
              required
              value={at}
              onChange={(e) => setAt(e.target.value)}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? errorId : undefined}
            />
          </label>
          {invalid ? (
            <p id={errorId} className={a.fieldError} role="alert">
              {w.manual.badTime}
            </p>
          ) : null}
          <label className={a.field}>
            {w.manual.repeat}
            <select name="days" value={days} onChange={(e) => setDays(e.target.value as AssistanceDays)}>
              {ASSISTANCE_DAYS.map((d) => (
                <option key={d} value={d}>
                  {assistanceDaysWord(w, d)}
                </option>
              ))}
            </select>
          </label>
          <label className={a.field}>
            {w.manual.action}
            <select name="power" value={on ? 'on' : 'off'} onChange={(e) => setOn(e.target.value === 'on')}>
              <option value="off">{w.act.turnOff}</option>
              <option value="on">{w.act.turnOn}</option>
            </select>
          </label>
          <Row icon={Users} title={w.plan.skips} detail={w.plan.hold} />
          <p className={a.effect}>{w.manual.checks}</p>
          <Actions>
            <Act run={run} command={{ kind: 'abandon' }} state={state} write={false}>
              {w.act.cancel}
            </Act>
            <button
              type="submit"
              className={cx(s.button, s.primary, a.push)}
              disabled={state.busy !== null || !state.online}
              data-assistance-do="submit"
            >
              {w.act.review}
            </button>
          </Actions>
        </form>
      </div>
      <div className={s.column}>
        {state.grant ? (
          <Card title={w.manual.own} data="own">
            <p>{w.manual.ownDetail}</p>
          </Card>
        ) : null}
        <Access ctx={ctx} />
        <Alternatives ctx={ctx} canCreate={false} />
      </div>
    </div>
  );
}

function ManualReview({ ctx }: { ctx: Ctx }) {
  const { w, state, run } = ctx;
  const screen = state.screen;
  if (screen.kind !== 'manualReview') return null;
  return (
    <div className={s.columns} data-assistance="manualReview">
      <div className={s.column}>
        <section className={cx(s.card, a.plan)} data-household-card="plan">
          <Schedule w={w} light={screen.light} plan={screen.draft} />
          <p className={a.effect}>{w.manual.draftOnly}</p>
          {screen.conflict ? (
            <div className={a.note}>
              <Notice icon={CirclePause} data={screen.conflict}>
                {screen.conflict === 'another_routine' ? w.report.conflict : w.state.unverified}
              </Notice>
            </div>
          ) : null}
          <DecisionPanel
            ctx={ctx}
            expired={screen.expired}
            leave={
              <Act run={run} command={{ kind: 'decline' }} state={state}>
                {w.act.cancel}
              </Act>
            }
          >
            <p className={a.limit}>
              <Icon icon={Clock3} size={16} />
              {w.proposal.limit}
            </p>
            <Actions>
              <Act run={run} command={{ kind: 'decline' }} state={state}>
                {w.act.cancel}
              </Act>
              <Act run={run} command={{ kind: 'edit' }} state={state} icon={SlidersHorizontal}>
                {w.act.edit}
              </Act>
              {screen.conflict ? null : (
                <Act run={run} command={{ kind: 'save' }} state={state} primary push>
                  {w.act.save}
                </Act>
              )}
            </Actions>
          </DecisionPanel>
        </section>
      </div>
      <div className={s.column}>
        <Access ctx={ctx} />
        <Alternatives ctx={ctx} canCreate={false} />
      </div>
    </div>
  );
}

function Saved({ ctx }: { ctx: Ctx }) {
  const { w, state, run, openerRef } = ctx;
  const routine = state.routine;
  if (!routine) return null;
  const blocked = state.blocked;
  const status =
    blocked === 'restore' ? w.saved.restore : routine.enabled ? w.saved.onDetail : w.saved.offDetail;
  const ask = (which: AssistanceAsk, icon: LucideIcon | undefined, label: string, primary: boolean) => (
    <button
      type="button"
      className={cx(s.button, primary && s.primary, primary && a.push)}
      onClick={(event) => {
        openerRef.current = event.currentTarget;
        void run({ kind: 'ask', ask: which });
      }}
      disabled={state.busy !== null || !state.online}
      data-assistance-do={which}
    >
      {icon ? <Icon icon={icon} size={18} /> : null}
      {label}
    </button>
  );
  return (
    <div
      className={s.columns}
      data-assistance="saved"
      data-assistance-routine={routine.enabled ? 'on' : 'off'}
    >
      <div className={s.column}>
        <section className={cx(s.card, a.plan)} data-household-card="plan">
          <Schedule w={w} light={routine.light} plan={routine.plan} />
          <p className={a.effect}>{status}</p>
          {blocked ? (
            <div className={a.note}>
              <Notice
                icon={CirclePause}
                data={`blocked-${blocked}`}
                action={
                  <Act run={run} command={{ kind: 'check' }} state={state} icon={RefreshCw}>
                    {w.act.check}
                  </Act>
                }
              >
                {assistanceBlockText(w, blocked)}
              </Notice>
            </div>
          ) : null}
          <Actions>
            {!routine.enabled && blocked !== 'restore' ? ask('remove', undefined, w.act.remove, false) : null}
            {blocked
              ? null
              : routine.enabled
                ? ask('disable', Power, w.act.disable, false)
                : ask('enable', Play, w.act.enable, true)}
          </Actions>
        </section>
      </div>
      <div className={s.column}>
        {state.grant ? (
          <Access ctx={ctx} />
        ) : (
          <Card title={w.title} data="help-off">
            <Row icon={LockKeyhole} tone="sage" title={w.saved.helpOff} detail={w.saved.helpOffDetail} />
          </Card>
        )}
        <Alternatives ctx={ctx} canCreate={false} />
      </div>
    </div>
  );
}

function Outcome({ ctx }: { ctx: Ctx }) {
  const { w, state, run } = ctx;
  const screen = state.screen;
  if (screen.kind !== 'notice') return null;
  const [title, detail] = NOTICE_WORDS(w)[screen.notice];
  const pending =
    screen.notice === 'waiting' || screen.notice === 'saveUnknown' || screen.notice === 'ruleUnknown';
  const extra =
    screen.notice === 'waiting' ? (
      <Actions>
        <Act run={run} command={{ kind: 'readStatus' }} state={state} icon={RefreshCw}>
          {w.act.check}
        </Act>
      </Actions>
    ) : screen.notice === 'saveUnknown' || screen.notice === 'ruleUnknown' ? (
      <Actions>
        <Act run={run} command={{ kind: 'readRules' }} state={state} icon={RefreshCw}>
          {w.act.checkRoutines}
        </Act>
      </Actions>
    ) : screen.notice === 'ended' && state.routine ? (
      <Actions>
        <Act run={run} command={{ kind: 'detail' }} state={state} write={false}>
          {w.act.viewRoutine}
        </Act>
      </Actions>
    ) : null;
  const room = state.light?.room ?? state.grant?.light.room ?? '';
  return (
    <div data-assistance="notice" data-assistance-notice={screen.notice}>
      <Hero kicker={room} title={title} data="notice" extra={extra}>
        {detail}
      </Hero>
      {state.grant ? (
        <div className={s.columns}>
          <div className={s.column}>
            <Access ctx={ctx} />
          </div>
          <div className={s.column}>
            <Alternatives ctx={ctx} canCreate />
          </div>
        </div>
      ) : pending ? null : (
        <div className={s.columns}>
          <div className={s.column}>
            <Alternatives ctx={ctx} canCreate />
          </div>
        </div>
      )}
    </div>
  );
}

/** The saved routine's own confirmation: Cancel first, Escape closes without acting, focus goes back. */
function Confirm({ ctx }: { ctx: Ctx }) {
  const { w, state, run, openerRef } = ctx;
  const which = state.ask;
  const routine = state.routine;
  const open = Boolean(which && routine && state.screen.kind === 'saved');
  const titles: Record<AssistanceAsk, [string, string, string]> = {
    enable: [w.ask.enable, w.ask.enableDetail, w.act.turnOn],
    disable: [w.ask.disable, w.ask.disableDetail, w.act.turnOff],
    remove: [w.ask.remove, w.ask.removeDetail, w.act.removeConfirm],
  };
  const [title, effect, confirm] = which ? titles[which] : ['', '', ''];
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? null : void run({ kind: 'close' }))}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay}>
          <Dialog.Content
            className={cx(s.sheet, a.ask)}
            aria-describedby={undefined}
            data-assistance-ask={which ?? ''}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement)
                .querySelector<HTMLButtonElement>('[data-assistance-cancel]')
                ?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = openerRef.current?.isConnected ? openerRef.current : null;
              if (target) target.focus();
              else document.querySelector<HTMLElement>('[data-assistance-page] h1')?.focus();
            }}
          >
            {routine ? (
              <>
                <Dialog.Title className={s.sheetTitle}>{title}</Dialog.Title>
                <p>{w.simulation}</p>
                <Schedule w={w} light={routine.light} plan={routine.plan} level={3} />
                <p>
                  {effect} {w.ask.stays}
                </p>
                <div className={cx(s.actions, s.sheetActions)}>
                  <button
                    type="button"
                    className={s.button}
                    onClick={() => void run({ kind: 'close' })}
                    data-assistance-cancel=""
                  >
                    {w.act.cancel}
                  </button>
                  <button
                    type="button"
                    className={cx(s.button, s.primary)}
                    onClick={() => void run({ kind: 'confirm' })}
                    disabled={state.busy !== null || !state.online}
                    data-assistance-confirm=""
                  >
                    {confirm}
                  </button>
                </div>
              </>
            ) : null}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
