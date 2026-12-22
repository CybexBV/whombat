/**
 * The home's safety sensors on the web (Home API 2.59), for everyone on the Home box: a detector that goes off stands at
 * the top of every page of the home, saying what and where first and then what to do; and on Home a quiet card says how
 * many detectors watch, and which one needs a look. While the session is away a warning stays, with the time Home said
 * it. Every word comes from `@whombat/client/home-box-app` (`safety.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeSafetyView,
  type HomeSafetyWarning,
  homeAppErrorText,
  homeSafetySetUp,
  homeSafetyView,
  homeSafetyWhen,
  homeSafetyWords,
  type SafetyKind,
} from '@whombat/client/home-box-app';
import {
  type HomeSafetyPlace,
  useHomePeople,
  useHomeSafety,
  useHomeSafetyAsk,
} from '@whombat/client/home-box-app/react';
import {
  AlarmSmoke,
  CircleAlert,
  CloudAlert,
  Droplets,
  Flame,
  FlaskConical,
  type LucideIcon,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
} from 'lucide-react';
import { Fragment, useMemo } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import a from './HomeAlarm.module.css';
import c from './HomeSafety.module.css';
import { Button, Card, More, Notice, Row, TapTarget, useHouseholdOptions } from './householdParts';

export const SAFETY_ICONS: Record<SafetyKind, LucideIcon> = {
  smoke: AlarmSmoke,
  heat: Flame,
  carbon_monoxide: TriangleAlert,
  gas: CloudAlert,
  water: Droplets,
};

/** The open Home box as the safety parts read it; null on a Whombat's own Home. */
export function useHomeSafetyPlace(): HomeSafetyPlace | null {
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  return useMemo(
    () =>
      here
        ? {
            app: here.app,
            version: open?.api ?? here.version,
            role: open?.you.role ?? here.role,
            connected: open !== null,
          }
        : null,
    [here, open],
  );
}

/** What Home says about the detectors, and who said they know, by name. */
export function useHomeSafetyShown(place: HomeSafetyPlace, o: HomeViewOptions) {
  const read = useHomeSafety(place);
  const answered = read.safety?.alarms.some((x) => x.answered !== null) ?? false;
  const people = useHomePeople(place.app, read.spoken && place.connected && answered);
  const names = people.data?.people;
  const safety = read.safety;
  const view = useMemo(
    () => (safety ? homeSafetyView(safety, o, (id) => names?.find((p) => p.person === id)?.name) : null),
    [safety, o, names],
  );
  return { ...read, view };
}

/** Warnings at the top of the open Home box's pages; nothing while nothing goes off. */
export function HomeSafetyWarningsHere() {
  const place = useHomeSafetyPlace();
  const o = useHouseholdOptions();
  return place ? <HomeSafetyWarnings place={place} o={o} /> : null;
}

export function HomeSafetyWarnings({ place, o }: { place: HomeSafetyPlace; o: HomeViewOptions }) {
  const { view, safety } = useHomeSafetyShown(place, o);
  const ask = useHomeSafetyAsk(place.app, o.locale);
  if (!view?.warnings.length || !safety) return null;
  const w = homeSafetyWords(o.locale);
  return (
    <div className={c.warnings} data-home-safety-warnings="">
      {view.warnings.map((x) => {
        const said = ask.state.status !== 'idle' && ask.state.id === x.id ? ask.state : null;
        return (
          <Warning
            key={x.id}
            x={x}
            w={w}
            saidAt={place.connected ? null : fillWords(w.saidAt, { time: homeSafetyWhen(safety.checked, o) })}
            problem={said?.status === 'refused' ? said.text : said?.status === 'lost' ? w.lostAnswer : null}
            asking={ask.state.status === 'asking'}
            onKnow={place.connected && !x.known ? () => void ask.know(x.id) : null}
          />
        );
      })}
    </div>
  );
}

function Warning({
  x,
  w,
  saidAt,
  problem,
  asking,
  onKnow,
}: {
  x: HomeSafetyWarning;
  w: ReturnType<typeof homeSafetyWords>;
  saidAt: string | null;
  problem: string | null;
  asking: boolean;
  onKnow: (() => void) | null;
}) {
  return (
    <section
      className={cx(c.warning, x.test && c.test)}
      // A real warning interrupts what a screen reader says; a test waits its turn.
      role={x.test ? 'status' : 'alert'}
      data-home-safety-warning={x.kind}
    >
      <Icon icon={x.test ? FlaskConical : SAFETY_ICONS[x.kind]} size={36} />
      <div className={c.words}>
        <h2 className={c.title}>{x.title}</h2>
        {x.test ? null : <p className={c.act}>{x.act}</p>}
        {x.lost ? <p className={cx(c.meta, c.untold)}>{x.lost}</p> : null}
        <p className={c.meta}>
          {x.since}
          {x.untold ? null : ` · ${x.told}`}
          {x.known ? ` · ${x.known}` : ''}
        </p>
        {x.untold ? <p className={cx(c.meta, c.untold)}>{x.told}</p> : null}
        {saidAt ? <p className={cx(c.meta, c.untold)}>{saidAt}</p> : null}
        {problem ? <p className={cx(c.meta, c.untold)}>{problem}</p> : null}
      </div>
      {onKnow ? (
        <button type="button" className={c.know} disabled={asking} onClick={onKnow}>
          {asking ? w.sending : w.know}
        </button>
      ) : null}
    </section>
  );
}

/** The card on Home, from 2.59. */
export function HomeSafetyHere({ o }: { o: HomeViewOptions }) {
  const place = useHomeSafetyPlace();
  const base = useHomeBase();
  return place ? (
    <TapTarget id="home-safety">
      <HomeSafety place={place} o={o} setupHref={`${base}/settings?section=security`} />
    </TapTarget>
  ) : null;
}

/** Whether the card has something to say to this person: a home without detectors has none for a member. */
function shown(view: HomeSafetyView, setUp: boolean): boolean {
  return view.sensors.length > 0 || (setUp && view.found !== null);
}

export function HomeSafety({
  place,
  o,
  setupHref,
}: {
  place: HomeSafetyPlace;
  o: HomeViewOptions;
  setupHref?: string;
}) {
  const { spoken, view, error, readAgain } = useHomeSafetyShown(place, o);
  const setUp = homeSafetySetUp(place.role);
  const w = homeSafetyWords(o.locale);
  if (!spoken) return null;
  if (!view)
    return error ? (
      <Card title={w.title} data="safety">
        <Notice
          icon={WifiOff}
          role="alert"
          data="safety-failed"
          action={<Button onClick={readAgain}>{w.readAgain}</Button>}
        >
          {homeAppErrorText(error, o)}
        </Notice>
      </Card>
    ) : null;
  if (!shown(view, setUp)) return null;
  const toSetup = setUp && setupHref ? <More href={setupHref}>{view.openSetup}</More> : undefined;
  return (
    <Card title={w.title} data="safety" extra={toSetup}>
      {view.silent ? (
        <Notice icon={CircleAlert} tone="bad" role="alert" data="safety-silent">
          {view.quiet}
        </Notice>
      ) : view.sensors.length ? (
        <Row icon={ShieldCheck} tone="sage" title={view.quiet} data="safety-quiet" />
      ) : null}
      {view.reach ? (
        <Notice icon={WifiOff} tone="bad" data="safety-reach">
          {view.reach}
        </Notice>
      ) : null}
      {view.look.length ? (
        <>
          <h3 className={a.label}>{w.look}</h3>
          {view.look.map((s) => (
            <Fragment key={s.id}>
              <Row
                icon={SAFETY_ICONS[s.kind]}
                tone="amber"
                title={s.name}
                detail={s.detail}
                data={`safety-look:${s.id}`}
              />
              {s.unheard ? (
                <div className={a.under} data-home-safety-unheard="">
                  <p className={a.note}>{s.unheard}</p>
                </div>
              ) : null}
            </Fragment>
          ))}
        </>
      ) : null}
      {view.found && setUp ? (
        <Notice icon={CircleAlert} tone="warn" data="safety-found">
          {view.found}
        </Notice>
      ) : null}
      {view.earlier.length ? (
        <>
          <h3 className={a.label}>{w.earlier}</h3>
          <ul className={a.list} data-home-safety-earlier="">
            {view.earlier.map((e) => (
              <li key={e.id} className={a.note}>
                {e.text}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className={a.checked}>{w.notCertified}</p>
    </Card>
  );
}
