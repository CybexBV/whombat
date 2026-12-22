/**
 * The steps before the alarm can be live, on the web, for the owner at home or over the box's own Link (Home API 2.59):
 * one step at a time with where they are, what still waits, and first of all that until the last one the alarm only
 * rehearses. Nobody hands in a review or opens the release here: those two steps say how it is and have no button. Going
 * live takes all four agreements and the owner's passkey. Every word comes from `alarmLive.ts`.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AlarmSetup,
  fillWords,
  HOME_ALARM_STEP_IDS,
  type HomeAlarmAccess,
  type HomeAlarmFindingPart,
  type HomeAlarmFindingView,
  type HomeAlarmStepId,
  type HomeAlarmStepsView,
  homeAlarmLiveWords,
  homeAlarmStepRefusal,
  homeAlarmStepsView,
  homeAlarmTerms,
  homeAlarmWords,
  homeAppErrorText,
} from '@whombat/client/home-box-app';
import { homeAlarmTouch, useHomeAlarmChecks } from '@whombat/client/home-box-app/react';
import {
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  LockKeyhole,
  type LucideIcon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { PASSKEYS } from '../../managed/passkeyEnv';
import { pageHomePasskeyRpId } from '../homeBoxApp/passkey';
import type { HomeAlarmPlace } from './HomeAlarm';
import a from './HomeAlarm.module.css';
import c from './HomeAlarmLive.module.css';
import { Choice, Choices } from './HomeAlarmSetupSheets';
import { Button, Card, Notice, Row, Tag } from './householdParts';

type W = ReturnType<typeof homeAlarmLiveWords>;
type Checks = ReturnType<typeof useHomeAlarmChecks>;

const STATE_ICON: Record<HomeAlarmStepsView['steps'][number]['state'], LucideIcon> = {
  done: CircleCheck,
  todo: Circle,
  failed: CircleAlert,
  blocked: LockKeyhole,
};

export function HomeAlarmSteps({
  place,
  access,
  setup,
  people,
  onFix,
  onClose,
  o,
}: {
  place: HomeAlarmPlace;
  access: HomeAlarmAccess;
  setup: AlarmSetup | null;
  people: ReadonlyMap<string, string>;
  /** Opens the part of the setup a finding is about. */
  onFix: (part: HomeAlarmFindingPart) => void;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const w = homeAlarmLiveWords(o.locale);
  const checks = useHomeAlarmChecks(place.app, access, o);
  const [at, setAt] = useState<HomeAlarmStepId | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // Each screen starts at its own title, for the eye and for a screen reader.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per screen
  useEffect(() => {
    title.current?.focus();
    title.current?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);
  const names = useMemo(() => {
    const items = setup
      ? [...setup.partitions, ...setup.zones, ...setup.sirens, ...setup.access, ...(setup.sounders ?? [])]
      : [];
    const byId = new Map(items.map((x) => [x.id, x.name]));
    return { item: (_kind: string, id: string) => byId.get(id), person: (id: string) => people.get(id) };
  }, [setup, people]);
  const view = checks.checks ? homeAlarmStepsView(checks.checks, names, o) : null;
  const go = (to: HomeAlarmStepId | null) => {
    checks.dismiss();
    setAt(to);
  };
  const step = at && view ? view.steps.find((s) => s.id === at) : null;
  const next = step ? HOME_ALARM_STEP_IDS[step.n] : undefined;
  return (
    <Card
      title={view?.released ? w.steps.title : w.steps.open}
      data="alarm-steps"
      extra={
        view?.live && !view.drifted ? (
          <Tag tone="sage">{w.tag.on}</Tag>
        ) : view?.left ? (
          <Tag tone={view.live ? 'amber' : 'lilac'}>{view.left}</Tag>
        ) : undefined
      }
    >
      {view?.live ? (
        <Notice icon={ShieldCheck} data="alarm-steps-live">
          {view.live}
        </Notice>
      ) : (
        // Never mistaken for protection: this stands on every step.
        <Notice icon={ShieldAlert} tone="warn" data="alarm-steps-rehearses">
          {w.steps.rehearses}
        </Notice>
      )}
      {view?.drifted ? (
        <Notice icon={ShieldAlert} tone="warn" data="alarm-steps-drifted">
          {view.drifted}
        </Notice>
      ) : null}
      {checks.state.status === 'problem' ? (
        <Notice icon={CircleAlert} tone="bad" role="alert" data="alarm-steps-problem">
          {checks.state.text}
        </Notice>
      ) : null}
      {checks.error || checks.refused ? (
        <Notice
          icon={WifiOff}
          role="alert"
          data="alarm-steps-failed"
          action={<Button onClick={checks.readAgain}>{homeAlarmWords(o.locale).readAgain}</Button>}
        >
          {checks.refused ? homeAlarmStepRefusal(checks.refused, o) : homeAppErrorText(checks.error, o)}
        </Notice>
      ) : !view ? (
        <Notice icon={RefreshCw} role="status" data="alarm-steps-loading">
          {w.steps.loading}
        </Notice>
      ) : step ? (
        <div data-alarm-step={step.id}>
          <p className={c.of}>
            {fillWords(w.steps.of, { n: String(step.n), total: String(view.steps.length) })} ·{' '}
            {step.stateText}
          </p>
          <h3 ref={title} tabIndex={-1} className={a.sub}>
            {step.title}
          </h3>
          <StepBody id={step.id} view={view} checks={checks} place={place} w={w} onFix={onFix} o={o} />
          <div className={cx(a.actions, c.save)}>
            <Button onClick={() => go(null)}>{w.steps.all}</Button>
            {next ? <Button onClick={() => go(next)}>{w.steps.next}</Button> : null}
          </div>
        </div>
      ) : (
        <>
          {view.live || view.released ? null : (
            <Notice icon={LockKeyhole} data="alarm-steps-shut">
              {view.notYet}
            </Notice>
          )}
          <ol className={c.steps} data-alarm-steps-list="">
            {view.steps.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className={c.step}
                  aria-current={s.id === view.at ? 'step' : undefined}
                  onClick={() => go(s.id)}
                >
                  <Icon
                    icon={STATE_ICON[s.state]}
                    size={20}
                    className={s.state === 'done' ? c.done : s.state === 'failed' ? c.stop : c.todo}
                  />
                  <span className={c.stepName}>
                    {s.n}. {s.title}
                  </span>
                  <span className={c.stepState}>{s.stateText}</span>
                  <Icon icon={ChevronRight} size={16} />
                </button>
              </li>
            ))}
          </ol>
          <div className={a.actions}>
            <Button primary onClick={() => go(view.at)}>
              {w.steps.next}
            </Button>
            <Button onClick={onClose}>{w.steps.close}</Button>
          </div>
        </>
      )}
    </Card>
  );
}

function Findings({
  title,
  all,
  bad,
  w,
  onFix,
}: {
  title: string;
  all: readonly HomeAlarmFindingView[];
  bad: boolean;
  w: W;
  onFix: (part: HomeAlarmFindingPart) => void;
}) {
  if (!all.length) return null;
  return (
    <>
      <h4 className={a.label}>{title}</h4>
      {all.map((f) => (
        <Notice
          key={f.key}
          icon={CircleAlert}
          tone={bad ? 'bad' : 'warn'}
          data={bad ? 'alarm-stop' : 'alarm-warn'}
          action={
            f.part ? (
              <Button label={`${w.steps.fix} · ${f.text}`} onClick={() => onFix(f.part)}>
                {w.steps.fix}
              </Button>
            ) : undefined
          }
        >
          {f.text}
        </Notice>
      ))}
    </>
  );
}

function StepBody({
  id,
  view,
  checks,
  place,
  w,
  onFix,
  o,
}: {
  id: HomeAlarmStepId;
  view: HomeAlarmStepsView;
  checks: Checks;
  place: HomeAlarmPlace;
  w: W;
  onFix: (part: HomeAlarmFindingPart) => void;
  o: HomeViewOptions;
}): ReactNode {
  const busy = checks.state.status === 'sending' || !place.connected;
  const sending = checks.state.status === 'sending' ? w.steps.sending : null;
  const say = (text: string) => <p className={a.note}>{text}</p>;
  switch (id) {
    case 'setup':
      return view.stops.length || view.warns.length ? (
        <>
          <Findings title={w.steps.stops} all={view.stops} bad w={w} onFix={onFix} />
          <Findings title={w.steps.warns} all={view.warns} bad={false} w={w} onFix={onFix} />
        </>
      ) : (
        say(w.steps.clean)
      );
    case 'walk':
      return (
        <>
          {say(w.walk.line)}
          <p className={a.note} role="status">
            <strong>{view.walk.done ? w.walk.done : view.walk.count}</strong>
            {view.walk.running ? ` · ${view.walk.running}` : ''}
          </p>
          <ul className={a.list} data-alarm-walk="">
            {view.walk.zones.map((z) => (
              <li key={z.id} className={c.tick} data-alarm-walk-zone={z.seen}>
                <Icon
                  icon={z.seen === 'todo' ? Circle : Check}
                  size={20}
                  className={z.seen === 'seen' ? c.done : c.todo}
                />
                <span>
                  <strong>{z.name}</strong>
                  <span className={cx(a.note, a.muted)}>{` · ${z.line}`}</span>
                </span>
              </li>
            ))}
          </ul>
          {view.walk.running ? say(w.walk.stuck) : null}
          <div className={a.actions}>
            <Button
              primary={!view.walk.running && !view.walk.done}
              disabled={busy}
              onClick={() => void checks.evidence({ do: 'walk', on: !view.walk.running })}
            >
              {sending ?? (view.walk.running ? w.walk.stop : view.walk.done ? w.walk.again : w.walk.start)}
            </Button>
          </div>
        </>
      );
    case 'alerts':
      return (
        <>
          {say(w.alerts.line)}
          {view.alerts.sent ? say(view.alerts.sent) : null}
          {view.alerts.people.length ? (
            <ul className={a.list} data-alarm-alerts="">
              {view.alerts.people.map((p) => (
                <li key={p.person} className={c.tick} data-alarm-alert={p.state}>
                  <Icon
                    icon={p.state === 'opened' ? Check : p.state === 'waiting' ? Circle : CircleAlert}
                    size={20}
                    className={p.state === 'opened' ? c.done : p.state === 'waiting' ? c.todo : c.stop}
                  />
                  <span className={a.note}>{p.line}</span>
                </li>
              ))}
            </ul>
          ) : (
            say(w.alerts.nobody)
          )}
          <div className={a.actions}>
            <Button
              primary={!view.alerts.sent}
              disabled={busy || !view.alerts.people.length}
              onClick={() => void checks.evidence({ do: 'alerts' })}
            >
              {sending ?? (view.alerts.sent ? w.alerts.again : w.alerts.send)}
            </Button>
          </div>
        </>
      );
    case 'handback':
      return <Handback view={view} checks={checks} busy={busy} sending={sending} w={w} />;
    case 'sirens':
      return <Sirens view={view} checks={checks} busy={busy} w={w} />;
    case 'review':
      return say(view.review);
    case 'release':
      return say(view.release);
    case 'enable':
      return <Enable view={view} checks={checks} place={place} busy={busy} sending={sending} w={w} o={o} />;
  }
}

function Handback({
  view,
  checks,
  busy,
  sending,
  w,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  busy: boolean;
  sending: string | null;
  w: W;
}) {
  const name = useId();
  const [before, setBefore] = useState<'panel' | 'home_assistant' | 'none' | null>(null);
  const h = view.handback;
  if (h.stage === 'away')
    return (
      <>
        <Notice icon={ShieldAlert} tone="warn" data="alarm-handback-off">
          {w.handback.off}
        </Notice>
        <p>
          <strong>{h.before === 'none' ? w.handback.askNone : w.handback.ask}</strong>
        </p>
        {h.from ? <p className={a.note}>{h.from}</p> : null}
        <div className={a.actions}>
          <Button
            primary
            disabled={busy || h.from !== null}
            onClick={() => void checks.evidence({ do: 'handback_done', passed: true })}
          >
            {sending ?? w.handback.yes}
          </Button>
          <Button
            disabled={busy || h.from !== null}
            onClick={() => void checks.evidence({ do: 'handback_done', passed: false })}
          >
            {w.handback.no}
          </Button>
        </div>
      </>
    );
  return (
    <>
      <p className={a.note}>{w.handback.line}</p>
      {h.line ? <p className={a.note}>{h.line}</p> : null}
      {h.failed ? <p className={a.problem}>{w.handback.failed}</p> : null}
      <Choices legend={w.handback.before}>
        {(['panel', 'home_assistant', 'none'] as const).map((x) => (
          <Choice key={x} type="radio" name={name} checked={before === x} onChange={() => setBefore(x)}>
            {w.handback[x]}
          </Choice>
        ))}
      </Choices>
      <div className={a.actions}>
        <Button
          primary={h.stage !== 'done'}
          disabled={busy || before === null}
          onClick={() => before && void checks.evidence({ do: 'handback', before })}
        >
          {sending ?? (h.stage === 'done' ? w.handback.again : w.handback.start)}
        </Button>
      </div>
    </>
  );
}

function Sirens({
  view,
  checks,
  busy,
  w,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  busy: boolean;
  w: W;
}) {
  const [warned, setWarned] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const shut = view.steps.find((s) => s.id === 'sirens')?.state === 'blocked';
  if (!view.sirens.length) return <p className={a.note}>{w.siren.none}</p>;
  return (
    <>
      {shut ? (
        <Notice icon={LockKeyhole} data="alarm-sirens-shut">
          {view.released ? w.steps.first : view.release}
        </Notice>
      ) : (
        <Choice type="checkbox" checked={warned} onChange={setWarned}>
          {w.siren.warn}
        </Choice>
      )}
      {view.sirens.map((s) => (
        <div key={s.id} className={a.group}>
          <Row
            icon={s.heard ? CircleCheck : Circle}
            tone={s.heard ? 'sage' : null}
            title={s.name}
            detail={s.line}
            data={`alarm-siren:${s.id}`}
            end={
              shut ? undefined : (
                <Button
                  disabled={busy || !warned}
                  onClick={async () => {
                    if (await checks.evidence({ do: 'siren', siren: s.id })) setAsked(s.id);
                  }}
                >
                  {w.siren.go}
                </Button>
              )
            }
          />
          {asked === s.id ? (
            <div className={a.actions}>
              <strong>{w.siren.heard}</strong>
              {([true, false] as const).map((heard) => (
                <Button
                  key={String(heard)}
                  disabled={busy}
                  onClick={async () => {
                    if (await checks.evidence({ do: 'siren_heard', siren: s.id, heard })) setAsked(null);
                  }}
                >
                  {heard ? w.handback.yes : w.handback.no}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </>
  );
}

function Enable({
  view,
  checks,
  place,
  busy,
  sending,
  w,
  o,
}: {
  view: HomeAlarmStepsView;
  checks: Checks;
  place: HomeAlarmPlace;
  busy: boolean;
  sending: string | null;
  w: W;
  o: HomeViewOptions;
}) {
  const [agreed, setAgreed] = useState<readonly string[]>([]);
  const terms = homeAlarmTerms(o);
  if (view.live) return <p className={a.note}>{view.live}</p>;
  if (view.notYet)
    return (
      <Notice icon={LockKeyhole} data="alarm-enable-shut">
        {view.notYet}
      </Notice>
    );
  return (
    <>
      {terms.map((t) => (
        <Choice
          key={t.id}
          type="checkbox"
          checked={agreed.includes(t.id)}
          onChange={(on) => setAgreed((all) => (on ? [...all, t.id] : all.filter((x) => x !== t.id)))}
        >
          {t.text}
        </Choice>
      ))}
      <div className={a.actions}>
        <Button
          primary
          disabled={busy || agreed.length < terms.length}
          onClick={() =>
            void checks.enable(agreed, (what) =>
              place.app
                ? homeAlarmTouch(place.app, PASSKEYS, what, pageHomePasskeyRpId())
                : Promise.resolve({ status: 'cancelled' as const }),
            )
          }
        >
          {sending ?? w.go}
        </Button>
      </div>
    </>
  );
}
